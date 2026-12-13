// Opens the board page in headless Chrome and checks:
// whether the font loaded and whether any image is broken (errors); whether every item is fully inside the safe zone (warning).
// The safe zone comes from the board's settings (the #board box). Requires Google Chrome (macOS path, see CHROME below).
// Usage: start the server first (make run), then
//   node scripts/verify.mjs "http://127.0.0.1:8080/index.html?r=16x10" [--doc board.json] [--screenshot out.png]
// With --screenshot, a 2x-scale PNG is captured in the same session once the page is ready and the checks pass.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const VIEWPORTS = { "16x10": [1920, 1200], "16x9": [1920, 1080] };

const url = process.argv[2];
const shotIdx = process.argv.indexOf("--screenshot");
// --doc board.json: this document (the JSON exported by the playground) is loaded into localStorage before the page opens.
const docIdx = process.argv.indexOf("--doc");
const docPath = docIdx > 0 ? process.argv[docIdx + 1] : null;
const shotPath = shotIdx > 0 ? process.argv[shotIdx + 1] : null;
if (!url) {
  console.error("usage: node scripts/verify.mjs <url>");
  process.exit(2);
}
const ratio = new URL(url).searchParams.get("r") ?? "16x10";
const [width, height] = VIEWPORTS[ratio] ?? VIEWPORTS["16x10"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timeout: ${label}`);
}

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "vb-chrome-"));
  const chrome = spawn(CHROME, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--allow-file-access-from-files",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    `--window-size=${width},${height}`,
    "about:blank",
  ], { stdio: "ignore" });

  try {
    const portFile = join(profile, "DevToolsActivePort");
    await waitFor(() => existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n"), 10000, "chrome startup");
    const port = readFileSync(portFile, "utf8").split("\n")[0];
    const targets = await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null);
      if (!res) return null;
      const list = await res.json();
      return list.find((t) => t.type === "page") ?? null;
    }, 10000, "page target");

    const ws = new WebSocket(targets.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let nextId = 1;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    };
    const send = (method, params = {}) => new Promise((res) => {
      const id = nextId++;
      pending.set(id, res);
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      return r.result?.result?.value;
    };

    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    if (docPath) {
      const doc = JSON.parse(readFileSync(docPath, "utf8"));
      const images = doc.images ?? {};
      delete doc.images;
      const entries = [["vision-board:doc", JSON.stringify(doc)], ...Object.entries(images).map(([id, data]) => [`vision-board:img:${id}`, data])];
      // Open the same page once to populate localStorage, then load it again.
      await send("Page.navigate", { url });
      await waitFor(() => evaluate("document.readyState === 'complete'"), 15000, "initial load");
      await evaluate(`(() => { localStorage.clear(); for (const [k, v] of ${JSON.stringify(entries)}) localStorage.setItem(k, v); })()`);
    }
    await send("Page.navigate", { url });
    await waitFor(() => evaluate("document.body && document.body.dataset.ready === '1'"), 15000, "page ready (data-ready)");

    const report = await evaluate(`(() => {
      const W = innerWidth, H = innerHeight;
      const b = document.getElementById('board').getBoundingClientRect();
      const safe = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      const out = { fontLoaded: document.fonts.check('600 16px Caveat', 'a\u015f\u011f\u0130\u0131\u00f6\u00fc\u00e7'), broken: [], outOfBounds: [], inSafeZone: [] };
      for (const img of document.images) {
        if (!img.complete || img.naturalWidth === 0) out.broken.push(img.getAttribute('src'));
      }
      for (const el of document.querySelectorAll('.item')) {
        const r = el.getBoundingClientRect();
        const id = el.dataset.id || el.className;
        if (r.left < 0 || r.top < 0 || r.right > W || r.bottom > H) out.outOfBounds.push(id);
        const miss = [];
        if (r.top < safe.top) miss.push('menubar');
        if (r.right > safe.right) miss.push('icons');
        if (r.left < safe.left) miss.push('left');
        if (r.bottom > safe.bottom) miss.push('bottom');
        if (miss.length) out.inSafeZone.push(id + '@' + miss.join('+') + ':' + Math.round(Math.max(safe.top - r.top, r.right - safe.right, safe.left - r.left, r.bottom - safe.bottom)) + 'px');
      }
      out.items = document.querySelectorAll('.item').length;
      out.expected = Number(document.body.dataset.count);
      return out;
    })()`);

    console.log(JSON.stringify({ url, ratio, ...report }, null, 2));
    // Layout is done by hand, so overflowing the safe zone does not fail the render; it is reported as a warning.
    const failed = !report.fontLoaded || report.broken.length || report.items !== report.expected || !report.expected;
    if (report.inSafeZone.length) console.error(`warning (${ratio}): outside safe zone: ${report.inSafeZone.join(", ")}`);
    if (!failed && shotPath) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
      await waitFor(() => evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))"), 5000, "repaint");
      const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      writeFileSync(shotPath, Buffer.from(shot.result.data, "base64"));
    }
    ws.close();
    process.exitCode = failed ? 1 : 0;
  } finally {
    chrome.kill();
    await sleep(200);
    rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
