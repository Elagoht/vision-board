// Renders the board to PNG inside the browser (no server or headless Chrome needed).
// Method: the board page's DOM, together with its styles and embedded fonts, is placed inside an SVG <foreignObject>;
// the SVG is loaded as an <img> and drawn onto a canvas. Images are already data URLs, so the canvas is not tainted.
// This file is loaded on the board page (index.html); the playground calls it for the board it opens in a hidden iframe.

// vw/vh units are unreliable inside foreignObject: values in the stylesheet text are converted to pixels.
function fixViewportUnits(css, W, H) {
  return css
    .replace(/(-?\d*\.?\d+)vw\b/g, (_, n) => `${(Number(n) * W) / 100}px`)
    .replace(/(-?\d*\.?\d+)vh\b/g, (_, n) => `${(Number(n) * H) / 100}px`);
}

async function toDataUrl(url) {
  const blob = await (await fetch(url)).blob();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

// Text of the page's stylesheets; font files referenced in @font-face are embedded as data URLs.
async function inlineStyles() {
  const parts = [];
  for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
    const base = new URL(link.href, location.href);
    let css = await (await fetch(base)).text();
    const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]).filter((u) => !u.startsWith("data:"));
    for (const u of new Set(urls)) css = css.split(u).join(await toDataUrl(new URL(u, base)));
    parts.push(css);
  }
  return parts.join("\n");
}

// Renders the board page (this document) to a PNG Blob at scale times the resolution.
async function renderBoardPng(scale = 2) {
  const W = innerWidth;
  const H = innerHeight;
  // html/body selectors are moved to the root container (.vb-root) inside foreignObject.
  const css = fixViewportUnits(await inlineStyles(), W, H)
    .replace(/\bhtml,\s*body\s*\{/g, ".vb-root {")
    .replace(/(^|[},\s])body(?=[\s.{:,[])/g, "$1.vb-root");
  const root = document.createElement("div");
  // body's background classes and settings variables (safe area, background image) are moved to the root.
  root.className = `vb-root ${document.body.className}`;
  root.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  root.setAttribute("style", `${document.body.style.cssText};position:relative;overflow:hidden;width:${W}px;height:${H}px`);
  const style = document.createElement("style");
  style.textContent = css;
  root.append(style);
  for (const child of document.body.children) if (child.tagName !== "SCRIPT") root.append(child.cloneNode(true));
  const xhtml = new XMLSerializer().serializeToString(root);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * scale}" height="${H * scale}" viewBox="0 0 ${W} ${H}"><foreignObject x="0" y="0" width="${W}" height="${H}">${xhtml}</foreignObject></svg>`;
  const img = new Image();
  // data URL (not blob): Chrome doesn't taint the canvas when drawing a foreignObject SVG from a data URL.
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d");
  // Short wait after the first draw, then a second draw, so embedded fonts also load inside the SVG.
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  await new Promise((r) => setTimeout(r, 150));
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("could not create PNG"))), "image/png"));
}
