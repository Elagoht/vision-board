// Board document storage: the browser's localStorage, no server needed.
// The document lives under the "vision-board:doc" key (see the comment at the top of board.js for the format);
// each image lives under its own key as a base64 data URL: "vision-board:img:<id>". The document's media only
// holds { <id>: { name, width, height } }.
// Exported JSON is a single file: images are embedded (images: { <id>: data URL }) and split out again on import.
const STORE_KEY = "vision-board:doc";
const IMAGE_PREFIX = "vision-board:img:";
// Image limits: every added image is downscaled so its longest side is MAX_IMAGE_SIDE pixels and
// recompressed at decreasing quality until it fits under MAX_IMAGE_BYTES.
const MAX_IMAGE_SIDE = 1200;
const MAX_IMAGE_BYTES = 400 * 1024;
// Browsers' localStorage limit is roughly 5 million characters; the usage meter is computed against it.
const STORAGE_LIMIT_CHARS = 5 * 1024 * 1024;

function defaultDoc() {
  return {
    version: 2,
    media: {},
    cards: {
      "topic-1": { kind: "label", text: "Topic", color: "#e0782a" },
      "card-1": { kind: "card", text: "Your first goal\nsecond line is dimmed" },
      "card-2": { kind: "card", text: "To add a picture,\ndrag an image onto a card" },
      year: { kind: "year", text: String(new Date().getFullYear() + 1) },
    },
    "16x10": {
      items: {
        "topic-1": { x: 8, y: 10, rot: -2, z: 16000 },
        "card-1": { x: 10, y: 22, w: 14, rot: 2, z: 101 },
        "card-2": { x: 28, y: 20, w: 14, rot: -3, z: 102 },
        year: { x: 70, y: 40, rot: -4, z: 15900 },
      },
      pins: [],
      strings: [],
    },
  };
}

// Validates the document and fills in missing fields; throws if it is invalid.
// --- Board settings: safe area and background ---
// Safe area: margins left outside the board, in screen points (the wallpaper is drawn 1920 points wide).
// The menu bar, dock/taskbar and desktop icons sit in these margins; cards are placed in the area inside.
const SAFE_PRESETS = {
  mac: { name: "macOS (menu bar + icon column on the right)", top: 64, right: 184, bottom: 24, left: 24 },
  windows: { name: "Windows (taskbar + icon column on the left)", top: 24, right: 24, bottom: 72, left: 144 },
  linux: { name: "Linux / GNOME (top bar)", top: 56, right: 24, bottom: 24, left: 24 },
  plain: { name: "Edge margin only", top: 24, right: 24, bottom: 24, left: 24 },
};
const BACKGROUNDS = {
  cork: "Dark cork",
  "cork-light": "Light cork",
  chalk: "Chalkboard",
  felt: "Navy felt",
  plain: "Solid color",
  image: "Image",
};
const BACKGROUND_IMAGE = { maxSide: 2560, maxBytes: 1024 * 1024 };
const defaultSettings = () => ({
  safe: { preset: "mac", ...Object.fromEntries(["top", "right", "bottom", "left"].map((k) => [k, SAFE_PRESETS.mac[k]])) },
  background: { kind: "cork", color: "#2b1f17", dim: 0.25, vignette: true },
});

function normalizeDoc(doc) {
  if (!doc || typeof doc !== "object" || typeof doc.cards !== "object" || doc.cards === null) throw new Error("not a vision board document");
  doc.media ??= {};
  for (const r of ["16x10", "16x9"]) {
    if (!doc[r]) continue;
    doc[r].items ??= {};
    doc[r].pins ??= [];
    doc[r].strings ??= [];
  }
  const d = defaultSettings();
  doc.settings = { safe: { ...d.safe, ...(doc.settings?.safe ?? {}) }, background: { ...d.background, ...(doc.settings?.background ?? {}) } };
  for (const k of ["top", "right", "bottom", "left"]) {
    const v = Number(doc.settings.safe[k]);
    doc.settings.safe[k] = Number.isFinite(v) ? Math.max(0, Math.min(600, v)) : d.safe[k];
  }
  if (!(doc.settings.background.kind in BACKGROUNDS)) doc.settings.background.kind = "cork";
  doc.version = 2;
  return doc;
}

function loadDoc() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return normalizeDoc(JSON.parse(raw));
  } catch (e) {
    console.warn("could not read the saved board, opening the default", e);
  }
  return normalizeDoc(defaultDoc());
}

const getImage = (id) => localStorage.getItem(IMAGE_PREFIX + id);

// Saves; if there is not enough space, returns { ok: false, error } (the previous save is kept).
// keepImages: images to keep even if unused (for the editor's undo history).
function saveDoc(doc, keepImages = new Set()) {
  // Images no card uses are deleted, so removed images take up no space.
  const used = new Set([...Object.values(doc.cards).map((c) => c.image), doc.settings?.background?.image].filter(Boolean));
  for (const id of Object.keys(doc.media)) if (!used.has(id)) delete doc.media[id];
  for (const key of Object.keys(localStorage)) {
    const id = key.slice(IMAGE_PREFIX.length);
    if (key.startsWith(IMAGE_PREFIX) && !used.has(id) && !keepImages.has(id)) localStorage.removeItem(key);
  }
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(doc));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: quotaMessage(e) };
  }
}

// Writes the image to its own key. Throws if there is not enough space.
function putImage(id, data) {
  try {
    if (getImage(id) !== data) localStorage.setItem(IMAGE_PREFIX + id, data);
  } catch (e) {
    throw new Error(quotaMessage(e));
  }
}

const quotaMessage = (e) => (e?.name === "QuotaExceededError" ? "browser storage is full: remove a few images" : e?.message ?? String(e));

// Number of characters this app occupies in localStorage.
function storageChars() {
  let n = 0;
  for (const key of Object.keys(localStorage)) if (key.startsWith("vision-board:")) n += key.length + (localStorage.getItem(key)?.length ?? 0);
  return n;
}

// Export: the document plus the images it uses, in a single JSON.
function exportDoc(doc) {
  const images = {};
  for (const id of Object.keys(doc.media)) {
    const data = getImage(id);
    if (data) images[id] = data;
  }
  return { ...doc, images };
}

// Import: writes images to separate keys and saves the document. Also reads the old image format (media[id].data).
function importDoc(json) {
  const doc = normalizeDoc(JSON.parse(JSON.stringify(json)));
  const images = { ...(json.images ?? {}) };
  for (const [id, m] of Object.entries(doc.media)) {
    if (typeof m?.data === "string") images[id] ??= m.data;
    doc.media[id] = { name: m?.name ?? id, width: m?.width, height: m?.height };
  }
  delete doc.images;
  for (const [id, data] of Object.entries(images)) {
    if (typeof data === "string" && data.startsWith("data:image/") && doc.media[id]) putImage(id, data);
  }
  const res = saveDoc(doc);
  if (!res.ok) throw new Error(res.error);
  return doc;
}

const storageUsage = () => {
  const chars = storageChars();
  return { chars, limit: STORAGE_LIMIT_CHARS, ratio: chars / STORAGE_LIMIT_CHARS };
};

// Image id: a 64-bit FNV-1a hash of the data URL. If the same image is added twice, only one copy is kept.
function mediaId(data) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < data.length; i++) {
    const c = data.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

const dataBytes = (dataUrl) => Math.floor(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);

// Converts an image file into a data URL within the limits: downscales it and compresses it to WebP
// (or JPEG if WebP is unsupported). Returns { data, width, height }.
async function imageFileToData(file, maxSide = MAX_IMAGE_SIDE, maxBytes = MAX_IMAGE_BYTES) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w0 = img.naturalWidth || 1000;
    const h0 = img.naturalHeight || 1000;
    let scale = Math.min(1, maxSide / Math.max(w0, h0));
    for (let attempt = 0; attempt < 6; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const q of [0.85, 0.75, 0.65, 0.5]) {
        let data = canvas.toDataURL("image/webp", q);
        if (!data.startsWith("data:image/webp")) data = canvas.toDataURL("image/jpeg", q);
        if (dataBytes(data) <= maxBytes) return { data, width: canvas.width, height: canvas.height };
      }
      scale *= 0.75;
    }
    throw new Error("could not compress the image below the limit");
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Adds an image from a file: compresses it to the limits, writes it to its own key, adds it to the document's media. Returns its id.
async function addImageFile(doc, file, limits = {}) {
  const { data, width, height } = await imageFileToData(file, limits.maxSide, limits.maxBytes);
  const id = mediaId(data);
  putImage(id, data);
  doc.media[id] = { name: file.name, width, height };
  return id;
}

// --- Layout across ratios ---
// An item edited by hand in one ratio belongs to that ratio (item.own). Unedited items follow the other ratio:
// the position stays the same in percent, the size scales with screen height (16:10 → 16:9 ≈ 90%).
// Pins and strings also come from the other ratio if they were never edited in this one (no layout.ownPins).
const RATIO_HEIGHT = { "16x10": 10, "16x9": 9 };
const otherRatio = (ratio) => (ratio === "16x9" ? "16x10" : "16x9");
const emptyLayout = () => ({ items: {}, pins: [], strings: [] });

function deriveLayout(doc, ratio) {
  const other = otherRatio(ratio);
  for (const r of [ratio, other]) {
    doc[r] ??= emptyLayout();
    doc[r].items ??= {};
    doc[r].pins ??= [];
    doc[r].strings ??= [];
  }
  // Old documents: 16:10 is treated as the primary layout.
  if (!doc.linked) {
    doc.linked = true;
    for (const item of Object.values(doc["16x10"].items)) item.own = true;
    if (doc["16x10"].pins.length || doc["16x10"].strings.length) doc["16x10"].ownPins = true;
  }
  const src = doc[other];
  const dst = doc[ratio];
  const k = RATIO_HEIGHT[ratio] / RATIO_HEIGHT[other];
  const round = (n) => +n.toFixed(3);
  for (const [id, card] of Object.entries(doc.cards)) {
    const s = src.items[id];
    if (!s?.own || dst.items[id]?.own) continue;
    const item = { x: s.x, y: s.y, rot: s.rot ?? 0, z: s.z ?? 1 };
    if (card.kind === "card") {
      item.w = round((s.w ?? 12) * k);
      if (s.s != null) item.s = s.s;
    } else item.s = round((s.s ?? 1) * k);
    dst.items[id] = item;
  }
  if (src.ownPins && !dst.ownPins) {
    dst.pins = JSON.parse(JSON.stringify(src.pins));
    dst.strings = JSON.parse(JSON.stringify(src.strings));
  }
  return dst;
}
