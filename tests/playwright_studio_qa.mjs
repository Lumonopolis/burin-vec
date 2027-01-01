import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const WEB_DIR = join(ROOT, "web");
const OUT_DIR = join(ROOT, "bench", "results", "studio_qa");
mkdirSync(OUT_DIR, { recursive: true });

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    "playwright-core",
    "playwright",
    "/opt/homebrew/lib/node_modules/agent-browser/node_modules/playwright-core/index.mjs",
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      return await import(c);
    } catch (err) {
      if (err.code !== "ERR_MODULE_NOT_FOUND" || c === process.env.PLAYWRIGHT_MODULE) throw err;
    }
  }
  throw new Error("Could not import playwright or playwright-core");
}

function findChromiumExecutable() {
  if (process.env.CHROMIUM_EXECUTABLE && existsSync(process.env.CHROMIUM_EXECUTABLE)) {
    return process.env.CHROMIUM_EXECUTABLE;
  }
  const cacheDir = join(process.env.HOME || "", "Library", "Caches", "ms-playwright");
  if (existsSync(cacheDir)) {
    for (const d of readdirSync(cacheDir).sort().reverse()) {
      if (!d.startsWith("chromium")) continue;
      for (const rel of [
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-headless-shell-mac-arm64/chrome-headless-shell",
      ]) {
        const p = join(cacheDir, d, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  for (const sysPath of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ]) {
    if (existsSync(sysPath)) return sysPath;
  }
  return undefined;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".md": "text/markdown; charset=utf-8",
};

function startServer() {
  return new Promise((resolveServer) => {
    const srv = createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const full = resolve(WEB_DIR, rel);
      if ((full !== WEB_DIR && !full.startsWith(WEB_DIR + sep)) || !existsSync(full) || statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = extname(full).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      res.end(readFileSync(full));
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      resolveServer({ srv, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function sampleCanvasHash(page) {
  return page.evaluate(() => {
    const c = document.getElementById("main-canvas");
    const ctx = c.getContext("2d");
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let hash = 2166136261;
    const step = Math.max(1, Math.floor((width * height) / 4000));
    for (let i = 0; i < width * height; i += step) {
      const o = i * 4;
      rSum += data[o];
      gSum += data[o + 1];
      bSum += data[o + 2];
      hash = Math.imul(hash ^ data[o] ^ (data[o + 1] << 8) ^ (data[o + 2] << 16), 16777619) >>> 0;
    }
    const cnt = Math.ceil((width * height) / step);
    return { width, height, hash, meanR: rSum / cnt, meanG: gSum / cnt, meanB: bSum / cnt };
  });
}

const baselineDir = process.env.BURIN_BASELINE_DIR;
const baseline = baselineDir && JSON.parse(readFileSync(join(baselineDir, "baseline.json"), "utf8"));

function inspectExport(id, name, bytes) {
  const info = { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  if (baselineDir) {
    assert.deepEqual(info, baseline[id], id);
    assert.ok(bytes.equals(readFileSync(join(baselineDir, id))), id + " differs from original: " + info.sha256);
  }
  if (id.endsWith("-png")) {
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.ok(bytes.length > 50_000 && name.includes(id.split("-")[0]));
    const scale = id === "engraving-png" ? 2 : 1;
    info.pixels = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    assert.deepEqual(info.pixels, [800 * scale, 960 * scale]);
    return info;
  }
  const text = bytes.toString("utf8");
  assert.doesNotMatch(text, /nan|\binf(inity)?\b/i);
  if (id.endsWith("ribbon-svg")) {
    assert.ok(text.startsWith("<svg ") && text.includes("powerstroke") && text.includes("inkscape:original-d"));
    assert.ok(bytes.length < 2_000_000);
  } else if (id.endsWith("plotter-svg")) {
    assert.ok(text.includes('id="primary"') && text.includes('id="crosshatch"'));
    assert.match(text, /M[0-9.-]+ [0-9.-]+c/);
  } else if (id.endsWith("grbl")) {
    assert.ok(name.endsWith(".nc") && text.includes("G54") && text.includes("G21"));
    assert.ok(text.includes("M3 S12000") && text.trimEnd().endsWith("M2"));
    assert.ok(bytes.length < 850_000);
    const cuts = [...text.matchAll(/^G1 .*?\bZ(\S+)/gm)];
    assert.ok(cuts.length > 1000);
    for (const [, z] of cuts) assert.ok(+z <= 0.001 && +z >= -2.001, "GRBL Z " + z);
    info.moves = cuts.length;
  } else if (id === "imperial") {
    assert.ok(text.includes("G0 Z0.1969") && text.includes("F35.43") && text.includes("F11.81"), "Tab changed untouched inch fields");
    assert.ok(text.includes("G20") && text.includes("Stepdown:") && !/G21|M3|M5/.test(text));
  } else if (id.endsWith("linuxcnc")) {
    assert.ok(name.endsWith(".ngc") && text.includes("G64 P0.025") && text.includes("G80"));
  } else if (id.endsWith("mach3")) {
    assert.ok(name.endsWith(".tap") && text.includes("G80") && text.includes("G64") && text.trimEnd().endsWith("M30"));
  } else if (id.endsWith("shopbot")) {
    assert.ok(name.endsWith(".sbp") && text.includes("SA\n") && text.includes("IF %(25)=0 THEN GOTO UNIT_ERR"));
    assert.ok(text.includes("UNIT_ERR:") && text.includes("PAUSE 4") && text.includes("M3,") && text.trimEnd().endsWith("END"));
  } else assert.fail(id);
  return info;
}

async function layout(page, mobile) {
  const probe = await page.evaluate(() => {
    const doc = document.documentElement;
    const sizes = {}, blocked = [], clipped = [], tinyText = [];
    const y0 = scrollY;
    for (const el of document.querySelectorAll('button,select,input[type=number],a[href],[role=slider],#upload')) {
      if (!el.checkVisibility() || !el.getClientRects().length) continue;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const { x, y, width, height, right, bottom } = el.getBoundingClientRect();
      const key = el.id || Object.entries(el.dataset).flat().join("-") || el.innerText;
      sizes[key] = [Math.floor(width), Math.floor(height)];
      if (x < -0.1 || y < -0.1 || right > innerWidth + 0.1 || bottom > innerHeight + 0.1) clipped.push(key);
      if (!el.disabled && !el.contains(document.elementFromPoint(x + width/2, y + height/2))) blocked.push(key);
      if (el.matches("input,select") && parseFloat(getComputedStyle(el).fontSize) < 16) tinyText.push(key);
    }
    scrollTo(0, y0);
    return { width: doc.scrollWidth, height: doc.scrollHeight, clipped, blocked, tinyText, sizes };
  });
  assert.equal(probe.width, page.viewportSize().width);
  assert.deepEqual(probe.clipped, []);
  assert.deepEqual(probe.blocked, []);
  if (mobile) {
    assert.deepEqual(probe.tinyText, []);
    for (const [id, dims] of Object.entries(probe.sizes)) {
      assert.ok(Math.min(...dims) >= (id.startsWith("plate-") ? 48 : 44), id + " " + dims);
    }
  } else assert.equal(probe.height, page.viewportSize().height);
  return probe;
}

async function exercise(browser, url, mobile) {
  const name = mobile ? "mobile" : "desktop";
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 };
  const dpr = mobile ? 3 : 1;
  const context = await browser.newContext({ viewport, deviceScaleFactor: dpr, hasTouch: mobile, isMobile: mobile, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const steps = [], screenshots = [], errors = [], downloads = {};
  const flow = { name, route: "/", viewport, dpr, input: mobile ? "touch and keyboard" : "mouse and keyboard", steps };
  const session = mobile ? await context.newCDPSession(page) : null;
  const el = s => page.locator(s);
  const activate = s => mobile ? el(s).tap() : el(s).click();
  const txt = s => el(s).textContent().then(v => v.trim());
  const now = s => el(s).getAttribute("aria-valuenow").then(Number);
  const stats = () => page.evaluate(() => window.__burinStats);
  const sample = () => sampleCanvasHash(page);
  const step = (action, assertions, evidence) => {
    console.log(name, action);
    steps.push({ action, assertions, status: "pass", evidence });
  };
  async function capture(label, fullPage = mobile) {
    const file = name + "_" + label + ".png";
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: join(OUT_DIR, file), fullPage, animations: "disabled" });
    screenshots.push(file);
  }
  async function drag(selector, start, end, delta = false) {
    await el(selector).evaluate(e => e.scrollIntoView({block: "center", behavior: "instant"}));
    const box = await el(selector).boundingBox();
    const x = box.x + box.width * start[0], y = box.y + box.height * start[1];
    const dx = delta ? end[0] : (end[0] - start[0]) * box.width;
    const dy = delta ? end[1] : (end[1] - start[1]) * box.height;
    if (mobile) {
      for (let i = 0; i <= 8; i++) {
        await session.send("Input.dispatchTouchEvent", {
          type: i ? "touchMove" : "touchStart", touchPoints: [{x: x + dx * i/8, y: y + dy * i/8}],
        });
      }
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 8 });
      await page.mouse.up();
    }
  }
  async function ready(after = -1) {
    await page.waitForFunction(prev => {
      const s = window.__burinStats;
      return s && !s.loading && s.strokes > 0 && s.revision > prev;
    }, after);
    const s = await stats();
    assert.ok(s.wasmReady && !s.error, JSON.stringify(s));
    return s;
  }
  async function reengrave(action) {
    const prev = (await stats()).revision;
    await action();
    return ready(prev);
  }
  async function view(mode) {
    await activate("[data-view=" + mode + "]");
    assert.equal((await stats()).viewMode, mode);
  }
  async function edit(field, n) {
    const target = el("#cam-" + field);
    if (mobile) await target.tap();
    await target.fill(String(n));
    await target.press("Tab");
    assert.equal(Number(await target.inputValue()), n, field);
    assert.ok(await target.evaluate(e => e.checkValidity()), field);
  }
  async function download(kind) {
    const [dl] = await Promise.all([page.waitForEvent("download"), activate("#exp-" + kind)]);
    const file = dl.suggestedFilename();
    assert.match(await txt("#message"), /pulled/i);
    return { file, bytes: readFileSync(await dl.path()) };
  }
  async function pull(id, kind = "gcode") {
    const { file, bytes } = await download(kind);
    downloads[id] = inspectExport(id, file, bytes);
  }
  async function bundle(mode) {
    if (await el("#work-toggle").getAttribute("aria-expanded") !== "true") await activate("#work-toggle");
    for (const kind of ["ribbon-svg", "plotter-svg", "png"]) await pull(mode + "-" + kind, kind);
    for (const controller of ["grbl", "linuxcnc", "mach3", "shopbot"]) {
      await el("#cam-controller").selectOption(controller);
      await pull(mode + "-" + controller);
    }
    await el("#cam-controller").selectOption("grbl");
    step("Pull all seven " + mode + " files", ["PowerStroke", "Plotter layers", "PNG dimensions", "Four CNC dialects", "Pull confirmation"]);
  }

  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  page.on("pageerror", err => errors.push(err.message));
  page.on("requestfailed", req => errors.push(req.url() + " " + req.failure()?.errorText));
  page.on("response", res => { if (res.status() >= 400) errors.push(res.status() + " " + res.url()); });
  await page.goto(url, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  const initial = await ready();
  assert.equal(initial.strokes, 3889);
  assert.equal(await el("#message").getAttribute("aria-live"), "polite");
  assert.ok(initial.wasmBytes > 22000 && initial.wasmBytes <= 32768);
  assert.match(await txt("#caption"), /Lincoln.*public domain/i);
  assert.ok(await el("#upload").evaluate(e => { e.focus(); const ok = document.activeElement === e; e.blur(); return ok; }));
  assert.equal(initial.viewMode, "engraving");
  assert.equal(await el("#work-toggle").getAttribute("aria-expanded"), "false");
  assert.equal(await el("#val-pitch").getAttribute("for"), "sl-pitch");
  assert.equal(await el("[data-preset=banknote]").getAttribute("aria-pressed"), "true");
  const proofLayout = await layout(page, mobile);
  const proof = await sample();
  await capture(mobile ? "banknote_lincoln" : "hero_banknote_lincoln", false);
  if (mobile) await capture("full");
  step("Open Lincoln on Banknote", ["WASM", "3,889 strokes", "Public domain credit", "Controls fit", "Work order folded"]);

  await bundle("engraving");
  await activate("#work-toggle");
  await view("vcarve");
  assert.equal(await el("#work-toggle").getAttribute("aria-expanded"), "true");
  const plateLayout = await layout(page, mobile);
  const brass = await sample();
  assert.ok(brass.hash !== proof.hash && brass.meanR > brass.meanB + 25);
  await capture(mobile ? "vcarve_lincoln" : "vcarve_brass_lincoln");
  await bundle("vcarve");
  for (const kind of ["ribbon-svg", "plotter-svg", "grbl", "linuxcnc", "mach3", "shopbot"]) {
    assert.deepEqual(downloads["engraving-" + kind], downloads["vcarve-" + kind]);
  }
  await view("paths");
  await pull("paths-png", "png");
  await view("split");
  await pull("split-png", "png");
  await view("vcarve");
  step("Compare plate and proof, pull Paths and Split", ["Golden relief", "Identical vector and toolpath bytes", "Four PNGs"]);

  const camStats = () => txt("#cam-stats");
  const defaults = { width: 150, height: 180, depth: 2, stepdown: 0, safez: 5, rpm: 12000, feed: 900, plunge: 300 };
  assert.equal(await el("[data-units=mm]").getAttribute("aria-pressed"), "true");
  for (const [field, value] of Object.entries(defaults)) {
    const input = el("#cam-" + field);
    assert.equal(Number(await input.inputValue()), value, field);
    assert.ok(await input.evaluate(e => e.checkValidity()), field);
    await input.fill("");
    if (field === "width") assert.equal(Number(await el("#cam-height").inputValue()), 180);
    await input.blur();
    assert.equal(Number(await input.inputValue()), value, field + " after blur");
  }
  assert.match(await camStats(), /Z\s*[-−]0\.67 mm.*cuts.*[~≈]/i);
  assert.match(await txt("#safety"), /air-cut/i);
  assert.ok(await el("#safety").isVisible());
  if (!mobile) {
    const safety = await el("#safety").boundingBox();
    assert.ok(safety.y + safety.height <= viewport.height);
  }
  await el("#cam-depth").fill("-2");
  await el("#cam-depth").blur();
  assert.equal(Number(await el("#cam-depth").inputValue()), .05);
  await edit("depth", 2);
  await activate("[data-units=in]");
  for (const field of Object.keys(defaults)) await el("#cam-" + field).press("Tab");
  await edit("stepdown", .02);
  await edit("rpm", 0);
  await pull("imperial");
  await activate("[data-units=mm]");
  await edit("rpm", defaults.rpm);
  await edit("stepdown", 0);
  for (const [field, value] of Object.entries({ feed: 800, plunge: 350, rpm: 9000, safez: 8 })) {
    await edit(field, value);
    await edit(field, defaults[field]);
  }
  await activate("#btn-tearout-map");
  assert.ok(await el("#cam-tearout").isVisible());
  assert.match(await txt("#cam-tearout"), /tear-out risk.*pitch.*mm/i);
  await edit("width", 420);
  assert.equal(Number(await el("#cam-height").inputValue()), 504);
  await edit("depth", .8);
  assert.doesNotMatch(await txt("#cam-tearout"), /tear-out risk|widen pitch/i);
  await edit("height", 180);
  assert.equal(Number(await el("#cam-width").inputValue()), 150);
  await activate("#btn-tearout-map");
  await edit("depth", .35);
  const shallow = await sample();
  assert.notEqual(shallow.hash, brass.hash);
  assert.match(await camStats(), /0\.35 mm/);
  await edit("depth", 2);
  await edit("stepdown", .4);
  const multiplePasses = await camStats();
  assert.match(multiplePasses, /passes/i);
  assert.ok(await el("#cam-stats").evaluate(e => e.scrollWidth <= e.clientWidth + 1 && getComputedStyle(e).textOverflow !== "ellipsis"));
  await layout(page, mobile);
  await capture("vcarve_brass_cam");
  await edit("stepdown", 0);
  step("Edit all eight work order values and pull imperial GRBL", [
    "Blank fields recover", "Tab preserves full inch precision", "Locked aspect in both directions", "Air-cut notice",
    "Ridge warning clears on 420 mm plate", "Depth changes relief", "Spindle off and stepdown in G20",
  ], { multiplePasses });

  const reliefs = new Set([brass.hash]);
  for (const deg of [30, 60, 90]) {
    await activate("[data-vbit='" + deg + "']");
    const h = await sample();
    if (deg === 60) assert.equal(h.hash, brass.hash);
    else reliefs.add(h.hash);
  }
  for (const stock of ["maple", "slate", "rag", "walnut"]) {
    await activate("[data-mat=" + stock + "]");
    const h = await sample();
    if (stock === "rag") assert.ok(h.meanR > 140, JSON.stringify(h));
    reliefs.add(h.hash);
  }
  assert.equal(reliefs.size, 7);
  await activate("[data-vbit='60']");
  await activate("[data-mat=brass]");
  assert.equal(await now("#light-puck"), -135);
  const radius = (await el("#ring").boundingBox()).width / 2;
  await drag("#light-puck", [.5, .5], [radius * 1.21, radius * 1.57], true);
  const angle = await now("#light-puck");
  assert.notEqual(angle, -135);
  const preview = await el("#main-canvas").evaluateHandle(async canvas => {
    await new Promise(requestAnimationFrame);
    return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  });
  const { bytes } = await download("png");
  const diff = await preview.evaluate(async (image, base64) => {
    const png = new Image();
    png.src = "data:image/png;base64," + base64;
    await png.decode();
    if (png.width !== image.width || png.height !== image.height) throw new Error("Relief PNG size mismatch");
    const ctx = new OffscreenCanvas(png.width, png.height).getContext("2d");
    ctx.drawImage(png, 0, 0);
    const data = ctx.getImageData(0, 0, png.width, png.height).data;
    let changed = 0, maxDelta = 0;
    for (let i = 0; i < data.length; ++i) {
      if (i % 4 === 3 || data[i] === image.data[i]) continue;
      changed++;
      maxDelta = Math.max(maxDelta, Math.abs(data[i] - image.data[i]));
    }
    return { changed, maxDelta, samples: png.width * png.height * 3 };
  }, bytes.toString("base64"));
  await preview.dispose();
  assert.ok(diff.maxDelta <= 1 && diff.changed <= diff.samples * .0001, JSON.stringify(diff));
  assert.notEqual((await sample()).hash, brass.hash);
  await el("#light-puck").press("ArrowRight");
  assert.equal(await now("#light-puck"), angle + 5);
  if (mobile) await el("#light-puck").press("Home");
  else await el("#light-puck").dblclick();
  assert.equal(await now("#light-puck"), -135);
  const reset = await download("png");
  assert.deepEqual(inspectExport("vcarve-png", reset.file, reset.bytes), downloads["vcarve-png"]);
  step("Try three V bits and five stocks, drag and step the lamp", [
    "Distinct rendered reliefs", "Preview within one RGB level of PNG on at most 0.01% differing channels",
    "5° keyboard step", "Reset restores original PNG bytes",
  ], { angle, diff });

  await reengrave(() => activate("[data-plate=vermeer]"));
  await view("engraving");
  assert.ok(!(await el("#light-puck").isVisible()));
  const paper = await sample();
  await reengrave(() => activate("#btn-invert"));
  const slate = await sample();
  assert.ok(slate.hash !== paper.hash && slate.meanR < 90);
  const corner = await el("#main-canvas").evaluate(c => {
    const d = c.getContext("2d").getImageData(8, 8, 24, 24).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i];
    return sum / (d.length / 4);
  });
  assert.ok(corner < 32);
  if (!mobile) await capture("invert_slate_vermeer");
  await reengrave(() => activate("#btn-invert"));
  assert.equal((await sample()).hash, paper.hash);
  step("Invert and restore Vermeer", ["Dark slate background", "Clean corner", "Restored proof"], { corner });

  await view("paths");
  const before = await sample();
  await activate("#btn-flow-brush");
  assert.equal(await el("#btn-flow-brush").getAttribute("aria-pressed"), "true");
  await reengrave(() => drag("#main-canvas", [.25,.35], [.72,.35]));
  assert.match(await txt("#guide-count"), /1 flow/i);
  assert.notEqual((await sample()).hash, before.hash);
  await activate("#btn-detail-brush");
  await reengrave(() => drag("#main-canvas", [.36,.42], [.48,.50]));
  assert.match(await txt("#guide-count"), /1 flow.*1 detail/i);
  await layout(page, mobile);
  await capture("flow_guide_vermeer");
  await reengrave(() => activate("#guide-undo"));
  assert.match(await txt("#guide-count"), /1 flow/i);
  assert.doesNotMatch(await txt("#guide-count"), /detail/i);
  await reengrave(() => activate("#guide-clear"));
  await activate("#btn-detail-brush");
  assert.equal((await sample()).hash, before.hash);
  step("Draw flow and detail on Paths, undo and clear", ["Canvas changed", "Detail removed first", "Original paths restored"]);

  await view("vcarve");
  await activate("[data-mat=walnut]");
  const walnut = await sample();
  assert.ok(walnut.meanR > walnut.meanB + 15);
  if (!mobile) await capture("vcarve_walnut_vermeer");
  await activate("#btn-tearout-map");
  const hot = await sample();
  assert.ok(hot.hash !== walnut.hash && hot.meanR > walnut.meanR + 10);
  const risk = (await stats()).tearoutFragilePct;
  assert.ok(risk > 0);
  assert.match(await txt("#risk-percent"), /%/);
  assert.ok(await el("#risk-percent").isVisible());
  await layout(page, mobile);
  await capture("walnut_tearout_heatmap");
  await activate("#btn-tearout-map");
  assert.ok(!(await el("#risk-percent").isVisible()));
  await activate("#btn-tearout-map");
  assert.match(await txt("#risk-percent"), /%/);
  assert.ok(await el("#risk-percent").isVisible());
  assert.equal((await stats()).tearoutFragilePct, risk);
  await activate("#btn-tearout-map");
  await view("split");
  await layout(page, mobile);
  assert.ok((await el("#split-divider").boundingBox()).height > 200);
  await drag("#split-divider", [.5, .5], [-46, 0], true);
  const ratio = await now("#split-divider");
  assert.ok(ratio < 50 && ratio > 5);
  await el("#split-divider").press("ArrowRight");
  assert.equal(await now("#split-divider"), ratio + 5);
  await capture("split_vermeer");
  step("Toggle walnut tear-out twice, drag and nudge Split", ["Red overlay", "Stable percent after toggle", "Split stepped right"], { risk, ratio });

  await reengrave(() => activate("[data-plate=liberty]"));
  await view("engraving");
  await reengrave(() => activate("[data-preset=vcarve]"));
  await reengrave(() => activate("[data-preset=woodcut]"));
  assert.match(await txt("#val-cross"), /^off$/i);
  assert.equal(await txt("#val-width"), "1.12×");
  assert.equal(await now("#sl-width"), 1.12);
  const wood = await sample();
  await reengrave(() => activate("[data-preset=copperplate]"));
  const copper = await sample();
  assert.notEqual(copper.hash, wood.hash);
  const values = {};
  for (const key of ["width", "pitch", "flow", "cross", "gamma"]) {
    const selector = "#sl-" + key;
    assert.equal(await el(selector).getAttribute("role"), "slider");
    const range = await el(selector).evaluate(e => ["min", "max", "step"].map(a => Number(e.getAttribute(a))));
    const [min, max, increment] = range;
    const wanted = { width: 1.25, pitch: 4.6, flow: .4, cross: .6, gamma: 1.3 }[key];
    const apply = fn => key === "width" ? fn() : reengrave(fn);
    const pos = v => (v-min)/(max-min);
    const initialPosition = pos(await now(selector));
    const track = selector + " .wave-range";
    await apply(() => drag(track, [initialPosition, .5], [pos(wanted), .5]));
    values[key] = await now(selector);
    assert.ok(Math.abs(values[key]-wanted) < .001, key + " " + values[key]);
    if (key === "width") assert.notEqual((await sample()).hash, copper.hash);
    await apply(() => el(selector).press("ArrowRight"));
    assert.ok(Math.abs(await now(selector) - wanted - increment) < .001, key);
  }
  const pitch = el("#sl-pitch .wave-range");
  const pitchBox = await pitch.boundingBox();
  const opts = { position: { x: pitchBox.width * 2/7, y: pitchBox.height / 2 } };
  await reengrave(() => mobile ? pitch.tap(opts) : pitch.click(opts));
  assert.equal(await now("#sl-pitch"), 5);
  await view("paths");
  if (!mobile) await capture("paths_liberty");
  step("Try all craft tools, drag and step five guilloche controls", ["Woodcut cross-hatch off", "Distinct copper proof", "Live Swell", "ARIA values and step"], values);

  await activate("#zoom-in");
  assert.equal(await txt("#zoom-fit"), "125%");
  const first = await el("#main-canvas").boundingBox();
  await drag("#main-canvas", [.5, .5], [.54, .56]);
  const panned = await el("#main-canvas").boundingBox();
  assert.ok(Math.abs(panned.x - first.x) > 1 || Math.abs(panned.y - first.y) > 1);
  await activate("#zoom-fit");
  await activate("#zoom-out");
  assert.equal(await txt("#zoom-fit"), "80%");
  await activate("#zoom-fit");
  assert.match(await txt("#zoom-fit"), /^fit$/i);
  step("Zoom, pan and reset", ["125% zoom", "Canvas moves", "Fit restored"]);

  async function choose(files) {
    const open = mobile ? () => activate("#upload") : () => el("#upload").press("Enter");
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), open()]);
    assert.equal(await chooser.element().getAttribute("id"), "file-input");
    await chooser.setFiles(files);
  }
  const prior = await sample();
  for (const [file, mimeType, buffer, expected] of [
    ["bad.svg", "image/svg+xml", Buffer.from("<svg/>"), /unsupported/i],
    ["bad.png", "image/png", Buffer.from("broken"), /corrupt|decode/i],
    ["large.png", "image/png", Buffer.alloc(25 * 1024 * 1024 + 1), /large|25 MB/i],
  ]) {
    await choose({name:file, mimeType, buffer});
    await page.waitForFunction(pattern => new RegExp(pattern, "i").test(document.querySelector("#message").textContent), expected.source);
    assert.match(await txt("#caption"), /Liberty/i);
    assert.equal((await sample()).hash, prior.hash);
  }
  const upload = join(WEB_DIR, "demos", "statue_of_liberty.png");
  if (mobile) {
    await reengrave(() => choose(upload));
  } else {
    const cdp = await context.newCDPSession(page);
    const box = await el("#main-canvas").boundingBox();
    const dispatch = type => cdp.send("Input.dispatchDragEvent", {
      type, x: box.x + box.width/2, y: box.y + box.height/2,
      data: { items: [], files: [upload], dragOperationsMask: 1 },
    });
    await dispatch("dragEnter");
    await dispatch("dragOver");
    assert.ok(await el("#drop-overlay").isVisible());
    await capture("drag_over");
    await reengrave(() => dispatch("drop"));
    await cdp.detach();
  }
  assert.match(await txt("#caption"), /statue_of_liberty/i);
  await capture("upload");
  await reengrave(() => activate("[data-plate=lincoln]"));
  await reengrave(() => activate("[data-preset=banknote]"));
  await view("engraving");
  assert.equal((await sample()).hash, proof.hash);
  step("Reject SVG, corrupt and oversized images, upload a PNG and return to Lincoln", ["Prior plate preserved", "Custom attribution", "Exact original proof"]);
  const pullCode = el("#exp-gcode");
  await pullCode.scrollIntoViewIfNeeded();
  await page.clock.install();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 500));
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    mobile ? pullCode.tap({ force: true }) : pullCode.click({ force: true }),
  ]);
  await el("#exp-gcode:not(:active)").waitFor({ state: "attached" });
  const ink = ["rgb(31, 77, 58)", "rgb(237, 241, 232)"];
  let elapsed = 0;
  const timing = [];
  for (const ms of [0, 119, 120, 2499, 2500]) {
    if (ms) await page.clock.runFor(ms - elapsed);
    elapsed = ms;
    const colors = await pullCode.evaluate(e => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color]);
    const notice = await txt("#message");
    assert.equal(await pullCode.evaluate(e => e.classList.contains("inked")), ms < 120, "Ink at " + ms + " ms");
    assert.deepEqual(colors, ms < 120 ? ink : ink.slice().reverse(), "Colors at " + ms + " ms");
    assert.equal(notice, ms < 2500 ? "pulled " + file.suggestedFilename() : "");
    timing.push({ ms, colors, notice });
  }
  step("Pull G-code with the browser clock paused", ["Solid green for 120 ms", "Real filename for 2.5 s"], timing);
  assert.deepEqual(errors, []);
  await context.close();
  return { flow: { ...flow, status: "pass" }, results: { initial, proofLayout, plateLayout, screenshots, errors }, downloads };
}

async function run() {
  const pw = await loadPlaywright();
  const chromium = pw.chromium || pw.default.chromium;
  const browser = await chromium.launch({
    executablePath: findChromiumExecutable(),
    args: ["--disable-gpu", "--use-gl=angle", "--use-angle=swiftshader"],
  });
  const { srv, url } = await startServer();
  const report = { schema_version: 1, runner: "playwright", browser: browser.version(), flows: [] };
  try {
    for (const mobile of [false, true]) {
      const { flow, results, downloads } = await exercise(browser, url, mobile);
      report.flows.push(flow);
      report[flow.name] = results;
      if (report.exports) assert.deepEqual(downloads, report.exports);
      else report.exports = downloads;
    }
    if (baseline) assert.deepEqual(Object.keys(report.exports).sort(), Object.keys(baseline).sort());
    report.comparison = {
      method: baselineDir ? "Raw file comparison and SHA-256" : "SHA-256 across viewports",
      baseline: baselineDir ? "Original Lincoln browser downloads supplied via BURIN_BASELINE_DIR" : null,
      baselineMatches: baselineDir ? Object.keys(report.exports).length * report.flows.length : 0,
      identicalAcrossViewports: true,
    };
    writeFileSync(join(OUT_DIR, "qa_report.json"), JSON.stringify(report, null, 2) + "\n");
    console.log("Desktop and mobile verification passed.", report.comparison);
  } finally {
    await browser.close();
    srv.close();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
