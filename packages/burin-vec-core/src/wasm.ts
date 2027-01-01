import { BV_MAX_PIXELS } from "./pixel.js";
import type { CubicSegment, EngravingStroke, StrokeLayer } from "./types.js";

export interface BurinWasmExports {
  memory: WebAssembly.Memory;
  bv_wasm_mark: () => number;
  bv_wasm_reset: (mark: number) => void;
  bv_wasm_alloc: (bytes: number) => number;
  bv_compute_etf: (
    grayPtr: number,
    W: number,
    H: number,
    sigmaGrad: number,
    sigmaTensor: number,
    flowStrength: number,
    baseAngleDeg: number,
    edgeBoost: number,
    txPtr: number,
    tyPtr: number,
    cohPtr: number,
    tonePtr: number,
  ) => void;
  bv_apply_flow_guides: (
    txPtr: number,
    tyPtr: number,
    cohPtr: number,
    W: number,
    H: number,
    segsPtr: number,
    nSegs: number,
  ) => void;
  bv_compute_detail_map: (
    grayPtr: number,
    W: number,
    H: number,
    autoStrength: number,
    brushSegsPtr: number,
    nBrushSegs: number,
    detailOutPtr: number,
  ) => void;
  bv_trace_streamlines: (
    txPtr: number,
    tyPtr: number,
    tonePtr: number,
    detailPtr: number,
    W: number,
    H: number,
    pitchPx: number,
    dTestRatio: number,
    stepPx: number,
    minLenPx: number,
    darkGate: number,
    angleOffsetDeg: number,
    maxPts: number,
    maxStrokes: number,
    outXyPtr: number,
    outOffPtr: number,
  ) => number;
  bv_fit_cubics: (
    ptsXyPtr: number,
    radsPtr: number,
    nPts: number,
    curveTol: number,
    widthTol: number,
    outCubicsPtr: number,
    maxCubics: number,
  ) => number;
  bv_modulate_and_fit: (
    rawXyPtr: number,
    rawOffPtr: number,
    nRaw: number,
    crXyPtr: number,
    crOffPtr: number,
    nCr: number,
    crPitchPx: number,
    tonePtr: number,
    detailPtr: number,
    W: number,
    H: number,
    pitchPx: number,
    primaryPitchPx: number,
    layerIsCross: number,
    crossEnabled: number,
    crossThresh: number,
    crossStrength: number,
    gamma: number,
    stippleStrength: number,
    highlightToe: number,
    minRCut: number,
    minLenPx: number,
    curveTol: number,
    widthTol: number,
    maxOutPts: number,
    maxOutCubics: number,
    maxOutStrokes: number,
    outPtsXyPtr: number,
    outRadsPtr: number,
    outPtOffPtr: number,
    outCubicsPtr: number,
    outCubOffPtr: number,
  ) => number;
  bv_sort_strokes_tsp: (
    startXyPtr: number,
    endXyPtr: number,
    n: number,
    outOrderPtr: number,
    outRevPtr: number,
  ) => void;
}

const MAX_PTS_CAP = 16_777_216;
const MAX_STROKES_CAP = 4_194_304;
const MAX_CUBICS_CAP = 4_194_304;

let cachedWasm: BurinWasmExports | null = null;
let cachedWasmBytes = 0;

function validateExports(ex: Record<string, unknown>): BurinWasmExports {
  const required = [
    "memory",
    "bv_wasm_mark",
    "bv_wasm_reset",
    "bv_wasm_alloc",
    "bv_compute_etf",
    "bv_apply_flow_guides",
    "bv_compute_detail_map",
    "bv_trace_streamlines",
    "bv_fit_cubics",
    "bv_modulate_and_fit",
    "bv_sort_strokes_tsp",
  ];
  for (const name of required) {
    if (!(name in ex)) throw new Error(`burin-vec WASM missing export: ${name}`);
  }
  return ex as unknown as BurinWasmExports;
}

export async function loadBurinWasm(bytes?: BufferSource | URL | string): Promise<BurinWasmExports> {
  if (cachedWasm && !bytes) return cachedWasm;
  let buf: ArrayBuffer | ArrayBufferView;
  if (bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes)) {
    buf = bytes;
  } else {
    const url = bytes ? new URL(String(bytes)) : new URL("./burin_vec_accel.wasm", import.meta.url);
    const proc = (globalThis as unknown as { process?: { versions?: { node?: string } } }).process;
    if (url.protocol === "file:" && proc?.versions?.node) {
      const modName = "node:fs/promises";
      const fs = (await import(/* @vite-ignore */ modName)) as { readFile: (p: URL) => Promise<Uint8Array> };
      buf = await fs.readFile(url);
    } else {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`Failed to fetch burin-vec WASM (${resp.status})`);
      buf = await resp.arrayBuffer();
    }
  }
  const byteLen = buf instanceof ArrayBuffer ? buf.byteLength : buf.byteLength;
  const res = (await WebAssembly.instantiate(buf as BufferSource, {})) as
    | WebAssembly.WebAssemblyInstantiatedSource
    | WebAssembly.Instance;
  const instance = "instance" in res ? res.instance : res;
  const ex = validateExports(instance.exports as Record<string, unknown>);
  if (!bytes) {
    cachedWasm = ex;
    cachedWasmBytes = byteLen;
  }
  return ex;
}

export function getLoadedBurinWasm(): BurinWasmExports | null {
  return cachedWasm;
}

export function getLoadedWasmByteLength(): number {
  return cachedWasmBytes;
}

export function computeEtfWasm(
  wasm: BurinWasmExports,
  gray: Uint8Array,
  W: number,
  H: number,
  sigmaGrad: number,
  sigmaTensor: number,
  flowStrength: number,
  baseAngleDeg: number,
  edgeBoost: number,
): { tx: Float32Array; ty: Float32Array; coh: Float32Array; tone: Float32Array } {
  if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0 || W * H > BV_MAX_PIXELS) {
    throw new RangeError(`Invalid dimensions: ${W}x${H}`);
  }
  const N = W * H;
  if (gray.length < N) throw new RangeError(`gray length ${gray.length} < ${N}`);

  const mark = wasm.bv_wasm_mark();
  try {
    const grayPtr = wasm.bv_wasm_alloc(N) >>> 0;
    const txPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const tyPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const cohPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const tonePtr = wasm.bv_wasm_alloc(N * 4) >>> 0;

    new Uint8Array(wasm.memory.buffer, grayPtr, N).set(gray.subarray(0, N));
    wasm.bv_compute_etf(
      grayPtr,
      W,
      H,
      sigmaGrad,
      sigmaTensor,
      flowStrength,
      baseAngleDeg,
      edgeBoost,
      txPtr,
      tyPtr,
      cohPtr,
      tonePtr,
    );

    const f32Mem = new Float32Array(wasm.memory.buffer);
    const tx = f32Mem.slice(txPtr >>> 2, (txPtr >>> 2) + N);
    const ty = f32Mem.slice(tyPtr >>> 2, (tyPtr >>> 2) + N);
    const coh = f32Mem.slice(cohPtr >>> 2, (cohPtr >>> 2) + N);
    const tone = f32Mem.slice(tonePtr >>> 2, (tonePtr >>> 2) + N);
    return { tx, ty, coh, tone };
  } finally {
    wasm.bv_wasm_reset(mark);
  }
}

export function applyFlowGuidesWasm(
  wasm: BurinWasmExports,
  tx: Float32Array,
  ty: Float32Array,
  coh: Float32Array,
  W: number,
  H: number,
  segs: Float32Array,
  nSegs: number,
): void {
  if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0 || W * H > BV_MAX_PIXELS) {
    throw new RangeError(`Invalid dimensions: ${W}x${H}`);
  }
  if (!Number.isInteger(nSegs) || nSegs < 0) {
    throw new RangeError(`Invalid nSegs: ${nSegs}`);
  }
  if (nSegs === 0) return;
  const count = Math.min(16384, nSegs);
  const N = W * H;
  if (tx.length < N || ty.length < N || coh.length < N || segs.length < count * 6) {
    throw new RangeError("Flow guide buffer length too small");
  }
  const mark = wasm.bv_wasm_mark();
  try {
    const txPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const tyPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const cohPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const segsPtr = wasm.bv_wasm_alloc(count * 24) >>> 0;

    const f32In = new Float32Array(wasm.memory.buffer);
    f32In.set(tx.subarray(0, N), txPtr >>> 2);
    f32In.set(ty.subarray(0, N), tyPtr >>> 2);
    f32In.set(coh.subarray(0, N), cohPtr >>> 2);
    f32In.set(segs.subarray(0, count * 6), segsPtr >>> 2);

    wasm.bv_apply_flow_guides(txPtr, tyPtr, cohPtr, W, H, segsPtr, count);

    const f32Out = new Float32Array(wasm.memory.buffer);
    tx.set(f32Out.subarray(txPtr >>> 2, (txPtr >>> 2) + N));
    ty.set(f32Out.subarray(tyPtr >>> 2, (tyPtr >>> 2) + N));
    coh.set(f32Out.subarray(cohPtr >>> 2, (cohPtr >>> 2) + N));
  } finally {
    wasm.bv_wasm_reset(mark);
  }
}

export function computeDetailMapWasm(
  wasm: BurinWasmExports,
  gray: Uint8Array | null,
  W: number,
  H: number,
  autoStrength: number,
  brushSegs: Float32Array | null,
  nBrushSegs: number,
): Float32Array {
  if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0 || W * H > BV_MAX_PIXELS) {
    throw new RangeError(`Invalid dimensions: ${W}x${H}`);
  }
  const N = W * H;
  if (gray !== null && gray.length < N) {
    throw new RangeError(`gray length ${gray.length} < ${N}`);
  }
  if (!Number.isInteger(nBrushSegs) || nBrushSegs < 0) {
    throw new RangeError(`Invalid nBrushSegs: ${nBrushSegs}`);
  }
  const count = Math.min(16384, nBrushSegs);
  if (count > 0 && (!brushSegs || brushSegs.length < count * 6)) {
    throw new RangeError(`brushSegs length ${brushSegs?.length ?? 0} < ${count * 6}`);
  }
  const mark = wasm.bv_wasm_mark();
  try {
    let grayPtr = 0;
    if (gray !== null) {
      grayPtr = wasm.bv_wasm_alloc(N) >>> 0;
      new Uint8Array(wasm.memory.buffer, grayPtr, N).set(gray.subarray(0, N));
    }
    let segsPtr = 0;
    if (count > 0 && brushSegs) {
      segsPtr = wasm.bv_wasm_alloc(count * 24) >>> 0;
      new Float32Array(wasm.memory.buffer).set(brushSegs.subarray(0, count * 6), segsPtr >>> 2);
    }
    const outPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    wasm.bv_compute_detail_map(grayPtr, W, H, autoStrength, segsPtr, count, outPtr);
    const f32Out = new Float32Array(wasm.memory.buffer);
    return f32Out.slice(outPtr >>> 2, (outPtr >>> 2) + N);
  } finally {
    wasm.bv_wasm_reset(mark);
  }
}

export function traceStreamlinesWasm(
  wasm: BurinWasmExports,
  tx: Float32Array,
  ty: Float32Array,
  tone: Float32Array,
  detail: Float32Array | null,
  W: number,
  H: number,
  pitchPx: number,
  dTestRatio: number,
  stepPx: number,
  minLenPx: number,
  darkGate: number,
  angleOffsetDeg: number,
  maxPts: number,
  maxStrokes: number,
): { outXy: Float32Array; outOffsets: Int32Array; count: number } {
  if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0 || W * H > BV_MAX_PIXELS) {
    throw new RangeError(`Invalid dimensions: ${W}x${H}`);
  }
  if (!Number.isInteger(maxPts) || maxPts < 64 || maxPts > MAX_PTS_CAP) {
    throw new RangeError(`Invalid maxPts: ${maxPts}`);
  }
  if (!Number.isInteger(maxStrokes) || maxStrokes < 4 || maxStrokes > MAX_STROKES_CAP) {
    throw new RangeError(`Invalid maxStrokes: ${maxStrokes}`);
  }
  const N = W * H;
  if (tx.length < N || ty.length < N || tone.length < N || (detail !== null && detail.length < N)) {
    throw new RangeError(`Field buffer length smaller than ${N}`);
  }

  const mark = wasm.bv_wasm_mark();
  try {
    const txPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const tyPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const tonePtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const detailPtr = detail ? (wasm.bv_wasm_alloc(N * 4) >>> 0) : 0;
    const xyPtr = wasm.bv_wasm_alloc(maxPts * 8) >>> 0;
    const offPtr = wasm.bv_wasm_alloc((maxStrokes + 1) * 4) >>> 0;

    const f32In = new Float32Array(wasm.memory.buffer);
    f32In.set(tx.subarray(0, N), txPtr >>> 2);
    f32In.set(ty.subarray(0, N), tyPtr >>> 2);
    f32In.set(tone.subarray(0, N), tonePtr >>> 2);
    if (detail) f32In.set(detail.subarray(0, N), detailPtr >>> 2);

    const count = wasm.bv_trace_streamlines(
      txPtr,
      tyPtr,
      tonePtr,
      detailPtr,
      W,
      H,
      pitchPx,
      dTestRatio,
      stepPx,
      minLenPx,
      darkGate,
      angleOffsetDeg,
      maxPts,
      maxStrokes,
      xyPtr,
      offPtr,
    );

    const i32Out = new Int32Array(wasm.memory.buffer);
    const outOffsets = i32Out.slice(offPtr >>> 2, (offPtr >>> 2) + count + 1);
    const usedPts = count > 0 ? outOffsets[count] : 0;
    const f32Out = new Float32Array(wasm.memory.buffer);
    const outXy = f32Out.slice(xyPtr >>> 2, (xyPtr >>> 2) + usedPts * 2);
    return { outXy, outOffsets, count };
  } finally {
    wasm.bv_wasm_reset(mark);
  }
}

export function fitCubicsWasm(
  wasm: BurinWasmExports,
  ptsXy: Float32Array,
  rads: Float32Array,
  nPts: number,
  curveTol: number,
  widthTol: number,
  maxCubics: number,
): { outCubics: Float32Array; count: number } {
  if (!Number.isInteger(nPts) || nPts < 0 || nPts > MAX_PTS_CAP) {
    throw new RangeError(`Invalid nPts: ${nPts}`);
  }
  if (nPts < 2) return { outCubics: new Float32Array(0), count: 0 };
  if (!Number.isInteger(maxCubics) || maxCubics < 1 || maxCubics > MAX_CUBICS_CAP) {
    if (maxCubics < 1) return { outCubics: new Float32Array(0), count: 0 };
    throw new RangeError(`Invalid maxCubics: ${maxCubics}`);
  }
  if (ptsXy.length < nPts * 2 || rads.length < nPts) {
    throw new RangeError("Input polyline buffer shorter than nPts");
  }
  const mark = wasm.bv_wasm_mark();
  try {
    const ptsPtr = wasm.bv_wasm_alloc(nPts * 8) >>> 0;
    const radsPtr = wasm.bv_wasm_alloc(nPts * 4) >>> 0;
    const outPtr = wasm.bv_wasm_alloc(maxCubics * 40) >>> 0;

    const f32In = new Float32Array(wasm.memory.buffer);
    f32In.set(ptsXy.subarray(0, nPts * 2), ptsPtr >>> 2);
    f32In.set(rads.subarray(0, nPts), radsPtr >>> 2);

    const count = wasm.bv_fit_cubics(ptsPtr, radsPtr, nPts, curveTol, widthTol, outPtr, maxCubics);
    const f32Out = new Float32Array(wasm.memory.buffer);
    const outCubics = f32Out.slice(outPtr >>> 2, (outPtr >>> 2) + count * 10);
    return { outCubics, count };
  } finally {
    wasm.bv_wasm_reset(mark);
  }
}

export interface WasmPipelineParams {
  W: number;
  H: number;
  pitch: number;
  flowStrength: number;
  baseAngleDeg: number;
  sigmaGrad: number;
  sigmaTensor: number;
  edgeBoost: number;
  crossEnabled: boolean;
  crossThresh: number;
  crossStrength: number;
  crossPitch: number;
  crossAngleDeg: number;
  autoDetail: number;
  stippleStrength: number;
  gamma: number;
  invertTone: boolean;
  toe: number;
  minRCut: number;
  minLenPri: number;
  minLenCr: number;
  stepPx: number;
  maxPts: number;
  maxStrokes: number;
  curveTol: number;
  widthTol: number;
  guideSegs: Float32Array;
  guideCount: number;
  detailSegs: Float32Array;
  detailCount: number;
  returnFields: boolean;
}

export interface WasmPipelineResult {
  strokes: EngravingStroke[];
  rawPointCount: number;
  unsortedTravelPx: number;
  tx?: Float32Array;
  ty?: Float32Array;
  coh?: Float32Array;
  tone?: Float32Array;
  detail?: Float32Array;
}

function unpackSortedLayerFromFlat(
  layer: StrokeLayer,
  count: number,
  ptsXy: Float32Array,
  ptsBase: number,
  rads: Float32Array,
  radsBase: number,
  ptOff: Int32Array,
  ptOffBase: number,
  cubics: Float32Array,
  cubBase: number,
  cubOff: Int32Array,
  cubOffBase: number,
  order: Int32Array,
  orderBase: number,
  rev: Uint8Array,
  revBase: number,
  dest: EngravingStroke[],
): void {
  const totalPts = ptOff[ptOffBase + count];
  const allPts = new Float64Array(totalPts * 2);
  const allRads = new Float64Array(totalPts);
  let ptCur = 0;

  for (let s = 0; s < count; s++) {
    const idx = order[orderBase + s];
    const isRev = rev[revBase + s] !== 0;
    const p0 = ptOff[ptOffBase + idx];
    const p1 = ptOff[ptOffBase + idx + 1];
    const m = p1 - p0;
    const dstP0 = ptCur * 2;
    if (!isRev) {
      for (let k = 0; k < m; k++) {
        allPts[dstP0 + 2 * k] = ptsXy[ptsBase + 2 * (p0 + k)];
        allPts[dstP0 + 2 * k + 1] = ptsXy[ptsBase + 2 * (p0 + k) + 1];
        allRads[ptCur + k] = rads[radsBase + p0 + k];
      }
    } else {
      for (let k = 0; k < m; k++) {
        const srcK = p1 - 1 - k;
        allPts[dstP0 + 2 * k] = ptsXy[ptsBase + 2 * srcK];
        allPts[dstP0 + 2 * k + 1] = ptsXy[ptsBase + 2 * srcK + 1];
        allRads[ptCur + k] = rads[radsBase + srcK];
      }
    }
    const ptsOut = allPts.subarray(dstP0, dstP0 + m * 2);
    const radsOut = allRads.subarray(ptCur, ptCur + m);
    ptCur += m;

    const c0 = cubOff[cubOffBase + idx];
    const c1 = cubOff[cubOffBase + idx + 1];
    const nc = c1 - c0;
    const cubOut: CubicSegment[] = new Array(nc);
    if (!isRev) {
      for (let k = 0; k < nc; k++) {
        const o = cubBase + (c0 + k) * 10;
        cubOut[k] = {
          p0: [cubics[o + 0], cubics[o + 1]],
          p1: [cubics[o + 2], cubics[o + 3]],
          p2: [cubics[o + 4], cubics[o + 5]],
          p3: [cubics[o + 6], cubics[o + 7]],
          r0: cubics[o + 8],
          r3: cubics[o + 9],
        };
      }
    } else {
      for (let k = 0; k < nc; k++) {
        const o = cubBase + (c1 - 1 - k) * 10;
        cubOut[k] = {
          p0: [cubics[o + 6], cubics[o + 7]],
          p1: [cubics[o + 4], cubics[o + 5]],
          p2: [cubics[o + 2], cubics[o + 3]],
          p3: [cubics[o + 0], cubics[o + 1]],
          r0: cubics[o + 9],
          r3: cubics[o + 8],
        };
      }
    }

    dest.push({ layer, points: ptsOut, radii: radsOut, cubics: cubOut });
  }
}

/** Zero-copy WASM-resident engraving pipeline: keeps fields & raw streamlines on the WASM linear heap. */
export function engravePipelineWasm(
  wasm: BurinWasmExports,
  gray: Uint8Array,
  p: WasmPipelineParams,
): WasmPipelineResult {
  const { W, H } = p;
  if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0 || W * H > BV_MAX_PIXELS) {
    throw new RangeError(`Invalid dimensions: ${W}x${H}`);
  }
  const N = W * H;
  if (!gray || gray.length < N) {
    throw new RangeError(`gray length ${gray?.length ?? 0} < ${N}`);
  }
  if (!Number.isInteger(p.maxPts) || p.maxPts < 64 || p.maxPts > MAX_PTS_CAP) {
    throw new RangeError(`Invalid maxPts: ${p.maxPts}`);
  }
  if (!Number.isInteger(p.maxStrokes) || p.maxStrokes < 4 || p.maxStrokes > MAX_STROKES_CAP) {
    throw new RangeError(`Invalid maxStrokes: ${p.maxStrokes}`);
  }
  if (!Number.isInteger(p.guideCount) || p.guideCount < 0) {
    throw new RangeError(`Invalid guideCount: ${p.guideCount}`);
  }
  const guideCount = Math.min(16384, p.guideCount);
  if (guideCount > 0 && (!p.guideSegs || p.guideSegs.length < guideCount * 6)) {
    throw new RangeError(`guideSegs length ${p.guideSegs?.length ?? 0} < ${guideCount * 6}`);
  }
  if (!Number.isInteger(p.detailCount) || p.detailCount < 0) {
    throw new RangeError(`Invalid detailCount: ${p.detailCount}`);
  }
  const detailCount = Math.min(16384, p.detailCount);
  if (detailCount > 0 && (!p.detailSegs || p.detailSegs.length < detailCount * 6)) {
    throw new RangeError(`detailSegs length ${p.detailSegs?.length ?? 0} < ${detailCount * 6}`);
  }
  const mark = wasm.bv_wasm_mark();
  try {
    const grayPtr = wasm.bv_wasm_alloc(N) >>> 0;
    const txPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const tyPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const cohPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
    const tonePtr = wasm.bv_wasm_alloc(N * 4) >>> 0;

    new Uint8Array(wasm.memory.buffer, grayPtr, N).set(gray.subarray(0, N));
    wasm.bv_compute_etf(
      grayPtr,
      W,
      H,
      p.sigmaGrad,
      p.sigmaTensor,
      p.flowStrength,
      p.baseAngleDeg,
      p.edgeBoost,
      txPtr,
      tyPtr,
      cohPtr,
      tonePtr,
    );

    if (guideCount > 0) {
      const gMark = wasm.bv_wasm_mark();
      const segsPtr = wasm.bv_wasm_alloc(guideCount * 24) >>> 0;
      new Float32Array(wasm.memory.buffer).set(p.guideSegs.subarray(0, guideCount * 6), segsPtr >>> 2);
      wasm.bv_apply_flow_guides(txPtr, tyPtr, cohPtr, W, H, segsPtr, guideCount);
      wasm.bv_wasm_reset(gMark);
    }

    const useDetail = p.autoDetail > 0.001 || detailCount > 0;
    let detailPtr = 0;
    if (useDetail) {
      detailPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
      const dMark = wasm.bv_wasm_mark();
      let dSegsPtr = 0;
      if (detailCount > 0) {
        dSegsPtr = wasm.bv_wasm_alloc(detailCount * 24) >>> 0;
        new Float32Array(wasm.memory.buffer).set(p.detailSegs.subarray(0, detailCount * 6), dSegsPtr >>> 2);
      }
      wasm.bv_compute_detail_map(grayPtr, W, H, p.autoDetail, dSegsPtr, detailCount, detailPtr);
      wasm.bv_wasm_reset(dMark);
    }

    if (p.invertTone) {
      const f32Mem = new Float32Array(wasm.memory.buffer);
      const tBase = tonePtr >>> 2;
      for (let i = 0; i < N; i++) {
        f32Mem[tBase + i] = Math.fround(1.0 - f32Mem[tBase + i]);
      }
    }

    const strokes: EngravingStroke[] = [];
    let rawPointCount = 0;
    let unsortedTravelPx = 0.0;
    let prevEndX = 0.0;
    let prevEndY = 0.0;
    let hasPrevStroke = false;

    /* Trace crosshatch first (when enabled) so primary modulation knows exact crosshatch presence. */
    let crXyPtr = 0;
    let crOffPtr = 0;
    let nCr = 0;
    let totalCrPts = 0;
    if (p.crossEnabled) {
      const crTraceMark = wasm.bv_wasm_mark();
      const tmpCrXy = wasm.bv_wasm_alloc(p.maxPts * 8) >>> 0;
      const tmpCrOff = wasm.bv_wasm_alloc((p.maxStrokes + 1) * 4) >>> 0;
      nCr = wasm.bv_trace_streamlines(
        txPtr,
        tyPtr,
        tonePtr,
        detailPtr,
        W,
        H,
        p.crossPitch,
        0.60,
        p.stepPx,
        Math.max(4.0, p.crossPitch * 1.0),
        p.crossThresh,
        p.crossAngleDeg,
        p.maxPts,
        p.maxStrokes,
        tmpCrXy,
        tmpCrOff,
      );
      if (nCr > 0) {
        totalCrPts = new Int32Array(wasm.memory.buffer)[(tmpCrOff >>> 2) + nCr];
        rawPointCount += totalCrPts;
        if (totalCrPts >= 3) {
          /* Compact crosshatch into tightly sized buffers before freeing scratch arena */
          const savedXy = new Float32Array(wasm.memory.buffer).slice(tmpCrXy >>> 2, (tmpCrXy >>> 2) + totalCrPts * 2);
          const savedOff = new Int32Array(wasm.memory.buffer).slice(tmpCrOff >>> 2, (tmpCrOff >>> 2) + nCr + 1);
          wasm.bv_wasm_reset(crTraceMark);
          crXyPtr = wasm.bv_wasm_alloc(totalCrPts * 8) >>> 0;
          crOffPtr = wasm.bv_wasm_alloc((nCr + 1) * 4) >>> 0;
          new Float32Array(wasm.memory.buffer).set(savedXy, crXyPtr >>> 2);
          new Int32Array(wasm.memory.buffer).set(savedOff, crOffPtr >>> 2);
        } else {
          nCr = 0;
          wasm.bv_wasm_reset(crTraceMark);
        }
      } else {
        wasm.bv_wasm_reset(crTraceMark);
      }
    }

    const modulateAndSortLayer = (
      layer: StrokeLayer,
      rawXyPtr: number,
      rawOffPtr: number,
      nRaw: number,
      totalRawPts: number,
      layerPitch: number,
      stippleStr: number,
      minLenOut: number,
      auxCrXyPtr: number,
      auxCrOffPtr: number,
      auxNCr: number,
    ) => {
      if (nRaw <= 0 || totalRawPts < 3) return;
      const modMark = wasm.bv_wasm_mark();
      try {
        const maxOutPts = Math.min(MAX_PTS_CAP, Math.max(1024, totalRawPts * 2 + nRaw * 4 + 1024));
        const maxOutCubs = Math.min(MAX_CUBICS_CAP, Math.max(1024, totalRawPts + nRaw * 2 + 1024));
        const maxOutStrokes = Math.min(MAX_STROKES_CAP, Math.max(256, Math.trunc(totalRawPts / 2) + nRaw + 256));

        const outPtsPtr = wasm.bv_wasm_alloc(maxOutPts * 8) >>> 0;
        const outRadsPtr = wasm.bv_wasm_alloc(maxOutPts * 4) >>> 0;
        const outPtOffPtr = wasm.bv_wasm_alloc((maxOutStrokes + 1) * 4) >>> 0;
        const outCubPtr = wasm.bv_wasm_alloc(maxOutCubs * 40) >>> 0;
        const outCubOffPtr = wasm.bv_wasm_alloc((maxOutStrokes + 1) * 4) >>> 0;

        const nOut = wasm.bv_modulate_and_fit(
          rawXyPtr,
          rawOffPtr,
          nRaw,
          auxCrXyPtr,
          auxCrOffPtr,
          auxNCr,
          p.crossPitch,
          tonePtr,
          detailPtr,
          W,
          H,
          layerPitch,
          p.pitch,
          layer === "crosshatch" ? 1 : 0,
          p.crossEnabled ? 1 : 0,
          p.crossThresh,
          p.crossStrength,
          p.gamma,
          stippleStr,
          p.toe,
          p.minRCut,
          minLenOut,
          p.curveTol,
          p.widthTol,
          maxOutPts,
          maxOutCubs,
          maxOutStrokes,
          outPtsPtr,
          outRadsPtr,
          outPtOffPtr,
          outCubPtr,
          outCubOffPtr,
        );
        if (nOut <= 0) return;

        const startXyPtr = wasm.bv_wasm_alloc(nOut * 8) >>> 0;
        const endXyPtr = wasm.bv_wasm_alloc(nOut * 8) >>> 0;
        const orderPtr = wasm.bv_wasm_alloc(nOut * 4) >>> 0;
        const revPtr = wasm.bv_wasm_alloc(nOut) >>> 0;

        const f32Mem = new Float32Array(wasm.memory.buffer);
        const i32Mem = new Int32Array(wasm.memory.buffer);
        const ptsBase = outPtsPtr >>> 2;
        const ptOffBase = outPtOffPtr >>> 2;
        const sBase = startXyPtr >>> 2;
        const eBase = endXyPtr >>> 2;
        for (let i = 0; i < nOut; i++) {
          const a = i32Mem[ptOffBase + i];
          const b = i32Mem[ptOffBase + i + 1] - 1;
          const sx = f32Mem[ptsBase + 2 * a];
          const sy = f32Mem[ptsBase + 2 * a + 1];
          const ex = f32Mem[ptsBase + 2 * b];
          const ey = f32Mem[ptsBase + 2 * b + 1];
          f32Mem[sBase + 2 * i] = sx;
          f32Mem[sBase + 2 * i + 1] = sy;
          f32Mem[eBase + 2 * i] = ex;
          f32Mem[eBase + 2 * i + 1] = ey;
          if (hasPrevStroke) {
            unsortedTravelPx += Math.hypot(sx - prevEndX, sy - prevEndY);
          }
          prevEndX = ex;
          prevEndY = ey;
          hasPrevStroke = true;
        }

        wasm.bv_sort_strokes_tsp(startXyPtr, endXyPtr, nOut, orderPtr, revPtr);

        const f32Final = new Float32Array(wasm.memory.buffer);
        const i32Final = new Int32Array(wasm.memory.buffer);
        const u8Final = new Uint8Array(wasm.memory.buffer);
        unpackSortedLayerFromFlat(
          layer,
          nOut,
          f32Final,
          outPtsPtr >>> 2,
          f32Final,
          outRadsPtr >>> 2,
          i32Final,
          outPtOffPtr >>> 2,
          f32Final,
          outCubPtr >>> 2,
          i32Final,
          outCubOffPtr >>> 2,
          i32Final,
          orderPtr >>> 2,
          u8Final,
          revPtr,
          strokes,
        );
      } finally {
        wasm.bv_wasm_reset(modMark);
      }
    };

    /* Primary layer: trace, modulate with exact crosshatch presence, TSP-sort, unpack, release scratch */
    {
      const priMark = wasm.bv_wasm_mark();
      try {
        const priXyPtr = wasm.bv_wasm_alloc(p.maxPts * 8) >>> 0;
        const priOffPtr = wasm.bv_wasm_alloc((p.maxStrokes + 1) * 4) >>> 0;
        const nPri = wasm.bv_trace_streamlines(
          txPtr,
          tyPtr,
          tonePtr,
          detailPtr,
          W,
          H,
          p.pitch,
          0.60,
          p.stepPx,
          Math.max(4.0, p.pitch * 1.1),
          0.0,
          0.0,
          p.maxPts,
          p.maxStrokes,
          priXyPtr,
          priOffPtr,
        );
        if (nPri > 0) {
          const totalPriPts = new Int32Array(wasm.memory.buffer)[(priOffPtr >>> 2) + nPri];
          rawPointCount += totalPriPts;
          modulateAndSortLayer(
            "primary",
            priXyPtr,
            priOffPtr,
            nPri,
            totalPriPts,
            p.pitch,
            p.stippleStrength,
            p.minLenPri,
            crXyPtr,
            crOffPtr,
            nCr,
          );
        }
      } finally {
        wasm.bv_wasm_reset(priMark);
      }
    }

    if (nCr > 0) {
      modulateAndSortLayer(
        "crosshatch",
        crXyPtr,
        crOffPtr,
        nCr,
        totalCrPts,
        p.crossPitch,
        0.0,
        p.minLenCr,
        0,
        0,
        0,
      );
    }

    if (p.returnFields) {
      const f32Out = new Float32Array(wasm.memory.buffer);
      const tx = f32Out.slice(txPtr >>> 2, (txPtr >>> 2) + N);
      const ty = f32Out.slice(tyPtr >>> 2, (tyPtr >>> 2) + N);
      const coh = f32Out.slice(cohPtr >>> 2, (cohPtr >>> 2) + N);
      const tone = f32Out.slice(tonePtr >>> 2, (tonePtr >>> 2) + N);
      const detail = detailPtr ? f32Out.slice(detailPtr >>> 2, (detailPtr >>> 2) + N) : undefined;
      return { strokes, rawPointCount, unsortedTravelPx, tx, ty, coh, tone, detail };
    }
    return { strokes, rawPointCount, unsortedTravelPx };
  } finally {
    wasm.bv_wasm_reset(mark);
  }
}
