// Edit mode (index.html?edit=1, opened inside playground.html). The toolbar and properties panel live in the playground;
// it drives this page through window.editor, and changes are saved via window.parent.onDocChange.
//
// Tools (letter shortcuts follow the letter printed on the key, see key()):
//   M Move: drag a card/pin. Wheel rotates (⇧ fine), ⌥+wheel resizes. F / B bring to front/send to back, arrows nudge.
//     Double-click: edit text (Enter adds a new faded line, Esc or clicking outside finishes). Delete/⌫: delete the selected card.
//   I Image: drag the image inside its frame to pan, wheel to zoom.
//   P Pin: click to stick a pin into the clicked card (or onto the board if you click empty space).
//   S String: click two pins in turn. Wheel over a string: sag.
//   ⌥+click: delete a pin (with its strings) or a string.
// Dragging an image in from the computer: dropped onto a card it becomes that card's image, dropped onto empty space
// it opens a new card with that image. The image is downscaled, compressed and stored under its own localStorage key (see store.js).
// Every change saves the document to localStorage; the result is reported via window.parent.onDocChange.
window.startEditor = (doc, ratio) => {
  document.body.classList.add("editing");
  let layout = doc[ratio];
  const board = document.getElementById("board");
  const state = { tool: "move", color: "#c8382e", selected: null, stringFrom: null };
  // Selected pins and strings (by id). Never at the same time as a card selection.
  const sel = { pins: new Set(), strings: new Set() };
  let uid = Date.now();
  const newId = (p) => `${p}-${(uid++).toString(36)}`;
  const B = () => board.getBoundingClientRect();

  const redraw = () => {
    draw(doc, layout, true);
    for (const w of document.querySelectorAll(".item")) w.classList.toggle("selected", w.dataset.id === state.selected);
    for (const g of document.querySelectorAll("#pins .pin")) g.classList.toggle("selected", g.dataset.id === state.stringFrom || sel.pins.has(g.dataset.id));
    for (const g of document.querySelectorAll("#strings .yarn")) g.classList.toggle("selected", sel.strings.has(g.dataset.id));
  };
  const notify = () => {
    const id = state.selected;
    window.parent?.onEditorState?.({
      tool: state.tool,
      color: state.color,
      stringFrom: state.stringFrom,
      canUndo: undoStack.length > 0 || (!!burstTimer && JSON.stringify(doc) !== committed),
      canRedo: redoStack.length > 0 && !burstTimer,
      selected: id && doc.cards[id] ? { id, card: { ...doc.cards[id] }, pos: { ...layout.items[id] } } : null,
      selection: selectionInfo(),
    });
  };
  // --- Undo / redo ---
  // History is JSON snapshots of the document (excluding image data). Consecutive small changes
  // (wheel rotation, typing in the panel) within BURST_MS count as a single step.
  const HISTORY_LIMIT = 200;
  const BURST_MS = 400;
  const undoStack = [];
  const redoStack = [];
  let committed = JSON.stringify(doc);
  let burstTimer = 0;
  // Images seen in this session are not deleted from storage, so an undone card can find its image again.
  const sessionImages = new Set(Object.keys(doc.media));
  // A step is written to history only if the document actually changed (no-op actions like clicking a card don't count).
  const endBurst = () => {
    if (!burstTimer) return;
    clearTimeout(burstTimer);
    burstTimer = 0;
    const now = JSON.stringify(doc);
    if (now !== committed) {
      undoStack.push(committed);
      if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
      redoStack.length = 0;
      committed = now;
    }
  };
  const record = () => {
    clearTimeout(burstTimer);
    burstTimer = setTimeout(() => {
      endBurst();
      notify();
    }, BURST_MS);
  };
  const persist = () => {
    for (const id of Object.keys(doc.media)) sessionImages.add(id);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => window.parent?.onDocChange?.(saveDoc(doc, sessionImages)), 300);
  };
  const restore = (snapshot) => {
    const snap = JSON.parse(snapshot);
    for (const k of Object.keys(doc)) delete doc[k];
    Object.assign(doc, snap);
    doc[ratio] ??= { items: {}, pins: [], strings: [] };
    layout = doc[ratio];
    committed = snapshot;
    if (state.selected && !doc.cards[state.selected]) state.selected = null;
    for (const id of [...sel.pins]) if (!layout.pins.some((p) => p.id === id)) sel.pins.delete(id);
    for (const id of [...sel.strings]) if (!layout.strings.some((x) => x.id === id)) sel.strings.delete(id);
    state.stringFrom = null;
    redraw();
    notify();
    persist();
  };
  const undo = () => {
    finishText();
    endBurst();
    if (!undoStack.length) return;
    redoStack.push(JSON.stringify(doc));
    restore(undoStack.pop());
  };
  const redo = () => {
    finishText();
    endBurst();
    if (!redoStack.length) return;
    undoStack.push(JSON.stringify(doc));
    restore(redoStack.pop());
  };

  // Items (and pins/strings) edited by hand in this ratio are marked as owned by it; the rest keep following the other ratio.
  const stripOwn = (item) => JSON.stringify({ ...item, own: undefined });
  const baseItems = Object.fromEntries(Object.entries(layout.items).map(([id, item]) => [id, stripOwn(item)]));
  const pinsJson = () => JSON.stringify([layout.pins, layout.strings]);
  const basePins = pinsJson();
  const markOwn = () => {
    for (const [id, item] of Object.entries(layout.items)) if (!item.own && baseItems[id] !== stripOwn(item)) item.own = true;
    if (!layout.ownPins && pinsJson() !== basePins) layout.ownPins = true;
  };

  let saveTimer = 0;
  const changed = () => {
    markOwn();
    record();
    redraw();
    notify();
    persist();
  };
  // Selection summary (for the panel): counts, shared colors, average sag.
  const selectionInfo = () => {
    const pins = layout.pins.filter((p) => sel.pins.has(p.id));
    const strings = layout.strings.filter((x) => sel.strings.has(x.id));
    if (!pins.length && !strings.length) return null;
    const common = (list) => (new Set(list.map((x) => x.color)).size === 1 ? list[0].color : null);
    return {
      pins: pins.length,
      strings: strings.length,
      pinColor: pins.length ? common(pins) : null,
      stringColor: strings.length ? common(strings) : null,
      sag: strings.length ? strings.reduce((a, x) => a + (x.sag ?? 0.3), 0) / strings.length : null,
    };
  };
  const clearSel = () => {
    sel.pins.clear();
    sel.strings.clear();
  };
  const select = (id) => {
    if (id) clearSel();
    state.selected = id;
    notify();
    redraw();
  };

  // Topmost card at a point (ignoring the pin and string layers).
  const itemAt = (x, y) => document.elementsFromPoint(x, y).map((e) => e.closest?.(".item")).find(Boolean) ?? null;
  const pinAt = (target) => target.closest?.("#pins .pin")?.dataset.id ?? null;
  const stringAt = (target) => target.closest?.("#strings .yarn")?.dataset.id ?? null;
  const zs = () => Object.values(layout.items).map((l) => l.z ?? 1);

  const attach = (pin, x, y) => {
    const wrap = itemAt(x, y);
    if (wrap) {
      const local = toLocal(wrap, x, y);
      Object.assign(pin, { on: wrap.dataset.id, x: +local.x.toFixed(2), y: +local.y.toFixed(2) });
    } else {
      const b = B();
      Object.assign(pin, { on: null, x: +(((x - b.left) / b.width) * 100).toFixed(2), y: +(((y - b.top) / b.height) * 100).toFixed(2) });
    }
  };
  const deletePin = (id) => {
    layout.pins = layout.pins.filter((p) => p.id !== id);
    layout.strings = layout.strings.filter((s) => s.a !== id && s.b !== id);
  };
  // Deletes the card from both screen ratios; pins stuck into it and their strings go too.
  const deleteCard = (id) => {
    delete doc.cards[id];
    for (const r of ["16x10", "16x9"]) {
      const l = doc[r];
      if (!l) continue;
      delete l.items[id];
      for (const p of l.pins.filter((p) => p.on === id)) {
        l.pins = l.pins.filter((x) => x.id !== p.id);
        l.strings = l.strings.filter((s) => s.a !== p.id && s.b !== p.id);
      }
    }
    if (state.selected === id) state.selected = null;
  };
  // New card: at the given point (otherwise the center of the board), on the top layer.
  const addCard = (card, at) => {
    const id = newId(card.kind === "label" ? "topic" : "card");
    doc.cards[id] = card;
    const b = B();
    const x = at ? ((at.x - b.left) / b.width) * 100 - 6 : 44;
    const y = at ? ((at.y - b.top) / b.height) * 100 - 8 : 38;
    layout.items[id] = { x: +x.toFixed(2), y: +y.toFixed(2), w: 12, rot: 0, z: Math.max(100, ...zs()) + 1 };
    state.selected = id;
    changed();
    return id;
  };

  // --- Text editing (double-click) ---
  let editingText = null;
  // The caret is placed where the user double-clicked (at the end if that point is outside the text).
  const startText = (wrap, x, y) => {
    const texts = wrap.querySelector(".texts");
    editingText = { id: wrap.dataset.id, texts };
    texts.contentEditable = "true";
    texts.focus();
    let range = document.caretRangeFromPoint?.(x, y);
    if (!range || !texts.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(texts);
      range.collapse(false);
    }
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  };
  // The structure the browser produces while editing (line divs, <br>, plain text) is converted to lines.
  // A <br> at the end of a block is only an empty-line placeholder, not a separate line (innerText miscounts this).
  const readText = (texts) => {
    const lines = [];
    let inline = null;
    const flush = () => {
      if (inline === null) return;
      lines.push(...inline.replace(/\n$/, "").split("\n"));
      inline = null;
    };
    const collect = (node) => {
      for (const n of node.childNodes) {
        if (n.nodeType === Node.TEXT_NODE) inline = (inline ?? "") + n.data;
        else if (n.nodeName === "BR") inline = (inline ?? "") + "\n";
        else if (/^(DIV|P|LI)$/.test(n.nodeName)) {
          flush();
          inline = "";
          collect(n);
          flush();
        } else collect(n);
      }
    };
    collect(texts);
    flush();
    return lines
      .map((l) => l.replace(/\u200b/g, "").replace(/\u00a0/g, " ").replace(/\s+$/, ""))
      .join("\n")
      .replace(/\n+$/, "");
  };
  // Ends editing; the text is always redrawn from the document (nothing the browser left behind remains).
  // save=false: closes without reading the text (e.g. when it was changed from the side panel).
  const finishText = (save = true) => {
    if (!editingText) return;
    const { id, texts } = editingText;
    editingText = null;
    texts.contentEditable = "false";
    getSelection().removeAllRanges();
    if (save && doc.cards[id]) doc.cards[id].text = readText(texts);
    delete texts.dataset.text;
    changed();
  };
  // Editing ends when focus leaves the board (side panel, toolbar).
  window.addEventListener("blur", () => finishText());
  document.addEventListener("paste", (e) => {
    if (!editingText) return;
    e.preventDefault();
    document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
  });
  document.addEventListener("dblclick", (e) => {
    if (state.tool !== "move" || editingText) return;
    const wrap = itemAt(e.clientX, e.clientY);
    if (wrap) startText(wrap, e.clientX, e.clientY);
  });

  // --- Marquee selection ---
  let marquee = null;
  const marqueeBox = () => {
    if (!marquee) {
      marquee = document.createElement("div");
      marquee.className = "marquee";
      document.body.append(marquee);
    }
    return marquee;
  };
  const rectOf = (d, e) => ({
    left: Math.min(d.sx, e.clientX),
    right: Math.max(d.sx, e.clientX),
    top: Math.min(d.sy, e.clientY),
    bottom: Math.max(d.sy, e.clientY),
  });
  const inRect = (p, r) => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
  // Selects pins inside the rectangle and strings whose body enters it.
  const selectInRect = (r) => {
    for (const p of layout.pins) {
      if (p.on && !byId(p.on)) continue;
      if (inRect(pinPoint(p), r)) sel.pins.add(p.id);
    }
    for (const yarn of document.querySelectorAll("#strings .yarn")) {
      const path = yarn.querySelector("path.string");
      const len = path.getTotalLength();
      for (let i = 0; i <= 30; i++) {
        if (inRect(path.getPointAtLength((len * i) / 30), r)) {
          sel.strings.add(yarn.dataset.id);
          break;
        }
      }
    }
  };
  const recolor = (target, color) => {
    if (target !== "strings") for (const p of layout.pins) if (sel.pins.has(p.id)) p.color = color;
    if (target !== "pins") for (const x of layout.strings) if (sel.strings.has(x.id)) x.color = color;
    changed();
  };

  // --- Mouse ---
  let drag = null;
  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (editingText) {
      if (editingText.texts.contains(e.target)) return;
      finishText();
    }
    const pinId = pinAt(e.target);
    const strId = stringAt(e.target);
    if (e.altKey) {
      if (pinId) deletePin(pinId);
      else if (strId) layout.strings = layout.strings.filter((s) => s.id !== strId);
      else return;
      e.preventDefault();
      return changed();
    }
    if (state.tool === "pin") {
      const pin = { id: newId("p"), color: state.color };
      attach(pin, e.clientX, e.clientY);
      layout.pins.push(pin);
      return changed();
    }
    if (state.tool === "string") {
      if (!pinId) return;
      if (!state.stringFrom) state.stringFrom = pinId;
      else if (state.stringFrom !== pinId) {
        const from = layout.pins.find((p) => p.id === state.stringFrom);
        layout.strings.push({ id: newId("s"), a: state.stringFrom, b: pinId, color: from?.color ?? state.color, sag: 0.3 });
        state.stringFrom = null;
      }
      return changed();
    }
    if (state.tool === "image") {
      const wrap = itemAt(e.clientX, e.clientY);
      const card = wrap && doc.cards[wrap.dataset.id];
      select(wrap?.dataset.id ?? null);
      if (!card?.image) return;
      const photo = wrap.querySelector(".photo").getBoundingClientRect();
      drag = { kind: "image", card, sx: e.clientX, sy: e.clientY, ox: card.ox ?? 50, oy: card.oy ?? 50, pw: photo.width, ph: photo.height };
      e.preventDefault();
      return;
    }
    // Move
    if (pinId) {
      drag = { kind: "pin", pin: layout.pins.find((p) => p.id === pinId), sx: e.clientX, sy: e.clientY, shift: e.shiftKey };
    } else if (strId) {
      // Clicking a string: select it (⇧ to add to / remove from the selection).
      if (!e.shiftKey) clearSel();
      if (sel.strings.has(strId) && e.shiftKey) sel.strings.delete(strId);
      else sel.strings.add(strId);
      state.selected = null;
      notify();
      return redraw();
    } else {
      const wrap = itemAt(e.clientX, e.clientY);
      if (!wrap) {
        // Dragging on empty space: marquee selection.
        if (!e.shiftKey) clearSel();
        state.selected = null;
        drag = { kind: "marquee", sx: e.clientX, sy: e.clientY, box: marqueeBox() };
        notify();
        redraw();
        e.preventDefault();
        return;
      }
      select(wrap.dataset.id);
      const l = layout.items[state.selected];
      drag = { kind: "item", l, sx: e.clientX, sy: e.clientY, x0: l.x, y0: l.y };
    }
    e.preventDefault();
  });
  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const b = B();
    if (drag.kind === "marquee") {
      const r = rectOf(drag, e);
      Object.assign(drag.box.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
      drag.r = r;
      return;
    }
    if (drag.kind === "pin" && !drag.moving) {
      // Small jitters don't count as dragging: a click is a selection.
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return;
      drag.moving = true;
    }
    if (drag.kind === "item") {
      drag.l.x = +(drag.x0 + ((e.clientX - drag.sx) / b.width) * 100).toFixed(2);
      drag.l.y = +(drag.y0 + ((e.clientY - drag.sy) / b.height) * 100).toFixed(2);
    } else if (drag.kind === "image") {
      // Pans the image along with the cursor: the object-position percentage moves in the opposite direction.
      const k = 100 / (drag.card.zoom ?? 1);
      drag.card.ox = +Math.min(100, Math.max(0, drag.ox - ((e.clientX - drag.sx) / drag.pw) * k)).toFixed(1);
      drag.card.oy = +Math.min(100, Math.max(0, drag.oy - ((e.clientY - drag.sy) / drag.ph) * k)).toFixed(1);
    } else {
      // A dragged pin temporarily moves onto the board; on release it sticks into the card beneath it.
      Object.assign(drag.pin, { on: null, x: ((e.clientX - b.left) / b.width) * 100, y: ((e.clientY - b.top) / b.height) * 100 });
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
    }
    redraw();
  });
  document.addEventListener("pointerup", () => {
    if (drag?.kind === "marquee") {
      drag.box.style.display = "none";
      if (drag.r) selectInRect(drag.r);
      drag = null;
      notify();
      return redraw();
    }
    if (drag?.kind === "pin" && !drag.moving) {
      // Clicking a pin: select it (⇧ to add to / remove from the selection).
      const id = drag.pin.id;
      if (!drag.shift) clearSel();
      if (sel.pins.has(id) && drag.shift) sel.pins.delete(id);
      else sel.pins.add(id);
      state.selected = null;
      drag = null;
      notify();
      return redraw();
    }
    if (drag?.kind === "pin" && drag.lastX !== undefined) attach(drag.pin, drag.lastX, drag.lastY);
    if (drag) changed();
    drag = null;
  });

  document.addEventListener(
    "wheel",
    (e) => {
      if (editingText) return;
      e.preventDefault();
      const step = Math.sign(e.deltaY || e.deltaX);
      const strId = stringAt(e.target);
      if (strId) {
        const s = layout.strings.find((x) => x.id === strId);
        s.sag = +Math.min(1, Math.max(0, (s.sag ?? 0.3) + step * 0.03)).toFixed(2);
        return changed();
      }
      const wrap = itemAt(e.clientX, e.clientY);
      if (!wrap) return;
      state.selected = wrap.dataset.id;
      const card = doc.cards[state.selected];
      if (state.tool === "image") {
        if (card.image) card.zoom = +Math.min(5, Math.max(1, (card.zoom ?? 1) * (1 - step * 0.04))).toFixed(3);
        return changed();
      }
      const l = layout.items[state.selected];
      if (e.altKey) {
        if (card.kind === "card") l.w = +Math.max(4, (l.w ?? 12) * (1 - step * 0.02)).toFixed(2);
        else l.s = +Math.max(0.3, (l.s ?? 1) * (1 - step * 0.02)).toFixed(3);
      } else {
        l.rot = +((l.rot ?? 0) + step * (e.shiftKey ? 0.25 : 1)).toFixed(2);
      }
      changed();
    },
    { passive: false },
  );

  // --- Image drag and drop ---
  let dropWrap = null;
  const setDrop = (wrap) => {
    dropWrap?.classList.remove("drop-target");
    dropWrap = wrap;
    dropWrap?.classList.add("drop-target");
  };
  document.addEventListener("dragover", (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    const wrap = itemAt(e.clientX, e.clientY);
    setDrop(wrap && doc.cards[wrap.dataset.id]?.kind === "card" ? wrap : null);
  });
  document.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) setDrop(null);
  });
  document.addEventListener("drop", async (e) => {
    e.preventDefault();
    const target = dropWrap?.dataset.id ?? null;
    setDrop(null);
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
    for (const [i, file] of files.entries()) {
      const imageId = await api.uploadImage(file);
      if (!imageId) continue;
      if (target && i === 0) api.setImage(target, imageId);
      else addCard({ kind: "card", text: file.name.replace(/\.[^.]+$/, ""), image: imageId, aspect: await naturalAspect(imageId) }, { x: e.clientX + i * 30, y: e.clientY + i * 30 });
    }
  });
  // Image aspect ratio: from the dimensions saved when it was added, otherwise from the image itself.
  const naturalAspect = (id) =>
    new Promise((resolve) => {
      const m = doc.media[id];
      if (m?.width && m?.height) return resolve(+(m.width / m.height).toFixed(4));
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? +(img.naturalWidth / img.naturalHeight).toFixed(4) : 4 / 3);
      img.onerror = () => resolve(4 / 3);
      img.src = getImage(id) ?? "";
    });

  // --- Interface used by the playground ---
  const api = {
    setTool(tool) {
      finishText();
      state.tool = tool;
      state.stringFrom = null;
      document.body.dataset.tool = tool;
      notify();
      redraw();
    },
    // Color for new pins; selected pins and strings, if any, are painted this color too.
    setColor(color) {
      state.color = color;
      if (sel.pins.size || sel.strings.size) recolor("all", color);
      else notify();
    },
    recolor,
    setSag(v) {
      for (const x of layout.strings) if (sel.strings.has(x.id)) x.sag = +v.toFixed(2);
      changed();
    },
    deletePinsAndStrings() {
      layout.strings = layout.strings.filter((x) => !sel.strings.has(x.id));
      for (const id of sel.pins) deletePin(id);
      clearSel();
      changed();
    },
    doc: () => doc,
    // Changes the selected card's content (cards) or its position in this ratio (items).
    // Clears the selection (the panel shows the board settings).
    deselect() {
      finishText();
      state.stringFrom = null;
      clearSel();
      select(null);
    },
    // Board settings: { safe: {...} } or { background: {...} }; undefined values are removed. Undoable.
    setSettings(patch) {
      for (const [group, values] of Object.entries(patch)) {
        const target = doc.settings[group];
        if (!target) continue;
        for (const [k, v] of Object.entries(values)) {
          if (v === undefined) delete target[k];
          else target[k] = v;
        }
      }
      changed();
    },
    async setBackgroundImage(file) {
      try {
        const id = await addImageFile(doc, file, BACKGROUND_IMAGE);
        api.setSettings({ background: { kind: "image", image: id } });
        return id;
      } catch (e) {
        window.parent?.onDocChange?.({ ok: false, error: `${file.name}: ${e.message}` });
        return null;
      }
    },
    // Ends in-card text editing (called when the playground is clicked outside the board).
    endTextEdit: () => finishText(),
    patchCard(id, patch) {
      if ("text" in patch && editingText?.id === id) finishText(false);
      Object.assign(doc.cards[id], patch);
      for (const [k, v] of Object.entries(patch)) if (v === undefined) delete doc.cards[id][k];
      changed();
    },
    patchPos(id, patch) {
      Object.assign(layout.items[id], patch);
      changed();
    },
    // Fits the frame to the image's own aspect ratio and resets crop and zoom.
    async fitFrame(id) {
      const card = doc.cards[id];
      if (!card?.image) return;
      api.patchCard(id, { aspect: await naturalAspect(card.image), zoom: undefined, ox: undefined, oy: undefined });
    },
    // Compresses and stores the image; returns its id. On failure (out of space, corrupt file) returns null and reports why.
    async uploadImage(file) {
      try {
        return await addImageFile(doc, file);
      } catch (e) {
        window.parent?.onDocChange?.({ ok: false, error: `${file.name}: ${e.message}` });
        return null;
      }
    },
    async setImage(id, imageId) {
      api.patchCard(id, { image: imageId, aspect: await naturalAspect(imageId), zoom: undefined, ox: undefined, oy: undefined });
    },
    addCard: () => addCard({ kind: "card", text: "New goal\nsecond line" }),
    addTopic: (name, color) => addCard({ kind: "label", text: name, color }),
    deleteSelected() {
      if (!state.selected) return;
      deleteCard(state.selected);
      changed();
    },
    bringFront(id) {
      layout.items[id].z = Math.max(...zs()) + 1;
      changed();
    },
    sendBack(id) {
      layout.items[id].z = Math.min(...zs()) - 1;
      changed();
    },
    // Letter shortcuts follow the letter printed on the key (e.key), so they match the label on any Latin layout;
    // on non-Latin layouts (e.g. Cyrillic) they fall back to the physical key position (e.code).
    undo,
    redo,
    // Saves the document immediately (images in the undo history are kept). For the playground's direct changes.
    saveNow: () => saveDoc(doc, sessionImages),
    key(e) {
      // Ctrl/⌘+Z undo, Ctrl/⌘+Y or ⌘⇧Z redo. While editing text the browser's own undo applies.
      if ((e.metaKey || e.ctrlKey) && !editingText && !e.target?.closest?.("input, textarea, select")) {
        if (e.code === "KeyZ") {
          e.preventDefault();
          return e.shiftKey ? redo() : undo();
        }
        if (e.code === "KeyY") {
          e.preventDefault();
          return redo();
        }
      }
      if (editingText) {
        if (e.code === "Escape") finishText();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.target?.closest?.("input, textarea, select")) return;
      const c = e.code;
      const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : /^Key[A-Z]$/.test(c) ? c.slice(3).toLowerCase() : "";
      if (!e.altKey) {
        if (letter === "m") return api.setTool("move");
        if (letter === "i") return api.setTool("image");
        if (letter === "p") return api.setTool("pin");
        if (letter === "s") return api.setTool("string");
      }
      if ((c === "Delete" || c === "Backspace") && (sel.pins.size || sel.strings.size)) return api.deletePinsAndStrings();
      if (c === "Escape") {
        state.stringFrom = null;
        clearSel();
        return select(null);
      }
      const id = state.selected;
      const l = id && layout.items[id];
      if (!l) return;
      const d = e.shiftKey ? 1 : 0.1;
      if (c === "Delete" || c === "Backspace") return api.deleteSelected();
      if (letter === "f" && !e.altKey) return api.bringFront(id); // F: bring to front
      if (letter === "b" && !e.altKey) return api.sendBack(id); // B: send to back
      if (c === "ArrowLeft") l.x = +(l.x - d).toFixed(2);
      else if (c === "ArrowRight") l.x = +(l.x + d).toFixed(2);
      else if (c === "ArrowUp") l.y = +(l.y - d).toFixed(2);
      else if (c === "ArrowDown") l.y = +(l.y + d).toFixed(2);
      else return;
      e.preventDefault();
      changed();
    },
  };
  document.addEventListener("keydown", (e) => api.key(e));
  window.editor = api;
  document.body.dataset.tool = state.tool;
  redraw();
  window.parent?.onEditorReady?.(api);
};
