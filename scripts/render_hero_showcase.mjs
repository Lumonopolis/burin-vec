/* Deterministic CPU-only Real-Use Hero Showcase renderer for burin-vec.
 * Renders docs/assets/burin-vec-hero-showcase.png (2160x1040) directly from genuine
 * 21 KB WASM outputs across the 3 concrete physical jobs:
 *   1. Treasury Banknote Intaglio (Cotton Rag Lincoln + true 4x vector macro loupe on eye/cheek stipple & 62 deg lozenges)
 *   2. 3D CNC V-Carve Relief & Safety (Raking-light Brushed Brass Lincoln + Oiled Walnut Vermeer Tear-Out Heatmap inset)
 *   3. Laser Dark Slate (Invert Tone Vermeer on cleaved slate) + TSP Plotter Paths inset
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const WEB_DIR = join(ROOT, "web");
const OUT_DIR = join(ROOT, "docs", "assets");
mkdirSync(OUT_DIR, { recursive: true });
const OUT_PATH = join(OUT_DIR, "burin-vec-hero-showcase.png");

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
};

const HARNESS_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:#0c0f15;overflow:hidden;}
canvas{display:block;}
</style></head>
<body><canvas id="out" width="2160" height="1040"></canvas>
<script type="module">
import { engraveImage, loadBurinWasm } from "./vendor/core/index.js";

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

async function loadPlate(src) {
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = src; });
  const W = img.naturalWidth, H = img.naturalHeight;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, W, H).data;
  const gray = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const o = i * 4;
    gray[i] = Math.round(0.2126 * d[o] + 0.7152 * d[o + 1] + 0.0722 * d[o + 2]);
  }
  return { img, canvas: c, gray, W, H };
}

function renderStrokesToCanvas(res, scale, paperColor, inkColor, crop = null) {
  const W = res.width, H = res.height;
  const c = document.createElement("canvas");
  const outW = crop ? Math.round(crop.w * scale) : Math.round(W * scale);
  const outH = crop ? Math.round(crop.h * scale) : Math.round(H * scale);
  c.width = outW; c.height = outH;
  const ctx = c.getContext("2d", { alpha: false });
  ctx.fillStyle = paperColor;
  ctx.fillRect(0, 0, outW, outH);
  ctx.save();
  ctx.scale(scale, scale);
  if (crop) ctx.translate(-crop.x, -crop.y);
  ctx.fillStyle = inkColor;

  const sampleStep = scale >= 3.0 ? 0.9 : 1.6;
  for (let si = 0; si < res.strokes.length; si++) {
    const st = res.strokes[si];
    const pts = [], rads = [];
    for (let ci = 0; ci < st.cubics.length; ci++) {
      const cub = st.cubics[ci];
      const approx =
        Math.hypot(cub.p1[0] - cub.p0[0], cub.p1[1] - cub.p0[1]) +
        Math.hypot(cub.p2[0] - cub.p1[0], cub.p2[1] - cub.p1[1]) +
        Math.hypot(cub.p3[0] - cub.p2[0], cub.p3[1] - cub.p2[1]);
      const n = Math.max(4, Math.ceil(approx / sampleStep));
      for (let k = ci === 0 ? 0 : 1; k <= n; k++) {
        const t = k / n, mt = 1 - t;
        pts.push(
          mt*mt*mt*cub.p0[0] + 3*mt*mt*t*cub.p1[0] + 3*mt*t*t*cub.p2[0] + t*t*t*cub.p3[0],
          mt*mt*mt*cub.p0[1] + 3*mt*mt*t*cub.p1[1] + 3*mt*t*t*cub.p2[1] + t*t*t*cub.p3[1]
        );
        rads.push(Math.max(0.05, mt * cub.r0 + t * cub.r3));
      }
    }
    const m = rads.length;
    if (m < 2) continue;
    const lx = new Float32Array(m), ly = new Float32Array(m), rx = new Float32Array(m), ry = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const ia = i > 0 ? i - 1 : 0, ib = i + 1 < m ? i + 1 : m - 1;
      const dx = pts[2*ib] - pts[2*ia], dy = pts[2*ib+1] - pts[2*ia+1];
      const ln = Math.hypot(dx, dy);
      const nx = ln < 1e-6 ? 0 : -dy / ln, ny = ln < 1e-6 ? 1 : dx / ln;
      const r = rads[i], px = pts[2*i], py = pts[2*i+1];
      lx[i] = px + nx * r; ly[i] = py + ny * r;
      rx[i] = px - nx * r; ry[i] = py - ny * r;
    }
    ctx.beginPath();
    ctx.moveTo(lx[0], ly[0]);
    for (let i = 1; i < m; i++) ctx.lineTo(lx[i], ly[i]);
    for (let i = m - 1; i >= 0; i--) ctx.lineTo(rx[i], ry[i]);
    ctx.closePath();
    ctx.fill("nonzero");
  }
  ctx.restore();
  return c;
}

function renderRelief(res, mat, wMm, maxDMm, angDeg, lightX, lightY, showTearout) {
  const W = res.width, H = res.height, N = W * H;
  const zBuf = new Float32Array(N);
  const invTanHalf = 1.0 / Math.tan(((angDeg * 0.5) * Math.PI) / 180.0);
  const maxDepthPx = (maxDMm / wMm) * W;

  for (let si = 0; si < res.strokes.length; si++) {
    const st = res.strokes[si];
    const segPts = [], segRads = [];
    for (let ci = 0; ci < st.cubics.length; ci++) {
      const c = st.cubics[ci];
      const approx =
        Math.hypot(c.p1[0] - c.p0[0], c.p1[1] - c.p0[1]) +
        Math.hypot(c.p2[0] - c.p1[0], c.p2[1] - c.p1[1]) +
        Math.hypot(c.p3[0] - c.p2[0], c.p3[1] - c.p2[1]);
      const n = Math.max(2, Math.min(16, Math.ceil(approx / 4.0)));
      for (let k = ci === 0 ? 0 : 1; k <= n; k++) {
        const t = k / n, mt = 1 - t;
        segPts.push(
          mt*mt*mt*c.p0[0] + 3*mt*mt*t*c.p1[0] + 3*mt*t*t*c.p2[0] + t*t*t*c.p3[0],
          mt*mt*mt*c.p0[1] + 3*mt*mt*t*c.p1[1] + 3*mt*t*t*c.p2[1] + t*t*t*c.p3[1]
        );
        segRads.push(Math.max(0, mt * c.r0 + t * c.r3));
      }
    }
    for (let i = 0; i < segRads.length - 1; i++) {
      const ax = segPts[2*i], ay = segPts[2*i+1], bx = segPts[2*(i+1)], by = segPts[2*(i+1)+1];
      const ra = segRads[i], rb = segRads[i+1], rMax = ra > rb ? ra : rb;
      if (rMax < 0.05) continue;
      const pad = Math.ceil(rMax + 0.5);
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx)) - pad);
      const x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx)) + pad);
      const y0 = Math.max(0, Math.floor(Math.min(ay, by)) - pad);
      const y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by)) + pad);
      const abx = bx - ax, aby = by - ay, abLen2 = abx*abx + aby*aby;
      const invAb = abLen2 > 1e-8 ? 1.0 / abLen2 : 0.0;
      for (let py = y0; py <= y1; py++) {
        const row = py * W, dy0 = py - ay;
        for (let px = x0; px <= x1; px++) {
          const dx0 = px - ax;
          const t = clamp((dx0*abx + dy0*aby) * invAb, 0, 1);
          const rEff = ra + (rb - ra) * t;
          const ex = dx0 - abx * t, ey = dy0 - aby * t;
          const d2 = ex*ex + ey*ey;
          if (d2 >= rEff * rEff) continue;
          let zCut = -(rEff - Math.sqrt(d2)) * invTanHalf;
          if (zCut < -maxDepthPx) zCut = -maxDepthPx;
          if (zCut < zBuf[row + px]) zBuf[row + px] = zCut;
        }
      }
    }
  }

  let riskBuf = null;
  if (showTearout) {
    const pxToMm = wMm / W;
    const cutThreshPx = Math.max(0.05, 0.02 / pxToMm);
    const rHigh = (0.35 / pxToMm + 1.0) * 0.5;
    const rCaut = (0.65 / pxToMm + 1.0) * 0.5;
    const INF = 1e6;
    const runChamfer = (buf) => {
      for (let y = 0; y < H; y++) {
        const row = y * W, rUp = (y - 1) * W;
        for (let x = 0; x < W; x++) {
          let v = buf[row + x]; if (v === 0) continue;
          if (x > 0) v = Math.min(v, buf[row + x - 1] + 1);
          if (y > 0) {
            v = Math.min(v, buf[rUp + x] + 1);
            if (x > 0) v = Math.min(v, buf[rUp + x - 1] + 1.4142);
            if (x + 1 < W) v = Math.min(v, buf[rUp + x + 1] + 1.4142);
          }
          buf[row + x] = v;
        }
      }
      for (let y = H - 1; y >= 0; y--) {
        const row = y * W, rDn = (y + 1) * W;
        for (let x = W - 1; x >= 0; x--) {
          let v = buf[row + x]; if (v === 0) continue;
          if (x + 1 < W) v = Math.min(v, buf[row + x + 1] + 1);
          if (y + 1 < H) {
            v = Math.min(v, buf[rDn + x] + 1);
            if (x + 1 < W) v = Math.min(v, buf[rDn + x + 1] + 1.4142);
            if (x > 0) v = Math.min(v, buf[rDn + x - 1] + 1.4142);
          }
          buf[row + x] = v;
        }
      }
    };
    const distUncut = new Float32Array(N);
    for (let i = 0; i < N; i++) distUncut[i] = zBuf[i] < -cutThreshPx ? 0 : INF;
    runChamfer(distUncut);
    const dHigh = new Float32Array(N), dCaut = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      dHigh[i] = distUncut[i] >= rHigh ? 0 : INF;
      dCaut[i] = distUncut[i] >= rCaut ? 0 : INF;
    }
    runChamfer(dHigh); runChamfer(dCaut);
    riskBuf = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (zBuf[i] < -cutThreshPx) continue;
      if (dHigh[i] > rHigh + 0.05) riskBuf[i] = 2;
      else if (dCaut[i] > rCaut + 0.05) riskBuf[i] = 1;
    }
  }

  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { alpha: false });
  const img = ctx.createImageData(W, H);
  const data = img.data;
  const r2L = lightX*lightX + lightY*lightY;
  const lz = Math.sqrt(Math.max(0.14, 1.0 - Math.min(0.86, r2L)));
  const lLen = Math.hypot(lightX, lightY, lz);
  const Lx = lightX / lLen, Ly = lightY / lLen, Lz = lz / lLen;
  const hLen = Math.hypot(Lx, Ly, Lz + 1.0);
  const Hx = Lx / hLen, Hy = Ly / hLen, Hz = (Lz + 1.0) / hLen;

  for (let y = 0; y < H; y++) {
    const ym = y > 0 ? y - 1 : 0, yp = y + 1 < H ? y + 1 : H - 1, row = y * W;
    for (let x = 0; x < W; x++) {
      const xm = x > 0 ? x - 1 : 0, xp = x + 1 < W ? x + 1 : W - 1, idx = row + x;
      const gx = (zBuf[row + xp] - zBuf[row + xm]) * 0.70;
      const gy = (zBuf[yp * W + x] - zBuf[ym * W + x]) * 0.70;
      const invN = 1.0 / Math.sqrt(gx*gx + gy*gy + 1.0);
      const nx = -gx * invN, ny = -gy * invN, nz = invN;
      const diff = Math.max(0, nx*Lx + ny*Ly + nz*Lz);
      const ndoth = Math.max(0, nx*Hx + ny*Hy + nz*Hz);
      const depth = -zBuf[idx];
      const cutFactor = Math.min(1.0, depth * 0.56);
      const ao = Math.exp(-depth * 0.34);
      let r, g, b;
      if (mat === "brass") {
        const brush = 0.955 + 0.045 * Math.sin(y * 1.7 + Math.sin(x * 0.03) * 2.0);
        const baseR = 220*brush*(1 - cutFactor*0.75) + 46*cutFactor*0.75;
        const baseG = 179*brush*(1 - cutFactor*0.75) + 33*cutFactor*0.75;
        const baseB = 98*brush*(1 - cutFactor*0.75) + 19*cutFactor*0.75;
        const anisoH = Math.max(0, 1.0 - Math.abs(ny*Hx - nx*Hy)*0.55) * ndoth;
        const spec = Math.pow(anisoH, 22.0) * (0.62 + 0.35*(1 - cutFactor));
        const shade = (0.32 + 0.80 * diff) * ao;
        r = baseR*shade + 255*spec*0.72; g = baseG*shade + 236*spec*0.62; b = baseB*shade + 176*spec*0.44;
      } else if (mat === "walnut") {
        const grain = 0.89 + 0.11 * Math.sin(y * 0.085 + 2.6 * Math.sin(x * 0.011 + y * 0.004));
        const baseR = 158*grain*(1 - cutFactor*0.74) + 28*cutFactor*0.74;
        const baseG = 109*grain*(1 - cutFactor*0.74) + 16*cutFactor*0.74;
        const baseB = 70*grain*(1 - cutFactor*0.74) + 9*cutFactor*0.74;
        const spec = Math.pow(ndoth, 16.0) * 0.24;
        const shade = (0.34 + 0.86 * diff) * ao;
        r = baseR*shade + 245*spec; g = baseG*shade + 208*spec; b = baseB*shade + 160*spec;
      } else {
        const cleave = 0.92 + 0.08 * Math.sin(y * 0.14 + 1.9 * Math.sin(x * 0.018 + y * 0.008));
        const baseR = 24*cleave*(1 - cutFactor*0.92) + 224*cutFactor*0.92;
        const baseG = 28*cleave*(1 - cutFactor*0.92) + 230*cutFactor*0.92;
        const baseB = 36*cleave*(1 - cutFactor*0.92) + 238*cutFactor*0.92;
        const spec = Math.pow(ndoth, 20.0) * (0.16 + 0.30*cutFactor);
        const shade = (0.46 + 0.68 * diff) * (0.78 + 0.22 * ao);
        r = baseR*shade + 242*spec; g = baseG*shade + 247*spec; b = baseB*shade + 255*spec;
      }
      if (riskBuf) {
        if (riskBuf[idx] === 2) { r = r*0.22 + 245*0.78; g = g*0.22 + 34*0.78; b = b*0.22 + 56*0.78; }
        else if (riskBuf[idx] === 1) { r = r*0.42 + 248*0.58; g = g*0.42 + 124*0.58; b = b*0.42 + 28*0.58; }
      }
      const o = idx * 4;
      data[o] = clamp(Math.round(r), 0, 255);
      data[o+1] = clamp(Math.round(g), 0, 255);
      data[o+2] = clamp(Math.round(b), 0, 255);
      data[o+3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function renderPaths(res, origCanvas) {
  const W = res.width, H = res.height;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const pCtx = c.getContext("2d", { alpha: false });
  pCtx.fillStyle = "#0f131b";
  pCtx.fillRect(0, 0, W, H);
  pCtx.save(); pCtx.globalAlpha = 0.20; pCtx.drawImage(origCanvas, 0, 0); pCtx.restore();
  const drawLayer = (layer, color) => {
    pCtx.strokeStyle = color;
    pCtx.lineWidth = 1.25;
    pCtx.lineCap = "round";
    pCtx.beginPath();
    for (const st of res.strokes) {
      if (st.layer !== layer || st.cubics.length === 0) continue;
      pCtx.moveTo(st.cubics[0].p0[0], st.cubics[0].p0[1]);
      for (const cub of st.cubics) pCtx.bezierCurveTo(cub.p1[0], cub.p1[1], cub.p2[0], cub.p2[1], cub.p3[0], cub.p3[1]);
    }
    pCtx.stroke();
  };
  drawLayer("primary", "#f0b35a");
  drawLayer("crosshatch", "#58a6ff");
  return c;
}

async function main() {
  await loadBurinWasm();
  const lincoln = await loadPlate("./demos/lincoln_1863.png");
  const vermeer = await loadPlate("./demos/pearl_earring_vermeer.png");

  const lBank = engraveImage(lincoln.gray, lincoln.W, lincoln.H, {
    pitchPx: 3.6, flowStrength: 0.90, sigmaTensor: 3.2, edgeBoost: 0.16,
    crossHatch: true, crossThresh: 0.50, crossStrength: 0.72, crossAngleDeg: 62,
    autoDetail: 0.72, stippleStrength: 0.68, gamma: 1.0, backend: "wasm",
  });
  const lVcarve = engraveImage(lincoln.gray, lincoln.W, lincoln.H, {
    pitchPx: 4.8, flowStrength: 0.88, sigmaTensor: 3.2, edgeBoost: 0.15,
    crossHatch: true, crossThresh: 0.52, crossStrength: 0.68, crossAngleDeg: 62,
    autoDetail: 0.55, stippleStrength: 0.0, gamma: 1.02, backend: "wasm",
  });
  const vVcarve = engraveImage(vermeer.gray, vermeer.W, vermeer.H, {
    pitchPx: 3.8, flowStrength: 0.90, sigmaTensor: 3.2, edgeBoost: 0.16,
    crossHatch: true, crossThresh: 0.50, crossStrength: 0.72, crossAngleDeg: 62,
    autoDetail: 0.68, stippleStrength: 0.0, gamma: 1.0, backend: "wasm",
  });
  const vSlate = engraveImage(vermeer.gray, vermeer.W, vermeer.H, {
    pitchPx: 3.8, flowStrength: 0.90, sigmaTensor: 3.2, edgeBoost: 0.16,
    crossHatch: true, crossThresh: 0.50, crossStrength: 0.68, crossAngleDeg: 62,
    autoDetail: 0.68, stippleStrength: 0.0, gamma: 1.16, invertTone: true, backend: "wasm",
  });

  // Render high-res components
  const ragPlate = renderStrokesToCanvas(lBank, 1.5, "#f7f3e8", "#111319");
  // True 4x vector crop centered on Lincoln's left eye, nose bridge & lit cheek stipple
  const cropRect = { x: 268, y: 268, w: 196, h: 196 };
  const loupePlate = renderStrokesToCanvas(lBank, 3.6, "#faf6ec", "#0e1015", cropRect);

  const brassPlate = renderRelief(lVcarve, "brass", 150, 2.0, 60, -0.62, -0.58, false);
  const walnutTearout = renderRelief(vVcarve, "walnut", 150, 2.0, 60, -0.58, -0.60, true);
  const slatePlate = renderRelief(vSlate, "slate", 150, 1.8, 60, -0.52, -0.62, false);
  const pathsPlate = renderPaths(vSlate, vermeer.canvas);

  // Compose 2160 x 1040 museum-grade triptych
  const out = document.getElementById("out");
  const ctx = out.getContext("2d", { alpha: false });
  const bgGrad = ctx.createRadialGradient(1080, 380, 120, 1080, 520, 1300);
  bgGrad.addColorStop(0, "#171c26");
  bgGrad.addColorStop(1, "#0b0e14");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, 2160, 1040);

  const panels = [
    {
      x: 42, y: 82, w: 668, h: 802,
      title: "Treasury Banknote Intaglio",
      sub: "Adaptive detail · 62° diamond lozenges · broken-dash stipple · Inkscape PowerStroke SVG",
      img: ragPlate,
      border: "#d9a455",
    },
    {
      x: 746, y: 82, w: 668, h: 802,
      title: "3D CNC V-Carve Relief & Tear-Out Check",
      sub: "Brushed Brass PBR raking light · Walnut ridge-collapse heatmap · GRBL / LinuxCNC / Mach3 / ShopBot",
      img: brassPlate,
      border: "#d9a455",
    },
    {
      x: 1450, y: 82, w: 668, h: 802,
      title: "Laser Dark Slate & Plotter Toolpaths",
      sub: "Invert Tone on cleaved slate (spotless dark floor) · TSP single-pass cubics (-91% air travel)",
      img: slatePlate,
      border: "#7dd3fc",
    },
  ];

  // Top whisper-clean brand header
  ctx.fillStyle = "#eef1f6";
  ctx.font = "700 28px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  ctx.fillText("burin-vec", 44, 48);
  ctx.fillStyle = "#d9a455";
  ctx.font = "600 15px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  ctx.fillText("22 KB local WASM  ·  zero ML  ·  zero cloud  ·  SVG, Plotter & 4-Controller CNC", 188, 47);

  for (let i = 0; i < panels.length; i++) {
    const p = panels[i];
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.62)";
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 14;
    ctx.fillStyle = "#11151d";
    ctx.fillRect(p.x, p.y, p.w, p.h);
    ctx.restore();

    ctx.drawImage(p.img, p.x, p.y, p.w, p.h);

    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(p.x + 0.75, p.y + 0.75, p.w - 1.5, p.h - 1.5);

    // Captions below each plate
    ctx.fillStyle = "#f4f6fa";
    ctx.font = "700 21px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText(p.title, p.x + 2, p.y + p.h + 38);
    ctx.fillStyle = "#9aa6bc";
    ctx.font = "500 13.5px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText(p.sub, p.x + 2, p.y + p.h + 62);
  }

  // ---- Panel 1 Inset: 4x Vector Macro Loupe over Lincoln's Eye & Cheek Stipple ----
  {
    const p = panels[0];
    // Source box highlight on Lincoln plate
    const sx = p.x + (cropRect.x / lincoln.W) * p.w;
    const sy = p.y + (cropRect.y / lincoln.H) * p.h;
    const sw = (cropRect.w / lincoln.W) * p.w;
    const sh = (cropRect.h / lincoln.H) * p.h;
    ctx.save();
    ctx.strokeStyle = "#d9a455";
    ctx.lineWidth = 2.0;
    ctx.strokeRect(sx, sy, sw, sh);

    const lx = p.x + p.w - 168, ly = p.y + p.h - 168, lr = 148;
    // Connector line
    ctx.strokeStyle = "rgba(217, 164, 85, 0.85)";
    ctx.lineWidth = 2.0;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(sx + sw, sy + sh);
    ctx.lineTo(lx - lr * 0.65, ly - lr * 0.65);
    ctx.stroke();
    ctx.setLineDash([]);

    // Circular drop shadow + clipped true-4x vector render
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.72)";
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, Math.PI * 2);
    ctx.fillStyle = "#faf6ec";
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(loupePlate, lx - lr, ly - lr, lr * 2, lr * 2);
    ctx.restore();

    ctx.strokeStyle = "#e0b05e";
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, Math.PI * 2);
    ctx.stroke();

    // Small crisp 4x pill tag
    ctx.fillStyle = "rgba(15, 18, 25, 0.90)";
    ctx.fillRect(lx - 58, ly + lr - 30, 116, 22);
    ctx.strokeStyle = "rgba(217, 164, 85, 0.7)";
    ctx.lineWidth = 1;
    ctx.strokeRect(lx - 58, ly + lr - 30, 116, 22);
    ctx.fillStyle = "#f4d18c";
    ctx.font = "700 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("4× VECTOR LOUPE", lx, ly + lr - 15);
    ctx.textAlign = "left";
    ctx.restore();
  }

  // ---- Panel 2 Inset: Oiled Walnut Vermeer Wood Tear-Out Ridge-Collapse Heatmap ----
  {
    const p = panels[1];
    const iw = 244, ih = 286;
    const ix = p.x + p.w - iw - 18, iy = p.y + p.h - ih - 18;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.75)";
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = "#141820";
    ctx.fillRect(ix, iy, iw, ih);
    ctx.restore();

    ctx.drawImage(walnutTearout, 110, 70, 560, 656, ix, iy, iw, ih);
    ctx.strokeStyle = "rgba(248, 113, 113, 0.85)";
    ctx.lineWidth = 2.5;
    ctx.strokeRect(ix, iy, iw, ih);

    ctx.fillStyle = "rgba(16, 12, 14, 0.88)";
    ctx.fillRect(ix + 6, iy + ih - 28, iw - 12, 22);
    ctx.fillStyle = "#fca5a5";
    ctx.font = "700 11.5px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("WALNUT TEAR-OUT (<0.35 mm)", ix + iw / 2, iy + ih - 13);
    ctx.textAlign = "left";
  }

  // ---- Panel 3 Inset: Clean TSP Single-Pass Cubic Centerlines ----
  {
    const p = panels[2];
    const iw = 244, ih = 286;
    const ix = p.x + p.w - iw - 18, iy = p.y + p.h - ih - 18;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.75)";
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = "#0f131b";
    ctx.fillRect(ix, iy, iw, ih);
    ctx.restore();

    ctx.drawImage(pathsPlate, 110, 70, 560, 656, ix, iy, iw, ih);
    ctx.strokeStyle = "rgba(125, 211, 252, 0.78)";
    ctx.lineWidth = 2.5;
    ctx.strokeRect(ix, iy, iw, ih);

    ctx.fillStyle = "rgba(11, 15, 22, 0.88)";
    ctx.fillRect(ix + 6, iy + ih - 28, iw - 12, 22);
    ctx.fillStyle = "#93c5fd";
    ctx.font = "700 11.5px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("TSP CUBIC PATHS (PLOTTER/LASER)", ix + iw / 2, iy + ih - 13);
    ctx.textAlign = "left";
  }

  window.__HERO_DONE = true;
}

main().catch((e) => {
  console.error(e);
  window.__HERO_ERR = String(e);
});
</script></body></html>`;

function startServer() {
  return new Promise((resolveServer) => {
    const srv = createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      if (reqPath === "/__hero.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(HARNESS_HTML);
        return;
      }
      const rel = reqPath.replace(/^\/+/, "");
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
      resolveServer({ srv, url: `http://127.0.0.1:${addr.port}/__hero.html` });
    });
  });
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
  try {
    const ctx = await browser.newContext({ viewport: { width: 2160, height: 1040 } });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => { throw e; });
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.__HERO_DONE === true || Boolean(window.__HERO_ERR), { timeout: 60000 });
    const err = await page.evaluate(() => window.__HERO_ERR || null);
    if (err) throw new Error(err);
    await page.locator("#out").screenshot({ path: OUT_PATH });
    console.log(`Wrote ${OUT_PATH} (${(statSync(OUT_PATH).size / 1024).toFixed(1)} KB)`);
    await ctx.close();
  } finally {
    await browser.close();
    srv.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
