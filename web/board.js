// Vision board: everything on the board is drawn from the document stored in the browser (see store.js).
// The document is edited with playground.html (this page opened with ?edit=1 is edit mode, see editor.js).
//
// Document = {
//   media: { <id>: { name, width, height } }                         images; their data is under separate localStorage keys
//   cards: { <id>: card }                                            content shared by both screen ratios
//   "16x10" | "16x9": { items: { <id>: position }, pins: [], strings: [] }
// }
// Card: kind "card" (card with or without an image), "label" (topic heading, with color) or "year" (large text).
//   text: lines separated by \n; the first line is bold, the rest are dimmed sub-lines.
//   image: media id (optional). fit: "cover" (crop) | "contain" (fit). aspect: width/height ratio of the image area.
//   zoom: image magnification inside the frame (1 = none). ox, oy: image position in the frame (%). dark, pixel: appearance.
// Position: x, y (percent of the board area, top-left corner), w (card width, percent of the board width),
//   s (scale for labels and year text), rot (degrees), z (layer).
// Pin: { id, color, on, x, y }. If on is a card id, the pin is stuck to that card and moves with it;
//   x, y are percent of the card's (unrotated) box. If on is null, x, y are percent of the board area. color: hex.
// String: { id, a, b, color, sag }: a and b are pin ids, sag is the droop ratio.

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function svgEl(name, attrs) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

const byId = (id) => document.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
const mediaSrc = (id) => (id && getImage(id)) || "";

// Splits text into lines: one div per line; style comes from the line's position (first line bold, the rest dimmed).
function renderText(box, text) {
  box.replaceChildren(...String(text ?? "").split("\n").map((line, i) => el("div", i === 0 ? "cap" : "sub", line || "​")));
}

function buildCard(id, card) {
  const wrap = el("div", `item is-${card.kind}`);
  wrap.dataset.id = id;
  const inner = el("div", `card ${card.kind === "card" ? "polaroid" : card.kind}`);
  wrap.append(inner);
  if (card.kind === "card") {
    const photo = el("div", "photo");
    const img = el("img");
    img.alt = "";
    img.draggable = false;
    photo.append(img);
    inner.append(photo);
  }
  inner.append(el("div", "texts"));
  return wrap;
}

// Applies the card's content (text, image, cropping). Leaves text that is being edited untouched.
function applyCard(doc, wrap, card) {
  const inner = wrap.querySelector(".card");
  const texts = wrap.querySelector(".texts");
  // Text is re-rendered only if it changed: the clicked line element must stay in place, or click/dblclick won't fire.
  const text = String(card.text ?? "");
  if (!texts.isContentEditable && texts.dataset.text !== text) {
    renderText(texts, text);
    texts.dataset.text = text;
  }
  if (card.kind === "label") inner.style.setProperty("--group", card.color ?? "#c8382e");
  if (card.kind !== "card") return;
  const photo = wrap.querySelector(".photo");
  const img = photo.querySelector("img");
  const src = mediaSrc(card.image);
  inner.classList.toggle("no-image", !src);
  if (src && img.getAttribute("src") !== src) img.setAttribute("src", src);
  if (!src) img.removeAttribute("src");
  photo.style.aspectRatio = String(card.aspect ?? 4 / 3);
  photo.classList.toggle("dark", !!card.dark);
  img.classList.toggle("contain", card.fit === "contain");
  img.classList.toggle("pixel", !!card.pixel);
  const ox = card.ox ?? 50;
  const oy = card.oy ?? 50;
  img.style.objectPosition = `${ox}% ${oy}%`;
  img.style.transformOrigin = `${ox}% ${oy}%`;
  img.style.transform = (card.zoom ?? 1) !== 1 ? `scale(${card.zoom})` : "";
}

// Syncs cards with the document: adds new ones, removes deleted ones, updates content.
function syncCards(doc) {
  const board = document.getElementById("board");
  for (const wrap of [...board.querySelectorAll(".item")]) if (!doc.cards[wrap.dataset.id]) wrap.remove();
  for (const [id, card] of Object.entries(doc.cards)) {
    let wrap = byId(id);
    if (wrap && !wrap.classList.contains(`is-${card.kind}`)) {
      wrap.remove();
      wrap = null;
    }
    if (!wrap) board.append((wrap = buildCard(id, card)));
    applyCard(doc, wrap, card);
  }
}

// A card without a position (newly added) appears in the middle of the board.
function itemLayout(layout, id) {
  if (!layout.items[id]) {
    const z = Math.max(100, ...Object.values(layout.items).map((l) => l.z ?? 1)) + 1;
    layout.items[id] = { x: 44, y: 38, w: 12, rot: 0, z };
  }
  return layout.items[id];
}

function applyLayout(doc, layout) {
  for (const id of Object.keys(doc.cards)) {
    const wrap = byId(id);
    if (!wrap) continue;
    const l = itemLayout(layout, id);
    wrap.style.left = `${l.x}%`;
    wrap.style.top = `${l.y}%`;
    wrap.style.zIndex = String(l.z ?? 1);
    wrap.style.setProperty("--rot", `${l.rot ?? 0}deg`);
    wrap.style.setProperty("--s", String(l.s ?? 1));
    wrap.style.width = doc.cards[id].kind === "card" ? `${l.w ?? 12}%` : "";
  }
}

// The pin's position on screen: if stuck to a card, computed from the card's rotated and scaled box.
function pinPoint(pin) {
  const board = document.getElementById("board").getBoundingClientRect();
  const wrap = pin.on && byId(pin.on);
  if (!wrap) return { x: board.left + (board.width * pin.x) / 100, y: board.top + (board.height * pin.y) / 100 };
  const r = wrap.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const w = wrap.offsetWidth;
  const h = wrap.offsetHeight;
  const s = Number(wrap.style.getPropertyValue("--s")) || 1;
  const a = ((parseFloat(wrap.style.getPropertyValue("--rot")) || 0) * Math.PI) / 180;
  const lx = ((pin.x / 100) * w - w / 2) * s;
  const ly = ((pin.y / 100) * h - h / 2) * s;
  return { x: cx + lx * Math.cos(a) - ly * Math.sin(a), y: cy + lx * Math.sin(a) + ly * Math.cos(a) };
}

// Converts a screen point to percent relative to a card (the inverse of pinPoint).
function toLocal(wrap, x, y) {
  const r = wrap.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const w = wrap.offsetWidth;
  const h = wrap.offsetHeight;
  const s = Number(wrap.style.getPropertyValue("--s")) || 1;
  const a = (-(parseFloat(wrap.style.getPropertyValue("--rot")) || 0) * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  const lx = (dx * Math.cos(a) - dy * Math.sin(a)) / s;
  const ly = (dx * Math.sin(a) + dy * Math.cos(a)) / s;
  return { x: ((lx + w / 2) / w) * 100, y: ((ly + h / 2) / h) * 100 };
}

// Lightens (amt > 0) or darkens (amt < 0) a color. amt: -1..1
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.round(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt)),
  );
  return `#${ch.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

const validHex = (c) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? c.toLowerCase() : "#c8382e");
const gradId = (hex) => hex.slice(1);

// Shared SVG defs for pins and strings: blur filters and dome gradients for each pin color in use.
function defsFor(pinR, colors) {
  const defs = svgEl("defs", {});
  const blur = (id, sd) => {
    const f = svgEl("filter", { id, x: "-50%", y: "-50%", width: "200%", height: "200%" });
    f.append(svgEl("feGaussianBlur", { stdDeviation: sd }));
    return f;
  };
  defs.append(blur("soft", pinR * 0.35), blur("softer", pinR * 0.12), blur("string-blur", pinR * 0.18));
  for (const color of colors) {
    const rim = svgEl("radialGradient", { id: `rim-${gradId(color)}`, cx: "38%", cy: "35%", r: "70%" });
    rim.append(
      svgEl("stop", { offset: "0%", "stop-color": shade(color, 0.35) }),
      svgEl("stop", { offset: "55%", "stop-color": color }),
      svgEl("stop", { offset: "100%", "stop-color": shade(color, -0.55) }),
    );
    const dome = svgEl("radialGradient", { id: `dome-${gradId(color)}`, cx: "35%", cy: "30%", r: "75%" });
    dome.append(
      svgEl("stop", { offset: "0%", "stop-color": shade(color, 0.55) }),
      svgEl("stop", { offset: "60%", "stop-color": shade(color, 0.05) }),
      svgEl("stop", { offset: "100%", "stop-color": shade(color, -0.35) }),
    );
    defs.append(rim, dome);
  }
  return defs;
}

// A pushpin seen from slightly above: shadow, needle shadow, rim, dome and highlight.
function drawPin(x, y, r, color) {
  const pin = svgEl("g", { class: "pin" });
  pin.append(
    svgEl("line", { x1: x, y1: y, x2: x + r * 1.7, y2: y + r * 2.2, class: "needle-shadow", "stroke-width": r * 0.18, filter: "url(#softer)" }),
    svgEl("ellipse", { cx: x + r * 0.7, cy: y + r * 0.95, rx: r * 1.05, ry: r * 0.95, class: "pin-shadow", filter: "url(#soft)" }),
    svgEl("circle", { cx: x, cy: y, r, fill: `url(#rim-${gradId(color)})` }),
    svgEl("circle", { cx: x, cy: y, r: r * 0.98, class: "pin-edge", "stroke-width": r * 0.06 }),
    svgEl("circle", { cx: x - r * 0.08, cy: y - r * 0.1, r: r * 0.62, fill: `url(#dome-${gradId(color)})` }),
    svgEl("ellipse", { cx: x - r * 0.3, cy: y - r * 0.36, rx: r * 0.26, ry: r * 0.14, transform: `rotate(-35 ${x - r * 0.3} ${y - r * 0.36})`, class: "pin-shine", filter: "url(#softer)" }),
  );
  return pin;
}

// Twisted yarn: shadow + dark body + light dashed twist layers.
function drawString(d, color, W) {
  const sw = W * 0.0019;
  const g = svgEl("g", { class: "yarn" });
  g.append(
    svgEl("path", { d, class: "string-shadow", "stroke-width": sw * 1.1, transform: `translate(${sw * 0.9},${sw * 2.2})`, filter: "url(#string-blur)" }),
    svgEl("path", { d, class: "string", stroke: shade(color, -0.3), "stroke-width": sw }),
    svgEl("path", { d, class: "string", stroke: shade(color, 0.25), "stroke-width": sw * 0.5, "stroke-dasharray": `${sw * 0.9} ${sw * 1.1}` }),
    svgEl("path", { d, class: "string", stroke: shade(color, -0.5), "stroke-width": sw * 0.25, "stroke-dasharray": `${sw * 0.6} ${sw * 1.4}`, "stroke-dashoffset": sw * 0.9 }),
  );
  return g;
}

// Sagging string: control points between the two ends are pulled down.
function stringPath(p, q, sag) {
  const d = Math.hypot(q.x - p.x, q.y - p.y) * sag;
  return `M${p.x},${p.y} C${p.x + (q.x - p.x) * 0.3},${p.y + (q.y - p.y) * 0.3 + d} ${p.x + (q.x - p.x) * 0.7},${p.y + (q.y - p.y) * 0.7 + d} ${q.x},${q.y}`;
}

// Layers: cards and labels < strings (#strings) < pins (#pins).
function drawPinsAndStrings(layout, editing) {
  const svg = document.getElementById("strings");
  const pinSvg = document.getElementById("pins");
  const W = innerWidth;
  const H = innerHeight;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  pinSvg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const pinR = W * 0.0048;
  // Pins stuck to a deleted card are not drawn.
  const alive = layout.pins.filter((p) => !p.on || byId(p.on));
  const points = new Map(alive.map((p) => [p.id, pinPoint(p)]));
  const colors = new Set(alive.map((p) => validHex(p.color)));
  const strings = svgEl("g", {});
  for (const s of layout.strings) {
    const p = points.get(s.a);
    const q = points.get(s.b);
    if (!p || !q) continue;
    const d = stringPath(p, q, s.sag ?? 0.3);
    const yarn = drawString(d, validHex(s.color), W);
    yarn.dataset.id = s.id;
    if (editing) yarn.append(svgEl("path", { d, class: "string-hit", "stroke-width": pinR * 1.6 }));
    strings.append(yarn);
  }
  const pins = svgEl("g", {});
  for (const p of alive) {
    const pt = points.get(p.id);
    const g = drawPin(pt.x, pt.y, pinR, validHex(p.color));
    g.dataset.id = p.id;
    pins.append(g);
  }
  svg.replaceChildren(defsFor(pinR, colors), strings);
  pinSvg.replaceChildren(defsFor(pinR, colors), pins);
}

// Redraws the whole board from the document (the editor calls this on every change).
// The safe area and background are written to body's style (PNG export also carries over body's classes and style).
function applySettings(doc) {
  const { safe, background: bg } = doc.settings;
  const b = document.body;
  for (const k of ["top", "right", "bottom", "left"]) b.style.setProperty(`--safe-${k}`, `${safe[k]}px`);
  for (const c of [...b.classList]) if (c.startsWith("bg-")) b.classList.remove(c);
  const src = bg.kind === "image" && bg.image ? getImage(bg.image) : null;
  b.classList.add(`bg-${bg.kind === "image" && !src ? "cork" : bg.kind}`);
  if (!bg.vignette) b.classList.add("bg-novignette");
  b.style.setProperty("--plain", validHex(bg.color));
  b.style.setProperty("--dim", String(Math.max(0, Math.min(0.9, Number(bg.dim) || 0))));
  // Don't rewrite the large data URL on every draw.
  const key = src ? bg.image : "";
  if (b.dataset.bgImage !== key) {
    b.dataset.bgImage = key;
    if (src) b.style.setProperty("--bg-image", `url("${src}")`);
    else b.style.removeProperty("--bg-image");
  }
}

function draw(doc, layout, editing) {
  applySettings(doc);
  syncCards(doc);
  applyLayout(doc, layout);
  drawPinsAndStrings(layout, editing);
}

async function main() {
  const params = new URLSearchParams(location.search);
  const ratio = params.get("r") === "16x9" ? "16x9" : "16x10";
  const editing = params.get("edit") === "1";
  document.documentElement.dataset.ratio = ratio;
  const doc = loadDoc();
  // Items not edited by hand in this ratio follow their position in the other ratio (see store.js deriveLayout).
  deriveLayout(doc, ratio);
  const layout = doc[ratio];
  layout.items ??= {};
  layout.pins ??= [];
  layout.strings ??= [];
  applySettings(doc);
  syncCards(doc);
  applyLayout(doc, layout);
  // Sample characters (escaped) that also force-load the latin-ext font subset.
  await document.fonts.load("600 20px Caveat", "\u011f\u00fc\u015f\u0131\u0130\u00f6\u00e7");
  await document.fonts.ready;
  await Promise.all([...document.images].map((img) => img.decode().catch(() => undefined)));
  drawPinsAndStrings(layout, editing);
  if (editing && window.startEditor) window.startEditor(doc, ratio);
  document.body.dataset.count = String(Object.keys(doc.cards).length);
  document.body.dataset.ready = "1";
}

main();
