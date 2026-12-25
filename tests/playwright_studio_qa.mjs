/* End-to-end Playwright desktop (1280x900) and phone (390x844) QA harness for burin-vec Studio.
 * Runs strictly CPU-only (--disable-gpu). Verifies 17.7 KB WASM execution, all 3 PD plates
 * (Lincoln 1863, Vermeer Pearl Earring, Statue of Liberty), 4 craft presets (Banknote / Copperplate /
 * Woodcut / 3D V-Carve), 4 view modes (Engraving / 3D V-Carve / Split / Flow + Paths), live sliders,
 * V-Bit angle & material switching, split-swipe drag + keyboard, file upload, mobile drawer,
 * zero overflow/console/page errors, and all 4 real downloaded exports (SVG, Plotter SVG, G-Code, PNG).
 */
import assert from "node:assert/strict";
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
    } catch {
      // try next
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

async function waitIdle(page) {
  await page.waitForFunction(
    () => {
      const busy = document.getElementById("busy-pill");
      const met = document.getElementById("metrics-pill");
      return busy && busy.classList.contains("hidden") && met && met.textContent && met.textContent.includes("strokes");
    },
    { timeout: 25000 },
  );
  await page.waitForTimeout(80);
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

async function setSlider(page, selector, val) {
  await page.locator(selector).evaluate((el, v) => {
    el.value = String(v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, val);
}

async function run() {
  const pw = await loadPlaywright();
  const chromium = pw.chromium || pw.default?.chromium;
  const executablePath = findChromiumExecutable();
  const { srv, url } = await startServer();

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--disable-gpu", "--use-gl=angle", "--use-angle=swiftshader", "--no-sandbox"],
  });

  const report = { desktop: {}, mobile: {}, exports: {}, errors: [] };

  try {
    // ===================== DESKTOP 1280x900 =====================
    const dCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    const page = await dCtx.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "error") report.errors.push(`desktop console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => report.errors.push(`desktop pageerror: ${err.message}`));
    page.on("response", (res) => {
      if (res.status() >= 400) report.errors.push(`desktop HTTP ${res.status()}: ${res.url()}`);
    });

    await page.goto(url, { waitUntil: "networkidle" });
    await waitIdle(page);

    const dOverflow = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      scrollH: document.documentElement.scrollHeight,
      clientH: document.documentElement.clientHeight,
      metrics: document.getElementById("metrics-pill")?.textContent || "",
      attrib: document.getElementById("attrib-pill")?.textContent || "",
    }));
    assert.ok(dOverflow.scrollW <= dOverflow.clientW, `Desktop X overflow: ${dOverflow.scrollW} > ${dOverflow.clientW}`);
    assert.ok(dOverflow.scrollH <= dOverflow.clientH, `Desktop Y overflow: ${dOverflow.scrollH} > ${dOverflow.clientH}`);
    assert.ok(dOverflow.metrics.includes("KB WASM"), `Expected WASM active, got: ${dOverflow.metrics}`);
    assert.ok(dOverflow.attrib.includes("Lincoln"), `Expected Lincoln attrib, got: ${dOverflow.attrib}`);
    // Verify Upload input is keyboard-focusable (not hidden)
    const uploadFocusable = await page.evaluate(() => {
      const inp = document.getElementById("file-input");
      inp.focus();
      const ok = document.activeElement === inp;
      inp.blur();
      return ok;
    });
    assert.ok(uploadFocusable, "File upload input must be keyboard-focusable");
    report.desktop.hero_metrics = dOverflow.metrics;

    const hEngrave = await sampleCanvasHash(page);
    await page.screenshot({ path: join(OUT_DIR, "desktop_hero_banknote_lincoln.png") });

    // 3D V-Carve Relief view (Brass + V-bit angle switch + Walnut)
    await page.click('[data-view="vcarve"]');
    await page.waitForTimeout(160);
    const hBrass60 = await sampleCanvasHash(page);
    assert.notEqual(hBrass60.hash, hEngrave.hash, "3D V-Carve relief must differ visually from Engraving");
    assert.ok(hBrass60.meanR > hBrass60.meanB + 25, `Brass relief should be warm golden, got RGB (${hBrass60.meanR.toFixed(0)}, ${hBrass60.meanG.toFixed(0)}, ${hBrass60.meanB.toFixed(0)})`);
    await page.screenshot({ path: join(OUT_DIR, "desktop_vcarve_brass_lincoln.png") });

    await page.click('[data-vbit="30"]');
    await page.waitForTimeout(100);
    const hBrass30 = await sampleCanvasHash(page);
    assert.notEqual(hBrass30.hash, hBrass60.hash, "Changing V-bit angle 60->30 must physically update relief");
    await page.click('[data-vbit="90"]');
    await page.waitForTimeout(100);
    const hBrass90 = await sampleCanvasHash(page);
    assert.notEqual(hBrass90.hash, hBrass60.hash, "Changing V-bit angle 60->90 must physically update relief");
    await page.click('[data-mat="maple"]');
    await page.waitForTimeout(80);
    const hMaple = await sampleCanvasHash(page);
    assert.notEqual(hMaple.hash, hBrass90.hash, "Maple material must render distinctly from Brass");
    await page.click('[data-mat="rag"]');
    await page.waitForTimeout(80);
    const hRag = await sampleCanvasHash(page);
    assert.ok(hRag.meanR > 140 && hRag.hash !== hMaple.hash, "Cotton Rag PBR intaglio must render cleanly");
    await page.click('[data-mat="brass"]');
    await page.click('[data-vbit="60"]');
    await page.waitForTimeout(80);

    // Drag live PBR Raking Light puck to opposite lower-right angle -> verify instant real-time relight!
    const puckBox = await page.locator("#light-puck").boundingBox();
    assert.ok(puckBox && puckBox.width >= 44, "Interactive PBR Light Puck must be visible in 3D V-Carve mode");
    const hBeforeLight = await sampleCanvasHash(page);
    await page.mouse.move(puckBox.x + puckBox.width * 0.5, puckBox.y + puckBox.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(puckBox.x + puckBox.width * 0.85, puckBox.y + puckBox.height * 0.78, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    const hAfterLight = await sampleCanvasHash(page);
    assert.notEqual(hAfterLight.hash, hBeforeLight.hash, "Dragging PBR Raking Light puck must relight relief live");
    await page.locator("#light-puck").dblclick();
    await page.waitForTimeout(80);

    // Exercise Workshop-Safe CNC CAM controls: verify full above-the-fold visibility on 1280x900 + live relief clamp + multi-pass
    const camStats0 = (await page.locator("#cam-stats").textContent()) || "";
    assert.ok(camStats0.includes("Z -") && camStats0.includes("~"), `Expected live CAM summary, got: ${camStats0}`);
    const panelFit = await page.evaluate(() => {
      const p = document.getElementById("control-panel");
      const n = document.getElementById("cam-notice");
      const pr = p.getBoundingClientRect();
      const nr = n.getBoundingClientRect();
      return { scrollH: p.scrollHeight, clientH: p.clientHeight, noticeBottom: nr.bottom, panelBottom: pr.bottom };
    });
    assert.ok(panelFit.noticeBottom <= panelFit.panelBottom + 1, `Desktop CAM panel clipped at bottom: ${JSON.stringify(panelFit)}`);
    const noticeTxt = (await page.locator("#cam-notice").textContent()) || "";
    assert.ok(noticeTxt.toLowerCase().includes("air-cut"), `Missing air-cut safety notice: ${noticeTxt}`);
    // Verify live wood tear-out warning triggers on Banknote 150 mm (0.67 mm pitch) and clears when scaled + shallowed
    assert.equal(await page.locator("#cam-tearout").isVisible(), true, "Expected tear-out warning on fine 150 mm Banknote plaque");
    await page.fill("#cam-width", "420");
    await page.locator("#cam-width").dispatchEvent("change");
    await page.fill("#cam-depth", "0.8");
    await page.locator("#cam-depth").dispatchEvent("change");
    await page.waitForTimeout(80);
    assert.equal(await page.locator("#cam-tearout").isVisible(), false, "Tear-out warning should clear on wide 420 mm shallow plate");
    await page.fill("#cam-depth", "2.0");
    await page.locator("#cam-depth").dispatchEvent("change");
    await page.fill("#cam-width", "150");
    await page.locator("#cam-width").dispatchEvent("change");
    await page.waitForTimeout(80);
    // Verify empty CAM input clearing does NOT clamp to min=5.0 mid-edit and restores cleanly on blur!
    await page.fill("#cam-width", "");
    await page.waitForTimeout(80);
    const heightWhileEmpty = (await page.locator("#cam-height").textContent()) || "";
    assert.ok(heightWhileEmpty.includes("180"), `Clearing #cam-width must NOT clamp state to 5mm (height=${heightWhileEmpty})`);
    await page.locator("#cam-width").blur();
    await page.waitForTimeout(60);
    assert.equal(await page.locator("#cam-width").inputValue(), "150", "Blurring empty #cam-width must restore 150");

    // Verify ARIA hygiene: <output for>, aria-pressed, HTML5 checkValidity on defaults
    const a11yOk = await page.evaluate(() => ({
      outFor: document.getElementById("val-pitch")?.getAttribute("for"),
      pressedPreset: document.querySelector('[data-preset="banknote"]')?.getAttribute("aria-pressed"),
      pressedUnits: document.querySelector('[data-units="mm"]')?.getAttribute("aria-pressed"),
      validDepth: document.getElementById("cam-depth")?.checkValidity(),
      validFeed: document.getElementById("cam-feed")?.checkValidity(),
    }));
    assert.equal(a11yOk.outFor, "sl-pitch");
    assert.equal(a11yOk.pressedPreset, "true");
    assert.equal(a11yOk.pressedUnits, "true");
    assert.equal(a11yOk.validDepth, true, "Default cam-depth must pass HTML5 checkValidity()");
    assert.equal(a11yOk.validFeed, true, "Default cam-feed must pass HTML5 checkValidity()");

    await page.fill("#cam-depth", "0.35");
    await page.locator("#cam-depth").dispatchEvent("change");
    await page.waitForTimeout(120);
    const hBrassClamped = await sampleCanvasHash(page);
    assert.notEqual(hBrassClamped.hash, hBrass60.hash, "Lowering CAM Max Depth to 0.35 mm must flatten 3D relief");
    const camStatsClamped = (await page.locator("#cam-stats").textContent()) || "";
    assert.ok(camStatsClamped.includes("0.35 mm"), `Expected 0.35 mm clamp in CAM summary, got: ${camStatsClamped}`);
    await page.fill("#cam-depth", "2.0");
    await page.locator("#cam-depth").dispatchEvent("change");
    await page.fill("#cam-stepdown", "0.4");
    await page.locator("#cam-stepdown").dispatchEvent("change");
    await page.waitForTimeout(80);
    const camStatsMulti = (await page.locator("#cam-stats").textContent()) || "";
    assert.ok(camStatsMulti.includes("passes"), `Expected multi-pass readout, got: ${camStatsMulti}`);
    const camStatsNotClipped = await page.evaluate(() => {
      const s = document.getElementById("cam-stats");
      const p = document.getElementById("control-panel");
      const n = document.getElementById("cam-notice");
      const cs = getComputedStyle(s);
      return {
        scrollW: s.scrollWidth,
        clientW: s.clientWidth,
        textOverflow: cs.textOverflow,
        noticeBottom: n.getBoundingClientRect().bottom,
        panelBottom: p.getBoundingClientRect().bottom,
      };
    });
    assert.ok(camStatsNotClipped.scrollW <= camStatsNotClipped.clientW + 1, `Desktop CAM summary clipped horizontally: ${JSON.stringify(camStatsNotClipped)}`);
    assert.notEqual(camStatsNotClipped.textOverflow, "ellipsis", "Desktop CAM summary must never ellipsis-truncate");
    assert.ok(camStatsNotClipped.noticeBottom <= camStatsNotClipped.panelBottom + 1, `Desktop CAM panel clipped after multi-pass: ${JSON.stringify(camStatsNotClipped)}`);
    await page.screenshot({ path: join(OUT_DIR, "desktop_vcarve_brass_cam.png") });
    await page.fill("#cam-stepdown", "0");
    await page.locator("#cam-stepdown").dispatchEvent("change");

    // Exercise Invert Tone (spotless dark slate laser / negative stamp) + Slate 3D relief
    await page.click('[data-plate="vermeer"]');
    await waitIdle(page);
    await page.click('[data-view="engraving"]');
    await page.waitForTimeout(80);
    const hNormVermeer = await sampleCanvasHash(page);
    await page.click("#btn-invert");
    await waitIdle(page);
    const hInvVermeer = await sampleCanvasHash(page);
    assert.ok(hInvVermeer.meanR < 90 && hInvVermeer.hash !== hNormVermeer.hash, `Expected spotless dark slate inverted engraving, got meanR=${hInvVermeer.meanR.toFixed(1)}`);
    // Verify top-left black slate background stays spotless (zero stray white laser scratches)
    const cornerRgb = await page.evaluate(() => {
      const c = document.getElementById("main-canvas");
      const d = c.getContext("2d").getImageData(8, 8, 24, 24).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i];
      return sum / (d.length / 4);
    });
    assert.ok(cornerRgb < 32, `Dark slate background corner has stray scratches (meanR=${cornerRgb.toFixed(1)})`);
    await page.screenshot({ path: join(OUT_DIR, "desktop_invert_slate_vermeer.png") });
    await page.click("#btn-invert");
    await waitIdle(page);

    // Exercise Flow-Guide Brush + Detail/Hatch Brush on canvas -> verify re-engrave + unified Undo
    await page.click('[data-view="paths"]');
    await page.waitForTimeout(100);
    const hBeforeGuide = await sampleCanvasHash(page);
    await page.click("#btn-flow-brush");
    assert.equal(await page.locator("#btn-flow-brush").getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#flow-guide-bar").isVisible(), true);
    const cBox = await page.locator("#main-canvas").boundingBox();
    assert.ok(cBox && cBox.width > 200);
    await page.mouse.move(cBox.x + cBox.width * 0.25, cBox.y + cBox.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(cBox.x + cBox.width * 0.72, cBox.y + cBox.height * 0.35, { steps: 8 });
    await page.mouse.up();
    await waitIdle(page);
    const guideTxt = (await page.locator("#guide-count").textContent()) || "";
    assert.ok(guideTxt.includes("1 flow"), `Expected 1 flow guide, got: ${guideTxt}`);
    const hAfterGuide = await sampleCanvasHash(page);
    assert.notEqual(hAfterGuide.hash, hBeforeGuide.hash, "Flow guide brush stroke must alter engraving output");

    // Now paint a Detail/Cross-Hatch focus stroke over Vermeer's eye & pearl
    await page.click("#btn-detail-brush");
    await page.mouse.move(cBox.x + cBox.width * 0.36, cBox.y + cBox.height * 0.42);
    await page.mouse.down();
    await page.mouse.move(cBox.x + cBox.width * 0.48, cBox.y + cBox.height * 0.50, { steps: 6 });
    await page.mouse.up();
    await waitIdle(page);
    const detailTxt = (await page.locator("#guide-count").textContent()) || "";
    assert.ok(detailTxt.includes("1 flow") && detailTxt.includes("1 detail"), `Expected 1 flow · 1 detail, got: ${detailTxt}`);
    await page.screenshot({ path: join(OUT_DIR, "desktop_flow_guide_vermeer.png") });
    await page.click("#guide-undo");
    await waitIdle(page);
    const afterUndoTxt = (await page.locator("#guide-count").textContent()) || "";
    assert.ok(afterUndoTxt.includes("1 flow") && !afterUndoTxt.includes("detail"), `Expected undo to pop detail brush first, got: ${afterUndoTxt}`);
    await page.click("#guide-clear");
    await waitIdle(page);
    await page.click("#btn-detail-brush");

    // Walnut 3D V-Carve + Live Visual Red Wood Tear-Out Ridge-Collapse Heatmap!
    await page.click('[data-view="vcarve"]');
    await page.click('[data-mat="walnut"]');
    await page.waitForTimeout(120);
    const hWalnut = await sampleCanvasHash(page);
    assert.ok(hWalnut.meanR > hWalnut.meanB + 15, "Walnut relief should have warm wood tone");
    await page.screenshot({ path: join(OUT_DIR, "desktop_vcarve_walnut_vermeer.png") });

    await page.click("#btn-tearout-map");
    await page.waitForTimeout(160);
    const hTearout = await sampleCanvasHash(page);
    const tearBtnTxt = (await page.locator("#btn-tearout-map").textContent()) || "";
    assert.ok(tearBtnTxt.includes("%"), `Expected Tear-Out fragile ridge %, got: ${tearBtnTxt}`);
    assert.ok(hTearout.hash !== hWalnut.hash && hTearout.meanR > hWalnut.meanR + 10, `Expected red tear-out heatmap overlay, got R ${hWalnut.meanR.toFixed(1)} -> ${hTearout.meanR.toFixed(1)}`);
    await page.screenshot({ path: join(OUT_DIR, "desktop_walnut_tearout_heatmap.png") });
    // Regression: toggling Tear-Out OFF then back ON must preserve the "%" label!
    await page.click("#btn-tearout-map");
    await page.waitForTimeout(60);
    assert.equal((await page.locator("#btn-tearout-map").textContent())?.trim(), "Tear-Out");
    await page.click("#btn-tearout-map");
    await page.waitForTimeout(80);
    assert.ok(((await page.locator("#btn-tearout-map").textContent()) || "").includes("%"), "Tear-Out OFF->ON lost % label");
    await page.click("#btn-tearout-map");
    await page.waitForTimeout(80);

    await page.click('[data-view="split"]');
    await page.waitForTimeout(120);
    const divBox = await page.locator("#split-divider").boundingBox();
    assert.ok(divBox && divBox.height > 200, "Split divider must be visible");
    // Drag split divider from 50% to ~44% and verify keyboard arrow nudges
    await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + divBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(divBox.x - 36, divBox.y + divBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    const splitBefore = Number(await page.locator("#split-divider").getAttribute("aria-valuenow"));
    await page.locator("#split-divider").focus();
    await page.keyboard.press("ArrowRight");
    const splitAfter = Number(await page.locator("#split-divider").getAttribute("aria-valuenow"));
    assert.ok(splitAfter > splitBefore, `Split keyboard ArrowRight failed (${splitBefore} -> ${splitAfter})`);
    await page.screenshot({ path: join(OUT_DIR, "desktop_split_vermeer.png") });

    // Switch to Statue of Liberty -> Woodcut preset -> Flow + Paths -> sliders
    await page.click('[data-plate="liberty"]');
    await waitIdle(page);
    await page.click('[data-view="engraving"]');
    await page.click('[data-preset="woodcut"]');
    await waitIdle(page);
    const crossText = await page.locator("#val-cross").textContent();
    assert.equal(crossText?.trim(), "Off", "Woodcut preset should turn off cross-hatch");
    const hWoodcut = await sampleCanvasHash(page);

    await page.click('[data-preset="copperplate"]');
    await waitIdle(page);
    const hCopper = await sampleCanvasHash(page);
    assert.notEqual(hCopper.hash, hWoodcut.hash, "Copperplate vs Woodcut preset must differ");

    await setSlider(page, "#sl-width", 1.25);
    await page.waitForTimeout(80);
    const hSwell = await sampleCanvasHash(page);
    assert.notEqual(hSwell.hash, hCopper.hash, "Burin Swell slider must restyle immediately");

    await setSlider(page, "#sl-pitch", 4.6);
    await page.waitForTimeout(120);
    await waitIdle(page);
    await page.click('[data-view="paths"]');
    await page.waitForTimeout(120);
    await page.screenshot({ path: join(OUT_DIR, "desktop_paths_liberty.png") });

    // Test zoom + pan + reset
    await page.click("#zoom-in");
    const zRead = await page.locator("#zoom-fit").textContent();
    assert.equal(zRead?.trim(), "125%", `Expected 125% zoom, got ${zRead}`);
    await page.click("#zoom-fit");
    assert.equal((await page.locator("#zoom-fit").textContent())?.trim(), "Fit");

    // Test corrupt file upload fails gracefully without losing current plate
    const corruptPath = join(OUT_DIR, "corrupt.png");
    writeFileSync(corruptPath, "not-a-valid-png");
    await page.setInputFiles("#file-input", corruptPath);
    await page.waitForTimeout(200);
    assert.ok((await page.locator("#attrib-pill").textContent())?.includes("Statue of Liberty"), "Corrupt upload must preserve prior plate");

    // Test real user file upload
    await page.setInputFiles("#file-input", join(WEB_DIR, "demos", "statue_of_liberty.png"));
    await waitIdle(page);
    const upAttrib = await page.locator("#attrib-pill").textContent();
    assert.ok(upAttrib?.includes("Local WASM"), `Upload attribution expected Local WASM, got: ${upAttrib}`);

    // Switch back to Lincoln (Banknote) & verify all 4 real downloads
    await page.click('[data-plate="lincoln"]');
    await waitIdle(page);
    await page.click('[data-preset="banknote"]');
    await waitIdle(page);
    await page.click('[data-view="engraving"]');
    await page.waitForTimeout(80);

    const saveDownload = async (btnSel) => {
      const [dl] = await Promise.all([page.waitForEvent("download"), page.click(btnSel)]);
      const p = join(OUT_DIR, dl.suggestedFilename());
      await dl.saveAs(p);
      return { name: dl.suggestedFilename(), path: p, buf: readFileSync(p) };
    };

    const dlSvg = await saveDownload("#exp-ribbon-svg");
    const svgTxt = dlSvg.buf.toString("utf-8");
    assert.ok(svgTxt.startsWith("<svg ") && svgTxt.includes("powerstroke") && svgTxt.includes("inkscape:original-d"), "Invalid Ribbon PowerStroke SVG");
    assert.ok(!svgTxt.toLowerCase().includes("nan"), "Ribbon SVG contains NaN");
    assert.ok(dlSvg.buf.length < 2_000_000, `Expected compact Banknote SVG < 2.0 MB, got ${(dlSvg.buf.length / 1024).toFixed(1)} KB`);
    report.exports.ribbon_svg_kb = Number((dlSvg.buf.length / 1024).toFixed(1));

    const dlPlotter = await saveDownload("#exp-plotter-svg");
    const plotTxt = dlPlotter.buf.toString("utf-8");
    assert.ok(plotTxt.includes('id="primary"') && plotTxt.includes('id="crosshatch"') && /M[0-9.-]+ [0-9.-]+c/.test(plotTxt), "Invalid Plotter SVG");
    assert.ok(!plotTxt.toLowerCase().includes("nan"), "Plotter SVG contains NaN");
    report.exports.plotter_svg_kb = Number((dlPlotter.buf.length / 1024).toFixed(1));

    const dlGcode = await saveDownload("#exp-gcode");
    const gcTxt = dlGcode.buf.toString("utf-8");
    assert.ok(gcTxt.includes("G54") && gcTxt.includes("G21") && gcTxt.includes("M3 S12000") && gcTxt.trim().endsWith("M2"), "Invalid GRBL G-Code");
    assert.ok(!gcTxt.toLowerCase().includes("nan") && !gcTxt.toLowerCase().includes("inf"), "G-Code contains NaN/Inf");
    assert.ok(dlGcode.buf.length < 850_000, `Expected compact G-Code < 850 KB, got ${(dlGcode.buf.length / 1024).toFixed(1)} KB`);
    let g1Count = 0;
    for (const ln of gcTxt.split("\n")) {
      if (ln.startsWith("G1 ") && ln.includes("Z")) {
        g1Count++;
        const zTok = ln.split(" ").find((t) => t.startsWith("Z"));
        const z = Number(zTok.slice(1));
        assert.ok(z <= 0.001 && z >= -2.001, `Out of bounds Z plunge: ${z}`);
      }
    }
    assert.ok(g1Count > 1000, `Expected >1000 G1 plunge moves, got ${g1Count}`);
    report.exports.gcode_kb = Number((dlGcode.buf.length / 1024).toFixed(1));
    report.exports.gcode_moves = g1Count;

    // Also verify Imperial G20 + Multi-Pass Stepdown + Spindle-Off G-Code download via Studio CAM UI!
    await page.click('[data-units="in"]');
    await page.fill("#cam-stepdown", "0.02");
    await page.locator("#cam-stepdown").dispatchEvent("change");
    await page.fill("#cam-rpm", "0");
    await page.locator("#cam-rpm").dispatchEvent("change");
    await page.waitForTimeout(80);
    const dlGcodeIn = await saveDownload("#exp-gcode");
    const gcInTxt = dlGcodeIn.buf.toString("utf-8");
    assert.ok(gcInTxt.includes("G20") && !gcInTxt.includes("G21"), "Imperial G-Code must emit G20 without G21");
    assert.ok(gcInTxt.includes("Stepdown:") && !gcInTxt.includes("M3") && !gcInTxt.includes("M5"), "Imperial multi-pass/spindle-off check failed");
    report.exports.gcode_in_kb = Number((dlGcodeIn.buf.length / 1024).toFixed(1));
    // Reset units & CAM cleanly
    await page.click('[data-units="mm"]');
    await page.fill("#cam-stepdown", "0");
    await page.locator("#cam-stepdown").dispatchEvent("change");
    await page.fill("#cam-rpm", "12000");
    await page.locator("#cam-rpm").dispatchEvent("change");

    // Verify Multi-Controller CNC exports: LinuxCNC (.ngc), Mach3 (.tap), ShopBot (.sbp)
    await page.selectOption("#cam-controller", "linuxcnc");
    const dlLinux = await saveDownload("#exp-gcode");
    const linuxTxt = dlLinux.buf.toString("utf-8");
    assert.ok(dlLinux.name.endsWith(".ngc") && linuxTxt.includes("G64 P0.025") && linuxTxt.includes("G80"), "LinuxCNC export check failed");
    await page.selectOption("#cam-controller", "mach3");
    const dlMach3 = await saveDownload("#exp-gcode");
    const machTxt = dlMach3.buf.toString("utf-8");
    assert.ok(dlMach3.name.endsWith(".tap") && machTxt.includes("G80") && machTxt.includes("G64") && machTxt.trim().endsWith("M30"), "Mach3 export check failed");
    await page.selectOption("#cam-controller", "shopbot");
    const dlShopbot = await saveDownload("#exp-gcode");
    const sbTxt = dlShopbot.buf.toString("utf-8");
    assert.ok(dlShopbot.name.endsWith(".sbp") && sbTxt.includes("SA\n") && sbTxt.includes("IF %(25)=0 THEN GOTO UNIT_ERR") && sbTxt.includes("UNIT_ERR:") && sbTxt.includes("PAUSE 4") && sbTxt.includes("M3,") && sbTxt.trim().endsWith("END"), "ShopBot .sbp export check failed");
    report.exports.shopbot_sbp_kb = Number((dlShopbot.buf.length / 1024).toFixed(1));
    await page.selectOption("#cam-controller", "grbl");

    const dlPng = await saveDownload("#exp-png");
    assert.equal(dlPng.buf[0], 0x89);
    assert.equal(dlPng.buf[1], 0x50);
    assert.equal(dlPng.buf[2], 0x4e);
    assert.equal(dlPng.buf[3], 0x47);
    assert.ok(dlPng.buf.length > 50_000, `Expected crisp high-res PNG, got ${dlPng.buf.length} bytes`);
    report.exports.png_kb = Number((dlPng.buf.length / 1024).toFixed(1));

    // Also verify 3D V-Carve view PNG export
    await page.click('[data-view="vcarve"]');
    await page.waitForTimeout(120);
    const dlVcarvePng = await saveDownload("#exp-png");
    assert.equal(dlVcarvePng.buf[0], 0x89);
    assert.ok(dlVcarvePng.name.includes("vcarve"), `Expected vcarve PNG filename, got ${dlVcarvePng.name}`);
    report.exports.vcarve_png_kb = Number((dlVcarvePng.buf.length / 1024).toFixed(1));

    await dCtx.close();

    // ===================== MOBILE 390x844 =====================
    const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const mPage = await mCtx.newPage();
    mPage.on("console", (msg) => {
      if (msg.type() === "error") report.errors.push(`mobile console.error: ${msg.text()}`);
    });
    mPage.on("pageerror", (err) => report.errors.push(`mobile pageerror: ${err.message}`));
    mPage.on("response", (res) => {
      if (res.status() >= 400) report.errors.push(`mobile HTTP ${res.status()}: ${res.url()}`);
    });

    await mPage.goto(url, { waitUntil: "networkidle" });
    await waitIdle(mPage);
    const mOverflow = await mPage.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const clipped = [];
      for (const el of document.querySelectorAll(".topbar button, .topbar label, .hud-pill, .zoom-bar")) {
        const st = getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden") continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < -0.5 || r.right > vw + 0.5) {
          clipped.push(`${el.id || el.textContent?.trim()}: [${r.left.toFixed(1)}, ${r.right.toFixed(1)}] > ${vw}`);
        }
      }
      return {
        scrollW: document.documentElement.scrollWidth,
        clientW: vw,
        clipped,
        metrics: document.getElementById("metrics-pill")?.textContent || "",
      };
    });
    assert.ok(mOverflow.scrollW <= mOverflow.clientW, `Mobile X overflow: ${mOverflow.scrollW} > ${mOverflow.clientW}`);
    assert.equal(mOverflow.clipped.length, 0, `Mobile clipped controls: ${mOverflow.clipped.join("; ")}`);
    assert.ok(mOverflow.metrics.includes("WASM"), `Mobile WASM not active: ${mOverflow.metrics}`);
    assert.ok(await mPage.locator("#control-panel").evaluate((e) => e.inert === true), "Closed mobile drawer must be inert");
    report.mobile.metrics = mOverflow.metrics;
    await mPage.screenshot({ path: join(OUT_DIR, "mobile_banknote_lincoln.png") });

    // Open mobile drawer, verify CAM inputs (16px font & >=40px height), test preset & close
    await mPage.click("#drawer-toggle");
    await mPage.waitForTimeout(220);
    assert.ok(await mPage.locator("#control-panel").evaluate((e) => e.classList.contains("open") && !e.inert && e.getAttribute("role") === "dialog" && e.getAttribute("aria-modal") === "true"), "Drawer failed to open/un-inert as modal dialog");
    const camMobileOk = await mPage.evaluate(() => {
      const inp = document.getElementById("cam-width");
      const closeBtn = document.getElementById("drawer-close");
      const st = getComputedStyle(inp);
      const r = inp.getBoundingClientRect();
      const cr = closeBtn.getBoundingClientRect();
      return {
        fontSize: parseFloat(st.fontSize),
        height: r.height,
        closeH: cr.height,
        closeW: cr.width,
        stageInert: document.getElementById("stage")?.inert === true,
        stats: document.getElementById("cam-stats")?.textContent || "",
      };
    });
    assert.ok(camMobileOk.fontSize >= 16, `Mobile CAM input fontSize must be >=16px, got ${camMobileOk.fontSize}`);
    assert.ok(camMobileOk.height >= 40, `Mobile CAM input height must be >=40px, got ${camMobileOk.height}`);
    assert.ok(camMobileOk.closeH >= 40 && camMobileOk.closeW >= 40, `Mobile close icon target too small: ${camMobileOk.closeW}x${camMobileOk.closeH}`);
    assert.ok(camMobileOk.stageInert, "Background stage must be inert while mobile drawer is open");
    assert.ok(camMobileOk.stats.includes("Z -"), `Mobile CAM stats missing: ${camMobileOk.stats}`);
    await mPage.locator("#cam-stats").scrollIntoViewIfNeeded();
    await mPage.waitForTimeout(100);
    await mPage.screenshot({ path: join(OUT_DIR, "mobile_drawer.png") });

    await mPage.click('[data-preset="vcarve"]');
    await waitIdle(mPage);
    await mPage.click("#drawer-close");
    await mPage.waitForTimeout(220);
    assert.ok(await mPage.locator("#control-panel").evaluate((e) => !e.classList.contains("open")), "Drawer failed to close");

    await mPage.click('[data-view="vcarve"]');
    await mPage.waitForTimeout(160);
    const mOver2 = await mPage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    assert.ok(mOver2, "Mobile overflow after switching to 3D V-Carve");
    await mPage.screenshot({ path: join(OUT_DIR, "mobile_vcarve_lincoln.png") });

    await mCtx.close();
  } finally {
    await browser.close();
    srv.close();
  }

  writeFileSync(join(OUT_DIR, "qa_report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  assert.equal(report.errors.length, 0, `Encountered browser errors: ${report.errors.join("; ")}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
