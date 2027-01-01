import { applyFlowGuidesTs, BV_MAX_PIXELS, computeDetailMapTs, computeEtfTs, modulateAndFitTs, sortStrokesTspTs, traceStreamlinesTs, } from "./pixel.js";
import { engravePipelineWasm, getLoadedBurinWasm } from "./wasm.js";
function clamp(x, lo, hi) {
    return x < lo ? lo : x > hi ? hi : x;
}
function cleanFloat(val, def, lo, hi) {
    if (val === undefined || !Number.isFinite(val))
        return def;
    return clamp(val, lo, hi);
}
function penUpTravel(strokes) {
    if (strokes.length < 2)
        return 0.0;
    let tot = 0.0;
    for (let i = 0; i < strokes.length - 1; i++) {
        const a = strokes[i].points;
        const b = strokes[i + 1].points;
        const endIdx = a.length - 2;
        tot += Math.hypot(b[0] - a[endIdx], b[1] - a[endIdx + 1]);
    }
    return tot;
}
function unpackSortedLayerTs(layer, count, outPtsXy, outRads, outPtOff, outCubics, outCubOff, dest) {
    const startXy = new Float32Array(count * 2);
    const endXy = new Float32Array(count * 2);
    let layerTravel = 0.0;
    for (let i = 0; i < count; i++) {
        const a = outPtOff[i];
        const b = outPtOff[i + 1] - 1;
        const sx = outPtsXy[2 * a];
        const sy = outPtsXy[2 * a + 1];
        const ex = outPtsXy[2 * b];
        const ey = outPtsXy[2 * b + 1];
        startXy[2 * i] = sx;
        startXy[2 * i + 1] = sy;
        endXy[2 * i] = ex;
        endXy[2 * i + 1] = ey;
        if (i > 0) {
            layerTravel += Math.hypot(sx - endXy[2 * (i - 1)], sy - endXy[2 * (i - 1) + 1]);
        }
    }
    const { order, rev } = sortStrokesTspTs(startXy, endXy, count);
    for (let s = 0; s < count; s++) {
        const idx = order[s];
        const isRev = rev[s] !== 0;
        const p0 = outPtOff[idx];
        const p1 = outPtOff[idx + 1];
        const m = p1 - p0;
        const ptsOut = new Float64Array(m * 2);
        const radsOut = new Float64Array(m);
        if (!isRev) {
            for (let k = 0; k < m; k++) {
                ptsOut[2 * k] = outPtsXy[2 * (p0 + k)];
                ptsOut[2 * k + 1] = outPtsXy[2 * (p0 + k) + 1];
                radsOut[k] = outRads[p0 + k];
            }
        }
        else {
            for (let k = 0; k < m; k++) {
                const srcK = p1 - 1 - k;
                ptsOut[2 * k] = outPtsXy[2 * srcK];
                ptsOut[2 * k + 1] = outPtsXy[2 * srcK + 1];
                radsOut[k] = outRads[srcK];
            }
        }
        const c0 = outCubOff[idx];
        const c1 = outCubOff[idx + 1];
        const nc = c1 - c0;
        const cubOut = new Array(nc);
        if (!isRev) {
            for (let k = 0; k < nc; k++) {
                const o = (c0 + k) * 10;
                cubOut[k] = {
                    p0: [outCubics[o + 0], outCubics[o + 1]],
                    p1: [outCubics[o + 2], outCubics[o + 3]],
                    p2: [outCubics[o + 4], outCubics[o + 5]],
                    p3: [outCubics[o + 6], outCubics[o + 7]],
                    r0: outCubics[o + 8],
                    r3: outCubics[o + 9],
                };
            }
        }
        else {
            for (let k = 0; k < nc; k++) {
                const o = (c1 - 1 - k) * 10;
                cubOut[k] = {
                    p0: [outCubics[o + 6], outCubics[o + 7]],
                    p1: [outCubics[o + 4], outCubics[o + 5]],
                    p2: [outCubics[o + 2], outCubics[o + 3]],
                    p3: [outCubics[o + 0], outCubics[o + 1]],
                    r0: outCubics[o + 9],
                    r3: outCubics[o + 8],
                };
            }
        }
        dest.push({ layer, points: ptsOut, radii: radsOut, cubics: cubOut });
    }
    return {
        startX: startXy[0],
        startY: startXy[1],
        endX: endXy[2 * (count - 1)],
        endY: endXy[2 * (count - 1) + 1],
        layerTravel,
    };
}
function packBrushSegments(brushes, defaultRad, defaultStr, allowSinglePoint) {
    if (!brushes || brushes.length === 0)
        return { segs: new Float32Array(0), count: 0 };
    const tmp = [];
    let count = 0;
    for (const g of brushes) {
        if (!g || !Array.isArray(g.points) || g.points.length === 0)
            continue;
        const rad = cleanFloat(g.radiusPx, defaultRad, 4.0, 512.0);
        const strength = cleanFloat(g.strength, defaultStr, 0.0, 1.0);
        if (strength <= 0.0)
            continue;
        if (g.points.length === 1) {
            if (allowSinglePoint) {
                const ax = Number(g.points[0][0]);
                const ay = Number(g.points[0][1]);
                if (Number.isFinite(ax) && Number.isFinite(ay)) {
                    tmp.push(ax, ay, ax, ay, rad, strength);
                    count++;
                }
            }
            continue;
        }
        for (let i = 0; i < g.points.length - 1; i++) {
            const a = g.points[i];
            const b = g.points[i + 1];
            if (!a || !b)
                continue;
            const ax = Number(a[0]);
            const ay = Number(a[1]);
            const bx = Number(b[0]);
            const by = Number(b[1]);
            if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by))
                continue;
            if (!allowSinglePoint && (bx - ax) * (bx - ax) + (by - ay) * (by - ay) < 0.25)
                continue;
            tmp.push(ax, ay, bx, by, rad, strength);
            count++;
            if (count >= 16384)
                return { segs: new Float32Array(tmp), count };
        }
    }
    return { segs: new Float32Array(tmp), count };
}
export function engraveImage(gray, width, height, options = {}) {
    const pitchRaw = cleanFloat(options.pitchPx, 6.0, 2.0, 40.0);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
        return {
            width: Math.max(0, Math.trunc(width) || 0),
            height: Math.max(0, Math.trunc(height) || 0),
            pitchPx: pitchRaw,
            strokes: [],
            rawPointCount: 0,
            unsortedTravelPx: 0,
            sortedTravelPx: 0,
        };
    }
    if (width * height > BV_MAX_PIXELS) {
        throw new RangeError(`Image size ${width}x${height} exceeds maximum ${BV_MAX_PIXELS} pixels`);
    }
    if (gray.length < width * height) {
        throw new RangeError(`Expected grayscale buffer of at least ${width * height} bytes, got ${gray.length}`);
    }
    if (width < 8 || height < 8) {
        return {
            width,
            height,
            pitchPx: pitchRaw,
            strokes: [],
            rawPointCount: 0,
            unsortedTravelPx: 0,
            sortedTravelPx: 0,
        };
    }
    const pitch = cleanFloat(options.pitchPx, 6.0, 2.0, 40.0);
    const flowStrength = cleanFloat(options.flowStrength, 0.88, 0.0, 1.0);
    const baseAngleDeg = cleanFloat(options.baseAngleDeg, -22.0, -3600.0, 3600.0);
    const sigmaGrad = cleanFloat(options.sigmaGrad, 1.4, 0.3, 24.0);
    const sigmaTensor = cleanFloat(options.sigmaTensor, 3.2, 0.5, 32.0);
    const edgeBoost = cleanFloat(options.edgeBoost, 0.14, 0.0, 2.0);
    const crossHatch = options.crossHatch ?? true;
    const crossThresh = cleanFloat(options.crossThresh, 0.50, 0.05, 0.98);
    const crossStrength = cleanFloat(options.crossStrength, 0.72, 0.0, 1.0);
    const crossPitchRatio = cleanFloat(options.crossPitchRatio, 1.22, 0.85, 4.0);
    const crossAngleDeg = cleanFloat(options.crossAngleDeg, 62.0, 25.0, 155.0);
    const autoDetail = cleanFloat(options.autoDetail, 0.55, 0.0, 1.0);
    const stippleStrength = cleanFloat(options.stippleStrength, 0.0, 0.0, 1.0);
    const gamma = cleanFloat(options.gamma, 1.0, 0.2, 4.0);
    const invertTone = Boolean(options.invertTone);
    const curveTol = cleanFloat(options.curveTol, 0.65, 0.05, 10.0);
    const defWtol = Math.min(0.26, Math.max(0.15, pitch * 0.050));
    const widthTol = cleanFloat(options.widthTol, defWtol, 0.02, 10.0);
    const returnFields = options.returnFields ?? false;
    const backend = options.backend ?? "auto";
    const wasmLoaded = getLoadedBurinWasm();
    if (backend === "wasm" && !wasmLoaded) {
        throw new Error("WASM backend requested before loadBurinWasm() completed");
    }
    const wasm = backend === "ts" ? null : wasmLoaded;
    const { segs: guideSegs, count: guideCount } = packBrushSegments(options.flowGuides, 48.0, 0.92, false);
    const { segs: detailSegs, count: detailCount } = packBrushSegments(options.detailBrushes, 42.0, 1.0, true);
    const stepPx = clamp(pitch * 0.42, 1.45, 2.5);
    const maxPts = Math.min(1_500_000, Math.max(65536, Math.trunc(((width * height) / Math.max(1.0, pitch * stepPx)) * 4.5)));
    const maxStrokes = Math.min(65536, Math.max(2048, Math.trunc(((width * height) / Math.max(1.0, pitch * pitch)) * 1.6)));
    const crossEnabled = crossHatch && crossStrength > 0.02;
    const crossPitch = Math.min(128.0, pitch * Math.max(0.85, crossPitchRatio));
    const minRCut = Math.max(0.10, pitch * 0.024);
    const minLenPri = stippleStrength > 0.05 ? Math.max(2.4, pitch * 0.62) : Math.max(6.0, pitch * 1.65);
    const minLenCr = Math.max(5.5, pitch * 1.45);
    const toe = invertTone ? 0.135 : 0.025;
    if (wasm) {
        const resW = engravePipelineWasm(wasm, gray, {
            W: width,
            H: height,
            pitch,
            flowStrength,
            baseAngleDeg,
            sigmaGrad,
            sigmaTensor,
            edgeBoost,
            crossEnabled,
            crossThresh,
            crossStrength,
            crossPitch,
            crossAngleDeg,
            autoDetail,
            stippleStrength,
            gamma,
            invertTone,
            toe,
            minRCut,
            minLenPri,
            minLenCr,
            stepPx,
            maxPts,
            maxStrokes,
            curveTol,
            widthTol,
            guideSegs,
            guideCount,
            detailSegs,
            detailCount,
            returnFields,
        });
        const sortedTravelPx = penUpTravel(resW.strokes);
        return {
            width,
            height,
            pitchPx: pitch,
            strokes: resW.strokes,
            rawPointCount: resW.rawPointCount,
            unsortedTravelPx: resW.unsortedTravelPx,
            sortedTravelPx,
            ...(returnFields
                ? {
                    tx: resW.tx,
                    ty: resW.ty,
                    coh: resW.coh,
                    tone: resW.tone,
                    ...(resW.detail ? { detail: resW.detail } : {}),
                }
                : {}),
        };
    }
    const { tx, ty, coh, tone } = computeEtfTs(gray, width, height, sigmaGrad, sigmaTensor, flowStrength, baseAngleDeg, edgeBoost);
    if (guideCount > 0) {
        applyFlowGuidesTs(tx, ty, coh, width, height, guideSegs, guideCount);
    }
    let detail = null;
    if (autoDetail > 0.001 || detailCount > 0) {
        detail = computeDetailMapTs(gray, width, height, autoDetail, detailCount > 0 ? detailSegs : null, detailCount);
    }
    if (invertTone) {
        const N = width * height;
        for (let i = 0; i < N; i++)
            tone[i] = Math.fround(1.0 - tone[i]);
    }
    const strokes = [];
    let rawPointCount = 0;
    let unsortedTravelPx = 0.0;
    let prevEndX = 0.0;
    let prevEndY = 0.0;
    let hasPrev = false;
    const cr = crossEnabled
        ? traceStreamlinesTs(tx, ty, tone, detail, width, height, crossPitch, 0.60, stepPx, Math.max(4.0, crossPitch * 1.0), crossThresh, crossAngleDeg, maxPts, maxStrokes)
        : null;
    if (cr && cr.count > 0)
        rawPointCount += cr.outOffsets[cr.count];
    const pri = traceStreamlinesTs(tx, ty, tone, detail, width, height, pitch, 0.60, stepPx, Math.max(4.0, pitch * 1.1), 0.0, 0.0, maxPts, maxStrokes);
    if (pri.count > 0) {
        const totalRaw = pri.outOffsets[pri.count];
        rawPointCount += totalRaw;
        if (totalRaw >= 3) {
            const maxOutPts = Math.min(16_777_216, Math.max(1024, totalRaw * 2 + pri.count * 4 + 1024));
            const maxOutCubs = Math.min(4_194_304, Math.max(1024, totalRaw + pri.count * 2 + 1024));
            const maxOutStrokes = Math.min(4_194_304, Math.max(256, Math.trunc(totalRaw / 2) + pri.count + 256));
            const mPri = modulateAndFitTs(pri.outXy, pri.outOffsets, pri.count, cr && cr.count > 0 ? cr.outXy : null, cr && cr.count > 0 ? cr.outOffsets : null, cr ? cr.count : 0, crossPitch, tone, detail, width, height, pitch, pitch, false, crossEnabled, crossThresh, crossStrength, gamma, stippleStrength, toe, minRCut, minLenPri, curveTol, widthTol, maxOutPts, maxOutCubs, maxOutStrokes);
            if (mPri.count > 0) {
                const info = unpackSortedLayerTs("primary", mPri.count, mPri.outPtsXy, mPri.outRads, mPri.outPtOff, mPri.outCubics, mPri.outCubOff, strokes);
                unsortedTravelPx += info.layerTravel;
                prevEndX = info.endX;
                prevEndY = info.endY;
                hasPrev = true;
            }
        }
    }
    if (cr && cr.count > 0) {
        const totalRaw = cr.outOffsets[cr.count];
        if (totalRaw >= 3) {
            const maxOutPts = Math.min(16_777_216, Math.max(1024, totalRaw * 2 + cr.count * 4 + 1024));
            const maxOutCubs = Math.min(4_194_304, Math.max(1024, totalRaw + cr.count * 2 + 1024));
            const maxOutStrokes = Math.min(4_194_304, Math.max(256, Math.trunc(totalRaw / 2) + cr.count + 256));
            const mCr = modulateAndFitTs(cr.outXy, cr.outOffsets, cr.count, null, null, 0, crossPitch, tone, detail, width, height, crossPitch, pitch, true, true, crossThresh, crossStrength, gamma, 0.0, toe, minRCut, minLenCr, curveTol, widthTol, maxOutPts, maxOutCubs, maxOutStrokes);
            if (mCr.count > 0) {
                const info = unpackSortedLayerTs("crosshatch", mCr.count, mCr.outPtsXy, mCr.outRads, mCr.outPtOff, mCr.outCubics, mCr.outCubOff, strokes);
                if (hasPrev) {
                    unsortedTravelPx += Math.hypot(info.startX - prevEndX, info.startY - prevEndY);
                }
                unsortedTravelPx += info.layerTravel;
            }
        }
    }
    const sortedTravelPx = penUpTravel(strokes);
    return {
        width,
        height,
        pitchPx: pitch,
        strokes,
        rawPointCount,
        unsortedTravelPx,
        sortedTravelPx,
        ...(returnFields ? { tx, ty, coh, tone, ...(detail ? { detail } : {}) } : {}),
    };
}
