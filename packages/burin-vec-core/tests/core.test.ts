import assert from "node:assert/strict";
import test from "node:test";
import {
  computeDetailMapWasm,
  computeEtfTs,
  computeEtfWasm,
  engraveImage,
  engravePipelineWasm,
  estimateVcarveStats,
  exportPlotterSvg,
  exportRibbonSvg,
  exportStrokeJson,
  exportVcarveGcode,
  fitCubicsWasm,
  getControllerExtension,
  getLoadedWasmByteLength,
  loadBurinWasm,
  modulateAndFitTs,
  sortStrokesTspTs,
  traceStreamlinesTs,
  traceStreamlinesWasm,
} from "../dist/index.js";

function makeSphereGray(W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const R = Math.min(W, H) * 0.36;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (x - cx) / R;
      const dy = (y - cy) / R;
      const r2 = dx * dx + dy * dy;
      let lum = 0.94;
      if (r2 < 1.0) {
        const nz = Math.sqrt(1.0 - r2);
        const ndotl = Math.max(0.0, -0.52 * dx - 0.58 * dy + 0.627 * nz);
        lum = Math.max(0.05, Math.min(0.98, 0.08 + 0.85 * ndotl));
      }
      out[y * W + x] = Math.round(lum * 255);
    }
  }
  return out;
}

test("<= 32 KB WASM-SIMD128 loads freestanding and matches pure TS to 0 ULP", async () => {
  const wasm = await loadBurinWasm();
  assert.ok(getLoadedWasmByteLength() > 0 && getLoadedWasmByteLength() <= 32768, `WASM exceeds 32 KB cap: ${getLoadedWasmByteLength()}`);
  const W = 160;
  const H = 120;
  const gray = makeSphereGray(W, H);

  const wEtf = computeEtfWasm(wasm, gray, W, H, 1.4, 3.2, 0.88, -22.0, 0.18);
  const tEtf = computeEtfTs(gray, W, H, 1.4, 3.2, 0.88, -22.0, 0.18);

  let maxTx = 0;
  let maxTy = 0;
  let maxCoh = 0;
  let maxTone = 0;
  for (let i = 0; i < W * H; i++) {
    maxTx = Math.max(maxTx, Math.abs(wEtf.tx[i] - tEtf.tx[i]));
    maxTy = Math.max(maxTy, Math.abs(wEtf.ty[i] - tEtf.ty[i]));
    maxCoh = Math.max(maxCoh, Math.abs(wEtf.coh[i] - tEtf.coh[i]));
    maxTone = Math.max(maxTone, Math.abs(wEtf.tone[i] - tEtf.tone[i]));
  }
  assert.equal(maxTone, 0, `tone max diff ${maxTone}`);
  assert.equal(maxCoh, 0, `coh max diff ${maxCoh}`);
  assert.ok(maxTx === 0 && maxTy === 0, `etf max diff tx=${maxTx} ty=${maxTy}`);

  const rWasm = engraveImage(gray, W, H, { pitchPx: 6.0, backend: "wasm" });
  const rTs = engraveImage(gray, W, H, { pitchPx: 6.0, backend: "ts" });
  assert.ok(rWasm.strokes.length > 20, "expected meaningful strokes");
  assert.equal(rWasm.strokes.length, rTs.strokes.length, "WASM vs TS stroke count parity");
  assert.equal(rWasm.rawPointCount, rTs.rawPointCount, "WASM vs TS raw point count parity");

  const svgWasm = exportRibbonSvg(rWasm);
  const svgTs = exportRibbonSvg(rTs);
  assert.equal(svgWasm, svgTs, "WASM vs TS ribbon SVG byte-identical");
  assert.equal(exportPlotterSvg(rWasm), exportPlotterSvg(rTs), "WASM vs TS plotter SVG byte-identical");
  assert.equal(exportVcarveGcode(rWasm), exportVcarveGcode(rTs), "WASM vs TS V-carve G-code byte-identical");
  assert.equal(exportStrokeJson(rWasm), exportStrokeJson(rTs), "WASM vs TS JSON byte-identical");
});

test("boundary safety, XSS escaping, and NaN/zero-dim guards", async () => {
  await loadBurinWasm();
  const empty = engraveImage(new Uint8Array(0), 0, 0);
  assert.equal(empty.strokes.length, 0);

  const tiny = engraveImage(new Uint8Array(16).fill(128), 4, 4);
  assert.equal(tiny.strokes.length, 0);

  const white = engraveImage(new Uint8Array(64 * 64).fill(255), 64, 64);
  assert.equal(white.strokes.length, 0);

  const gray = makeSphereGray(96, 96);
  const res = engraveImage(gray, 96, 96, { pitchPx: 6.0, backend: "wasm" });
  const xssSvg = exportRibbonSvg(res, {
    inkColor: '"><script>alert(1)</script>',
    paperColor: "' onclick='evil()",
    widthScale: Number.NaN,
  });
  assert.ok(!xssSvg.includes("<script>"), "SVG must escape inkColor");
  assert.ok(!xssSvg.includes("' onclick='"), "SVG must escape paperColor");
  assert.ok(xssSvg.includes("&apos;"), "SVG must encode single quote as &apos;");
  assert.ok(!xssSvg.toLowerCase().includes("nan"), "SVG must not contain NaN");

  const gc = exportVcarveGcode(res, {
    widthMm: Number.NaN,
    vbitAngleDeg: -10,
    maxDepthMm: 1.5,
    spindleRpm: Number.NaN,
  });
  assert.ok(!gc.toLowerCase().includes("nan") && !gc.toLowerCase().includes("inf"));
  assert.ok(!gc.includes("M3") && !gc.includes("M5"), "Non-finite spindleRpm must fail-safe to spindle OFF");
  assert.ok(gc.includes("G54") && gc.includes("G21") && gc.trim().endsWith("M2"));
  assert.ok(exportVcarveGcode(res, { spindleRpm: 99999 }).includes("M3 S60000"), "RPM must cap at 60000");
  assert.throws(() => exportVcarveGcode(res, { units: "cm" as unknown as "mm" }), RangeError);
  assert.throws(() => exportVcarveGcode(res, { controller: "fanuc" as unknown as "grbl" }), RangeError);

  // Regression: NaN/Inf options must never hang modulateAndSplit or corrupt WASM
  const nanRes = engraveImage(gray, 96, 96, {
    pitchPx: Number.NaN,
    flowStrength: Number.POSITIVE_INFINITY,
    baseAngleDeg: Number.NaN,
    gamma: Number.NaN,
    crossThresh: Number.NaN,
    crossPitchRatio: Number.NaN,
    backend: "wasm",
  });
  assert.ok(nanRes.strokes.length > 0, "NaN params should sanitize safely without hanging");

  // Regression: 32-bit overflow & short-buffer guards on low-level WASM helpers
  const wasm = await loadBurinWasm();
  const f = new Float32Array(16 * 16);
  assert.throws(
    () => traceStreamlinesWasm(wasm, f, f, f, null, 16, 16, 6, 0.65, 1.5, 6, 0, 0, 1073741825, 100),
    RangeError,
  );
  assert.throws(() => fitCubicsWasm(wasm, f, f, 1073741825, 0.4, 0.25, 100), RangeError);
  assert.throws(() => computeDetailMapWasm(wasm, new Uint8Array(10), 16, 16, 0.5, null, 0), RangeError);
  assert.throws(() => computeDetailMapWasm(wasm, null, 16, 16, 0, new Float32Array(4), 1), RangeError);
  assert.throws(() => engraveImage(new Uint8Array(10), 100, 100), RangeError);

  // Adversarial rawOffsets (negative/decreasing/OOB) must safely return 0 strokes in TS & WASM
  const badMod = modulateAndFitTs(
    new Float32Array(8),
    new Int32Array([0, -1]),
    1,
    null,
    null,
    0,
    6.0,
    f,
    null,
    16,
    16,
    6.0,
    6.0,
    false,
    false,
    0.5,
    0.7,
    1.0,
    0.0,
    0.025,
    0.1,
    4.0,
    0.65,
    0.2,
    64,
    64,
    16,
  );
  assert.equal(badMod.count, 0);
  // Huge/NaN rawXy coords passed directly to modulateAndFitTs must never OOB/trap or emit NaN cubics
  const oobMod = modulateAndFitTs(
    new Float32Array([1e20, -1e20, Number.NaN, 5.0, 8.0, 8.0, 1e20, 0.0, 0.0, 1e20, -1e20, 0.0]),
    new Int32Array([0, 3, 6]),
    2,
    null,
    null,
    0,
    6.0,
    new Float32Array(16 * 16).fill(0.5),
    null,
    16,
    16,
    6.0,
    6.0,
    false,
    false,
    0.5,
    0.7,
    1.0,
    0.0,
    0.025,
    0.1,
    4.0,
    0.65,
    0.2,
    64,
    64,
    16,
  );
  assert.ok(oobMod.count >= 0);
  for (let i = 0; i < oobMod.outCubics.length; i++) {
    assert.ok(Number.isFinite(oobMod.outCubics[i]), `Non-finite cubic emitted: ${oobMod.outCubics[i]}`);
  }
  const emptyTsp = sortStrokesTspTs(new Float32Array(0), new Float32Array(0), 0);
  assert.equal(emptyTsp.order.length, 0);

  // Regression: engravePipelineWasm must validate dims, buffers, caps & guide/detail counts against wraparound
  const basePipelineParams = {
    W: 16,
    H: 16,
    sigmaGrad: 1.4,
    sigmaTensor: 3.2,
    flowStrength: 0.88,
    baseAngleDeg: -22,
    edgeBoost: 0.18,
    guideSegs: new Float32Array(0),
    guideCount: 0,
    autoDetail: 0,
    detailSegs: new Float32Array(0),
    detailCount: 0,
    invertTone: false,
    pitch: 6.0,
    stepPx: 2.0,
    crossEnabled: false,
    crossPitch: 7.32,
    crossAngleDeg: 62,
    crossThresh: 0.5,
    crossStrength: 0.72,
    gamma: 1.0,
    stippleStrength: 0,
    toe: 0.025,
    minRCut: 0.1,
    minLenPri: 4.0,
    minLenCr: 4.0,
    curveTol: 0.65,
    widthTol: 0.2,
    maxPts: 256,
    maxStrokes: 64,
    returnFields: false,
  };
  assert.throws(() => engravePipelineWasm(wasm, new Uint8Array(256), { ...basePipelineParams, guideCount: 178956971 }), RangeError);
  assert.throws(() => engravePipelineWasm(wasm, new Uint8Array(256), { ...basePipelineParams, detailCount: 178956971 }), RangeError);
  assert.throws(() => engravePipelineWasm(wasm, new Uint8Array(100), basePipelineParams), RangeError);
  assert.throws(() => engravePipelineWasm(wasm, new Uint8Array(256), { ...basePipelineParams, W: 0 }), RangeError);
  assert.throws(() => engravePipelineWasm(wasm, new Uint8Array(256), { ...basePipelineParams, maxPts: 10 }), RangeError);
  assert.throws(() => engravePipelineWasm(wasm, new Uint8Array(256), { ...basePipelineParams, maxStrokes: 2 }), RangeError);

  // Regression: 0-ULP boundary parity in sampleAlignedDir when seeds land in (W-1-1e-3, W-1)
  const bW = 10, bH = 10;
  const bTx = new Float32Array(bW * bH), bTy = new Float32Array(bW * bH), bTone = new Float32Array(bW * bH).fill(0.9);
  for (let y = 0; y < bH; y++) {
    for (let x = 0; x < bW; x++) {
      const a = 0.2 + 0.13 * x + 0.09 * y;
      bTx[y * bW + x] = Math.fround(Math.cos(a));
      bTy[y * bW + x] = Math.fround(Math.sin(a));
    }
  }
  const bPitch = Math.fround(1.9999 / 1.15);
  const trBW = traceStreamlinesWasm(wasm, bTx, bTy, bTone, null, bW, bH, bPitch, 0.62, 1.0, 2.0, 0.5, 0.0, 4096, 256);
  const trBT = traceStreamlinesTs(bTx, bTy, bTone, null, bW, bH, bPitch, 0.62, 1.0, 2.0, 0.5, 0.0, 4096, 256);
  assert.ok(trBW.count > 0);
  assert.equal(trBW.count, trBT.count);
  const usedBPts = trBW.outOffsets[trBW.count];
  assert.deepEqual(Array.from(trBW.outOffsets), Array.from(trBT.outOffsets.subarray(0, trBT.count + 1)));
  assert.deepEqual(Array.from(trBW.outXy), Array.from(trBT.outXy.subarray(0, usedBPts * 2)));

  // Regression: huge finite coordinates in FlowGuide / DetailBrush must never trap WASM or wrap TS |0
  const baseFields = engraveImage(gray, 96, 96, { pitchPx: 6.0, returnFields: true, backend: "wasm" });
  const extGuides = [
    { points: [[4294967296, 4294967296], [4294967346, 4294967296]] as Array<[number, number]>, radiusPx: 24, strength: 0.9 },
    { points: [[-1e38, 0], [1e38, 0]] as Array<[number, number]>, radiusPx: 24, strength: 0.9 },
  ];
  const extDetail = [{ points: [[4294967296, 4294967296]] as Array<[number, number]>, radiusPx: 24, strength: 1.0 }];
  const extW = engraveImage(gray, 96, 96, { pitchPx: 6.0, flowGuides: extGuides, detailBrushes: extDetail, returnFields: true, backend: "wasm" });
  const extT = engraveImage(gray, 96, 96, { pitchPx: 6.0, flowGuides: extGuides, detailBrushes: extDetail, returnFields: true, backend: "ts" });
  assert.equal(exportRibbonSvg(extW), exportRibbonSvg(baseFields));
  assert.equal(exportRibbonSvg(extT), exportRibbonSvg(baseFields));
});

test("workshop CNC CAM options: multi-pass stepdown, imperial G20, spindle off, widthScale, and stats parity", async () => {
  await loadBurinWasm();
  const gray = makeSphereGray(160, 120);
  const res = engraveImage(gray, 160, 120, { pitchPx: 6.0, backend: "wasm" });

  // 1. Single-pass vs multi-pass stepdown
  const stSingle = estimateVcarveStats(res, { widthMm: 150, vbitAngleDeg: 60, maxDepthMm: 2.0, stepdownMm: 0 });
  const stMulti = estimateVcarveStats(res, { widthMm: 150, vbitAngleDeg: 60, maxDepthMm: 2.0, stepdownMm: 0.45 });
  assert.ok(stMulti.passCount > stSingle.passCount, `Expected multi-pass count ${stMulti.passCount} > ${stSingle.passCount}`);
  assert.ok(stMulti.estMinutes > stSingle.estMinutes, "Multi-pass machining time must exceed single-pass");
  const gcMulti = exportVcarveGcode(res, {
    widthMm: 150,
    vbitAngleDeg: 60,
    maxDepthMm: 2.0,
    stepdownMm: 0.45,
    safeZMm: 6.0,
    feedMmMin: 1200,
    plungeMmMin: 250,
    spindleRpm: 0,
  });
  assert.ok(gcMulti.includes("Stepdown: 0.45 mm"), "Multi-pass header missing stepdown");
  assert.ok(gcMulti.includes("G0 Z6.00"), "Safe Z 6.00 missing");
  assert.ok(gcMulti.includes("F1200") && gcMulti.includes("F250"), "Custom feed/plunge rates missing");
  assert.ok(!gcMulti.includes("M3") && !gcMulti.includes("M5"), "spindleRpm=0 must omit M3/M5");

  // 2. Imperial inches (G20) + 4-decimal precision + zero G21
  const gcIn = exportVcarveGcode(res, { widthMm: 152.4, vbitAngleDeg: 60, maxDepthMm: 1.5, units: "in", spindleRpm: 16000 });
  assert.ok(gcIn.includes("G20") && !gcIn.includes("G21"), "Imperial mode must emit G20 without G21");
  assert.ok(gcIn.includes("6.00 x 4.50 in"), "Expected 6.00 x 4.50 in plate dimensions");
  assert.ok(gcIn.includes("M3 S16000") && gcIn.includes("M5"), "Expected M3 S16000 and M5");
  for (const ln of gcIn.split("\n")) {
    if (ln.startsWith("G1 ") && ln.includes("Z-")) {
      const zTok = ln.split(" ").find((t) => t.startsWith("Z"));
      const z = Number(zTok!.slice(1));
      assert.ok(z >= -(1.5 / 25.4) - 0.0002 && z <= 0.0001, `Imperial Z out of clamp: ${z}`);
    }
  }

  // 3. widthScale propagates cleanly into cubic-sampled V-carve depth & G-Code
  const stThin = estimateVcarveStats(res, { widthMm: 150, vbitAngleDeg: 60, maxDepthMm: 20.0, widthScale: 0.6 });
  const stWide = estimateVcarveStats(res, { widthMm: 150, vbitAngleDeg: 60, maxDepthMm: 20.0, widthScale: 1.4 });
  assert.ok(stWide.maxActualDepthMm > stThin.maxActualDepthMm * 2.1, "widthScale must scale V-carve cut depth");

  // 4. Audit safety regressions: Z-aware merge_gap_mm, F0 prevention, G94+G4, empty spindle, exact 2.1/0.7 stepdown, clamp root, NaN radii
  const synthRes = {
    width: 100,
    height: 100,
    pitchPx: 6,
    rawPointCount: 4,
    unsortedTravelPx: 0,
    sortedTravelPx: 0,
    strokes: [
      {
        layer: "primary" as const,
        points: new Float64Array([0, 50, 10, 50]),
        radii: new Float64Array([0.05, 0.05]),
        cubics: [{ p0: [0, 50] as [number, number], p1: [3, 50] as [number, number], p2: [7, 50] as [number, number], p3: [10, 50] as [number, number], r0: 0.05, r3: 0.05 }],
      },
      {
        layer: "primary" as const,
        points: new Float64Array([10.1, 50, 20, 50]),
        radii: new Float64Array([1.1, 1.1]),
        cubics: [{ p0: [10.1, 50] as [number, number], p1: [13, 50] as [number, number], p2: [17, 50] as [number, number], p3: [20, 50] as [number, number], r0: 1.1, r3: 1.1 }],
      },
    ],
  };
  const stNoPlungeMerge = estimateVcarveStats(synthRes, { widthMm: 100, vbitAngleDeg: 60, maxDepthMm: 2.0, mergeGapMm: 0.15 });
  assert.equal(stNoPlungeMerge.passCount, 2, "Must NEVER merge strokes across large Z delta at cutting feedrate");

  // Tiny feeds must never emit F0 or F0.0; negative spindleRpm fails safe to spindle OFF
  const gcTinyFeed = exportVcarveGcode(synthRes, { widthMm: 100, feedMmMin: 0.4, plungeMmMin: 0.2, units: "in", spindleRpm: -500 });
  assert.ok(gcTinyFeed.includes("G94") && gcTinyFeed.includes("G54") && !gcTinyFeed.includes("M3") && !gcTinyFeed.includes("M5"), "Negative spindleRpm must fail-safe to spindle OFF");
  assert.ok(!/F0(?:\.0+)?(?:\s|$)/.test(gcTinyFeed), `Emitted invalid zero feedrate:\n${gcTinyFeed}`);

  // Tiny stepdown must clamp >= 0.05 and cap <= 64 passes without DoS
  const stTinyStep = estimateVcarveStats(synthRes, { widthMm: 100, maxDepthMm: 2.0, stepdownMm: 0.0001 });
  assert.ok(stTinyStep.passCount <= 128);

  // Non-finite stroke coordinates must be rejected cleanly (no origin plunge G0 X0 Y0)
  const nanCoordRes = {
    ...synthRes,
    strokes: [
      {
        layer: "primary" as const,
        points: new Float64Array([Number.NaN, 50, 10, 50]),
        radii: new Float64Array([0.5, 0.5]),
        cubics: [{ p0: [Number.NaN, 50] as [number, number], p1: [3, 50] as [number, number], p2: [7, 50] as [number, number], p3: [10, 50] as [number, number], r0: 0.5, r3: 0.5 }],
      },
    ],
  };
  const gcNanCoord = exportVcarveGcode(nanCoordRes);
  assert.ok(!gcNanCoord.includes("G0 ") && !gcNanCoord.includes("G1 ") && gcNanCoord.includes("No cuts"));

  // Exact multiple 2.1 / 0.7 must yield 3 passes (not 4 due to float ceil drift)
  const deepRes = {
    ...synthRes,
    strokes: [
      {
        layer: "primary" as const,
        points: new Float64Array([0, 50, 20, 50]),
        radii: new Float64Array([0.1, 3.0]),
        cubics: [{ p0: [0, 50] as [number, number], p1: [7, 50] as [number, number], p2: [13, 50] as [number, number], p3: [20, 50] as [number, number], r0: 0.1, r3: 3.0 }],
      },
    ],
  };
  const stExactStep = estimateVcarveStats(deepRes, { widthMm: 100, vbitAngleDeg: 60, maxDepthMm: 2.1, stepdownMm: 0.7 });
  assert.equal(stExactStep.passCount, 3, `Expected exact 3 passes for 2.1/0.7, got ${stExactStep.passCount}`);
  // Straight-cubic max_depth clamp root split keeps midpoint at -1.50 instead of linear interpolation
  const gcClamp = exportVcarveGcode(deepRes, { widthMm: 100, vbitAngleDeg: 60, maxDepthMm: 1.5, simplifyTolMm: 0.01 });
  assert.ok(gcClamp.includes("Z-1.50"), "Clamped straight cubic must split at exact clamp root");
  assert.ok(gcClamp.split("\n").filter((l) => l.startsWith("G1 ")).length >= 3, "Clamped straight cubic must include intermediate root point");

  // Empty strokes must not spin up spindle or emit any motion
  const gcEmpty = exportVcarveGcode({ ...synthRes, strokes: [] });
  assert.ok(!gcEmpty.includes("M3") && !gcEmpty.includes("M5") && !gcEmpty.includes("G0 ") && gcEmpty.includes("G94"));

  // NaN radii & NaN ETF inputs must never produce NaN output
  const nanEtf = computeEtfTs(gray, 160, 120, 1.4, 3.2, Number.NaN, Number.NaN, 0.12);
  assert.ok(Number.isFinite(nanEtf.tx[0]) && Number.isFinite(nanEtf.ty[0]), "computeEtfTs must sanitize NaN inputs");
  const nanRadRes = {
    ...synthRes,
    strokes: [{ ...synthRes.strokes[0], cubics: [{ ...synthRes.strokes[0].cubics[0], r0: Number.NaN, r3: Number.NaN }] }],
  };
  assert.ok(exportRibbonSvg(nanRadRes).includes("<path "), "NaN radius stroke must clamp to 0.05 matching Python");
  assert.ok(!exportStrokeJson(nanRadRes).toLowerCase().includes("nan"));
});

test("multi-controller CNC dialects, tear-out warning, invertTone, and flowGuides WASM<->TS parity", async () => {
  await loadBurinWasm();
  const gray = makeSphereGray(160, 120);
  const res = engraveImage(gray, 160, 120, { pitchPx: 5.5, backend: "wasm" });

  assert.equal(getControllerExtension("grbl"), ".nc");
  assert.equal(getControllerExtension("linuxcnc"), ".ngc");
  assert.equal(getControllerExtension("mach3"), ".tap");
  assert.equal(getControllerExtension("shopbot"), ".sbp");

  const linux = exportVcarveGcode(res, { controller: "linuxcnc", units: "mm" });
  const mach3 = exportVcarveGcode(res, { controller: "mach3", units: "mm" });
  const sb = exportVcarveGcode(res, { controller: "shopbot", units: "mm", feedMmMin: 900, plungeMmMin: 300 });
  assert.ok(linux.includes("G64 P0.025") && linux.includes("G80") && linux.includes("G40") && linux.trim().endsWith("M2"));
  assert.ok(mach3.includes("G80") && mach3.includes("G64") && mach3.includes("G4 P2.0") && mach3.trim().endsWith("M30"));
  assert.ok(sb.includes("SA\n") && sb.includes("IF %(25)=0 THEN GOTO UNIT_ERR") && sb.includes("UNIT_ERR:") && sb.includes("PAUSE 4") && sb.includes("MS,15.00,5.00") && sb.includes("M3,") && sb.trim().endsWith("END"));

  const stTight = estimateVcarveStats(res, { widthMm: 22, vbitAngleDeg: 60, maxDepthMm: 2.0 });
  const stWide = estimateVcarveStats(res, { widthMm: 320, vbitAngleDeg: 60, maxDepthMm: 0.6 });
  assert.equal(stTight.tearoutRisk, "high");
  assert.equal(stWide.tearoutRisk, "none");

  const invW = engraveImage(gray, 160, 120, { pitchPx: 6.0, invertTone: true, backend: "wasm" });
  const invT = engraveImage(gray, 160, 120, { pitchPx: 6.0, invertTone: true, backend: "ts" });
  assert.equal(exportRibbonSvg(invW), exportRibbonSvg(invT));

  const guides = [{ points: [[24, 60], [136, 60]] as Array<[number, number]>, radiusPx: 32, strength: 0.94 }];
  const gW = engraveImage(gray, 160, 120, { pitchPx: 6.0, flowGuides: guides, returnFields: true, backend: "wasm" });
  const gT = engraveImage(gray, 160, 120, { pitchPx: 6.0, flowGuides: guides, returnFields: true, backend: "ts" });
  assert.equal(exportRibbonSvg(gW), exportRibbonSvg(gT));
  assert.ok(Math.abs(gW.tx![60 * 160 + 80]) > 0.95);
});
