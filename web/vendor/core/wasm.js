import { BV_MAX_PIXELS } from "./pixel.js";
const MAX_PTS_CAP = 16_777_216;
const MAX_STROKES_CAP = 4_194_304;
const MAX_CUBICS_CAP = 4_194_304;
let cachedWasm = null;
let cachedWasmBytes = 0;
function validateExports(ex) {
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
    ];
    for (const name of required) {
        if (!(name in ex))
            throw new Error(`burin-vec WASM missing export: ${name}`);
    }
    return ex;
}
export async function loadBurinWasm(bytes) {
    if (cachedWasm && !bytes)
        return cachedWasm;
    let buf;
    if (bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes)) {
        buf = bytes;
    }
    else {
        const url = bytes ? new URL(String(bytes)) : new URL("./burin_vec_accel.wasm", import.meta.url);
        const proc = globalThis.process;
        if (url.protocol === "file:" && proc?.versions?.node) {
            const modName = "node:fs/promises";
            const fs = (await import(/* @vite-ignore */ modName));
            buf = await fs.readFile(url);
        }
        else {
            const resp = await fetch(url);
            if (!resp.ok)
                throw new Error(`Failed to fetch burin-vec WASM (${resp.status})`);
            buf = await resp.arrayBuffer();
        }
    }
    const byteLen = buf instanceof ArrayBuffer ? buf.byteLength : buf.byteLength;
    const res = (await WebAssembly.instantiate(buf, {}));
    const instance = "instance" in res ? res.instance : res;
    const ex = validateExports(instance.exports);
    if (!bytes) {
        cachedWasm = ex;
        cachedWasmBytes = byteLen;
    }
    return ex;
}
export function getLoadedBurinWasm() {
    return cachedWasm;
}
export function getLoadedWasmByteLength() {
    return cachedWasmBytes;
}
export function computeEtfWasm(wasm, gray, W, H, sigmaGrad, sigmaTensor, flowStrength, baseAngleDeg, edgeBoost) {
    if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0 || W * H > BV_MAX_PIXELS) {
        throw new RangeError(`Invalid dimensions: ${W}x${H}`);
    }
    const N = W * H;
    if (gray.length < N)
        throw new RangeError(`gray length ${gray.length} < ${N}`);
    const mark = wasm.bv_wasm_mark();
    try {
        const grayPtr = wasm.bv_wasm_alloc(N) >>> 0;
        const txPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
        const tyPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
        const cohPtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
        const tonePtr = wasm.bv_wasm_alloc(N * 4) >>> 0;
        new Uint8Array(wasm.memory.buffer, grayPtr, N).set(gray.subarray(0, N));
        wasm.bv_compute_etf(grayPtr, W, H, sigmaGrad, sigmaTensor, flowStrength, baseAngleDeg, edgeBoost, txPtr, tyPtr, cohPtr, tonePtr);
        const f32Mem = new Float32Array(wasm.memory.buffer);
        const tx = f32Mem.slice(txPtr >>> 2, (txPtr >>> 2) + N);
        const ty = f32Mem.slice(tyPtr >>> 2, (tyPtr >>> 2) + N);
        const coh = f32Mem.slice(cohPtr >>> 2, (cohPtr >>> 2) + N);
        const tone = f32Mem.slice(tonePtr >>> 2, (tonePtr >>> 2) + N);
        return { tx, ty, coh, tone };
    }
    finally {
        wasm.bv_wasm_reset(mark);
    }
}
export function applyFlowGuidesWasm(wasm, tx, ty, coh, W, H, segs, nSegs) {
    if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0 || W * H > BV_MAX_PIXELS) {
        throw new RangeError(`Invalid dimensions: ${W}x${H}`);
    }
    if (!Number.isInteger(nSegs) || nSegs < 0) {
        throw new RangeError(`Invalid nSegs: ${nSegs}`);
    }
    if (nSegs === 0)
        return;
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
    }
    finally {
        wasm.bv_wasm_reset(mark);
    }
}
export function computeDetailMapWasm(wasm, gray, W, H, autoStrength, brushSegs, nBrushSegs) {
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
    }
    finally {
        wasm.bv_wasm_reset(mark);
    }
}
export function traceStreamlinesWasm(wasm, tx, ty, tone, detail, W, H, pitchPx, dTestRatio, stepPx, minLenPx, darkGate, angleOffsetDeg, maxPts, maxStrokes) {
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
        if (detail)
            f32In.set(detail.subarray(0, N), detailPtr >>> 2);
        const count = wasm.bv_trace_streamlines(txPtr, tyPtr, tonePtr, detailPtr, W, H, pitchPx, dTestRatio, stepPx, minLenPx, darkGate, angleOffsetDeg, maxPts, maxStrokes, xyPtr, offPtr);
        const i32Out = new Int32Array(wasm.memory.buffer);
        const outOffsets = i32Out.slice(offPtr >>> 2, (offPtr >>> 2) + count + 1);
        const usedPts = count > 0 ? outOffsets[count] : 0;
        const f32Out = new Float32Array(wasm.memory.buffer);
        const outXy = f32Out.slice(xyPtr >>> 2, (xyPtr >>> 2) + usedPts * 2);
        return { outXy, outOffsets, count };
    }
    finally {
        wasm.bv_wasm_reset(mark);
    }
}
export function fitCubicsWasm(wasm, ptsXy, rads, nPts, curveTol, widthTol, maxCubics) {
    if (!Number.isInteger(nPts) || nPts < 0 || nPts > MAX_PTS_CAP) {
        throw new RangeError(`Invalid nPts: ${nPts}`);
    }
    if (nPts < 2)
        return { outCubics: new Float32Array(0), count: 0 };
    if (!Number.isInteger(maxCubics) || maxCubics < 1 || maxCubics > MAX_CUBICS_CAP) {
        if (maxCubics < 1)
            return { outCubics: new Float32Array(0), count: 0 };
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
    }
    finally {
        wasm.bv_wasm_reset(mark);
    }
}
