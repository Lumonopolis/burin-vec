import { applyFlowGuidesTs, BV_MAX_PIXELS, computeDetailMapTs, computeEtfTs, fitCubicsTs, traceStreamlinesTs } from "./pixel.js";
import { applyFlowGuidesWasm, computeDetailMapWasm, computeEtfWasm, fitCubicsWasm, getLoadedBurinWasm, traceStreamlinesWasm, } from "./wasm.js";
function clamp(x, lo, hi) {
    return x < lo ? lo : x > hi ? hi : x;
}
function cleanFloat(val, def, lo, hi) {
    if (val === undefined || !Number.isFinite(val))
        return def;
    return clamp(val, lo, hi);
}
function sampleBilinearArr(arr, W, H, pts, count) {
    const out = new Float64Array(count);
    const maxX = Math.max(0.0, W - 1.001);
    const maxY = Math.max(0.0, H - 1.001);
    for (let i = 0; i < count; i++) {
        const x = clamp(pts[2 * i], 0.0, maxX);
        const y = clamp(pts[2 * i + 1], 0.0, maxY);
        const ix = Math.floor(x) | 0;
        const iy = Math.floor(y) | 0;
        const ix1 = ix + 1 < W ? ix + 1 : W - 1;
        const iy1 = iy + 1 < H ? iy + 1 : H - 1;
        const fx = x - ix;
        const fy = y - iy;
        const r0 = iy * W;
        const r1 = iy1 * W;
        const v00 = arr[r0 + ix];
        const v10 = arr[r0 + ix1];
        const v01 = arr[r1 + ix];
        const v11 = arr[r1 + ix1];
        out[i] = (v00 + fx * (v10 - v00)) * (1.0 - fy) + (v01 + fx * (v11 - v01)) * fy;
    }
    return out;
}
function fitCubicChain(pts, rads, curveTol, widthTol, wasm) {
    const m = rads.length;
    if (m < 2)
        return [];
    const ptsF = new Float32Array(m * 2);
    const radF = new Float32Array(m);
    for (let i = 0; i < m; i++) {
        ptsF[2 * i] = pts[2 * i];
        ptsF[2 * i + 1] = pts[2 * i + 1];
        radF[i] = rads[i];
    }
    const maxC = Math.max(16, m);
    const { outCubics, count } = wasm
        ? fitCubicsWasm(wasm, ptsF, radF, m, curveTol, widthTol, maxC)
        : fitCubicsTs(ptsF, radF, m, curveTol, widthTol, maxC);
    const cubics = new Array(count);
    for (let k = 0; k < count; k++) {
        const o = k * 10;
        cubics[k] = {
            p0: [outCubics[o + 0], outCubics[o + 1]],
            p1: [outCubics[o + 2], outCubics[o + 3]],
            p2: [outCubics[o + 4], outCubics[o + 5]],
            p3: [outCubics[o + 6], outCubics[o + 7]],
            r0: outCubics[o + 8],
            r3: outCubics[o + 9],
        };
    }
    return cubics;
}
function modulateAndSplit(rawXy, rawOffsets, lineCount, tone, detail, W, H, layer, pitchPx, crossEnabled, crossThresh, crossStrength, gamma, stippleStrength, highlightToe, minRCut, minLenPx, curveTol, widthTol, wasm) {
    const out = [];
    const maxRRatio = layer === "crosshatch" ? 0.47 : 0.575;
    const pitchComp = 1.08;
    const toeLo = highlightToe;
    const toeHi = highlightToe + 0.05;
    const invToe = 1.0 / Math.max(1e-4, toeHi - toeLo);
    const stipPeriod = Math.max(5.2, pitchPx * 1.85);
    const twoPi = 2.0 * Math.PI;
    for (let li = 0; li < lineCount; li++) {
        const pStart = rawOffsets[li];
        const pEnd = rawOffsets[li + 1];
        const m = pEnd - pStart;
        if (m < 3)
            continue;
        const ptsSlice = rawXy.subarray(pStart * 2, pEnd * 2);
        const dRaw = sampleBilinearArr(tone, W, H, ptsSlice, m);
        const det = detail ? sampleBilinearArr(detail, W, H, ptsSlice, m) : null;
        let radii = new Float64Array(m);
        const dArr = new Float64Array(m);
        const maxRArr = new Float64Array(m);
        for (let i = 0; i < m; i++) {
            const dr = clamp(dRaw[i], 0.0, 1.0);
            const dv = det ? clamp(det[i], 0.0, 1.0) : 0.0;
            const locPitch = pitchPx / (1.0 + 0.58 * dv);
            const maxR = maxRRatio * locPitch;
            maxRArr[i] = maxR;
            let dClean = dr;
            if (toeLo > 0.0) {
                if (dr <= toeLo) {
                    dClean = 0.0;
                }
                else {
                    const tToe = clamp((dr - toeLo) * invToe, 0.0, 1.0);
                    dClean = dr * (tToe * tToe * (3.0 - 2.0 * tToe));
                }
            }
            const d = gamma !== 1.0 ? Math.pow(dClean, gamma) : dClean;
            dArr[i] = d;
            const dEff = d + clamp((d - 0.78) / 0.22, 0.0, 1.0) * 0.09;
            let f;
            if (crossEnabled) {
                const effCt = clamp(crossThresh - (dv > 0.65 ? ((dv - 0.65) / 0.35) * 0.14 : 0.0), 0.08, 0.96);
                const u = clamp((d - effCt) / Math.max(1e-4, 1.0 - effCt), 0.0, 1.0);
                const f2 = clamp(crossStrength * Math.pow(u, 1.15) * d, 0.0, 0.88);
                f = layer === "crosshatch" ? f2 : clamp((dEff - f2) / Math.max(0.12, 1.0 - f2), 0.0, 1.12);
            }
            else {
                f = clamp(dEff, 0.0, 1.12);
            }
            radii[i] = clamp(0.5 * locPitch * pitchComp * f, 0.0, maxR);
        }
        if (m >= 5) {
            const sm = new Float64Array(radii);
            sm[1] = 0.25 * radii[0] + 0.5 * radii[1] + 0.25 * radii[2];
            sm[m - 2] = 0.25 * radii[m - 3] + 0.5 * radii[m - 2] + 0.25 * radii[m - 1];
            for (let i = 2; i < m - 2; i++) {
                sm[i] =
                    0.06 * radii[i - 2] +
                        0.24 * radii[i - 1] +
                        0.4 * radii[i] +
                        0.24 * radii[i + 1] +
                        0.06 * radii[i + 2];
            }
            radii = sm;
        }
        if (layer === "primary" && stippleStrength > 0.02) {
            let sArc = 0.0;
            const phi = ((Math.imul(li, 2654435761) & 0xffff) / 65536.0) * twoPi;
            for (let i = 0; i < m; i++) {
                if (i > 0) {
                    sArc += Math.hypot(ptsSlice[2 * i] - ptsSlice[2 * (i - 1)], ptsSlice[2 * i + 1] - ptsSlice[2 * (i - 1) + 1]);
                }
                const dv = det ? clamp(det[i], 0.0, 1.0) : 0.0;
                const uSt = clamp((0.25 - dArr[i]) / 0.2, 0.0, 1.0) * stippleStrength * clamp(1.0 - dv * 0.9, 0.0, 1.0);
                if (uSt > 0.03 && radii[i] >= minRCut) {
                    const wave = 0.5 + 0.5 * Math.cos((twoPi / stipPeriod) * sArc + phi);
                    if (wave < uSt * 0.68) {
                        radii[i] = 0.0;
                    }
                    else {
                        radii[i] = Math.min(maxRArr[i], radii[i] * (1.0 + 0.26 * uSt));
                    }
                }
            }
        }
        let i = 0;
        while (i < m) {
            if (!(radii[i] >= minRCut)) {
                i++;
                continue;
            }
            let j = i;
            while (j < m && radii[j] >= minRCut)
                j++;
            const a = Math.max(0, i - 1);
            const b = Math.min(m, j + 1);
            const subM = b - a;
            if (subM >= 3) {
                const subP = new Float64Array(subM * 2);
                const subR = new Float64Array(subM);
                let slen = 0.0;
                for (let k = 0; k < subM; k++) {
                    const x = ptsSlice[2 * (a + k)];
                    const y = ptsSlice[2 * (a + k) + 1];
                    subP[2 * k] = x;
                    subP[2 * k + 1] = y;
                    subR[k] = radii[a + k];
                    if (k > 0)
                        slen += Math.hypot(x - subP[2 * (k - 1)], y - subP[2 * (k - 1) + 1]);
                }
                if (slen >= minLenPx) {
                    subR[0] = i > 0 ? 0.08 : subR[0] * 0.9;
                    subR[subM - 1] = j < m ? 0.08 : subR[subM - 1] * 0.9;
                    const cubics = fitCubicChain(subP, subR, curveTol, widthTol, wasm);
                    if (cubics.length > 0) {
                        out.push({ layer, points: subP, radii: subR, cubics });
                    }
                }
            }
            i = j;
        }
    }
    return out;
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
function reverseStroke(st) {
    const m = st.radii.length;
    const pts = new Float64Array(m * 2);
    const rads = new Float64Array(m);
    for (let i = 0; i < m; i++) {
        const j = m - 1 - i;
        pts[2 * i] = st.points[2 * j];
        pts[2 * i + 1] = st.points[2 * j + 1];
        rads[i] = st.radii[j];
    }
    const cubics = new Array(st.cubics.length);
    for (let i = 0; i < st.cubics.length; i++) {
        const c = st.cubics[st.cubics.length - 1 - i];
        cubics[i] = { p0: c.p3, p1: c.p2, p2: c.p1, p3: c.p0, r0: c.r3, r3: c.r0 };
    }
    return { layer: st.layer, points: pts, radii: rads, cubics };
}
function sortStrokesTsp(strokes) {
    if (strokes.length <= 2)
        return strokes.slice();
    const orderedAll = [];
    for (const layerName of ["primary", "crosshatch"]) {
        const sub = strokes.filter((s) => s.layer === layerName);
        const n = sub.length;
        if (n <= 2) {
            orderedAll.push(...sub);
            continue;
        }
        const sx = new Float64Array(n);
        const sy = new Float64Array(n);
        const ex = new Float64Array(n);
        const ey = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const p = sub[i].points;
            sx[i] = p[0];
            sy[i] = p[1];
            ex[i] = p[p.length - 2];
            ey[i] = p[p.length - 1];
        }
        let cur = 0;
        let bestD = Infinity;
        for (let i = 0; i < n; i++) {
            const d = sx[i] * sx[i] + sy[i] * sy[i];
            if (d < bestD) {
                bestD = d;
                cur = i;
            }
        }
        orderedAll.push(sub[cur]);
        let cx = ex[cur];
        let cy = ey[cur];
        const rem = new Int32Array(n - 1);
        let remLen = 0;
        for (let i = 0; i < n; i++)
            if (i !== cur)
                rem[remLen++] = i;
        for (let step = 0; step < n - 1; step++) {
            let bestPos = 0;
            let bestDist = Infinity;
            let rev = false;
            for (let k = 0; k < remLen; k++) {
                const idx = rem[k];
                const ds = (sx[idx] - cx) * (sx[idx] - cx) + (sy[idx] - cy) * (sy[idx] - cy);
                if (ds < bestDist) {
                    bestDist = ds;
                    bestPos = k;
                    rev = false;
                }
                const de = (ex[idx] - cx) * (ex[idx] - cx) + (ey[idx] - cy) * (ey[idx] - cy);
                if (de < bestDist) {
                    bestDist = de;
                    bestPos = k;
                    rev = true;
                }
            }
            const nxt = rem[bestPos];
            rem[bestPos] = rem[--remLen];
            if (rev) {
                orderedAll.push(reverseStroke(sub[nxt]));
                cx = sx[nxt];
                cy = sy[nxt];
            }
            else {
                orderedAll.push(sub[nxt]);
                cx = ex[nxt];
                cy = ey[nxt];
            }
        }
    }
    return orderedAll;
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
    const { tx, ty, coh, tone } = wasm
        ? computeEtfWasm(wasm, gray, width, height, sigmaGrad, sigmaTensor, flowStrength, baseAngleDeg, edgeBoost)
        : computeEtfTs(gray, width, height, sigmaGrad, sigmaTensor, flowStrength, baseAngleDeg, edgeBoost);
    const { segs: guideSegs, count: guideCount } = packBrushSegments(options.flowGuides, 48.0, 0.92, false);
    if (guideCount > 0) {
        if (wasm) {
            applyFlowGuidesWasm(wasm, tx, ty, coh, width, height, guideSegs, guideCount);
        }
        else {
            applyFlowGuidesTs(tx, ty, coh, width, height, guideSegs, guideCount);
        }
    }
    const { segs: detailSegs, count: detailCount } = packBrushSegments(options.detailBrushes, 42.0, 1.0, true);
    let detail = null;
    if (autoDetail > 0.001 || detailCount > 0) {
        detail = wasm
            ? computeDetailMapWasm(wasm, gray, width, height, autoDetail, detailCount > 0 ? detailSegs : null, detailCount)
            : computeDetailMapTs(gray, width, height, autoDetail, detailCount > 0 ? detailSegs : null, detailCount);
    }
    if (options.invertTone) {
        const N = width * height;
        for (let i = 0; i < N; i++) {
            tone[i] = Math.fround(1.0 - tone[i]);
        }
    }
    const stepPx = clamp(pitch * 0.28, 1.0, 2.0);
    const maxPts = Math.min(1_500_000, Math.max(65536, Math.trunc(((width * height) / Math.max(1.0, pitch * stepPx)) * 4.5)));
    const maxStrokes = Math.min(65536, Math.max(2048, Math.trunc(((width * height) / Math.max(1.0, pitch * pitch)) * 1.6)));
    const pri = wasm
        ? traceStreamlinesWasm(wasm, tx, ty, tone, detail, width, height, pitch, 0.60, stepPx, Math.max(4.0, pitch * 1.1), 0.0, 0.0, maxPts, maxStrokes)
        : traceStreamlinesTs(tx, ty, tone, detail, width, height, pitch, 0.60, stepPx, Math.max(4.0, pitch * 1.1), 0.0, 0.0, maxPts, maxStrokes);
    let rawPointCount = pri.count > 0 ? pri.outOffsets[pri.count] : 0;
    const crossEnabled = crossHatch && crossStrength > 0.02;
    const crossPitch = Math.min(128.0, pitch * Math.max(0.85, crossPitchRatio));
    const minRCut = Math.max(0.10, pitch * 0.024);
    const minLenPri = stippleStrength > 0.05 ? Math.max(2.4, pitch * 0.62) : Math.max(6.0, pitch * 1.65);
    const minLenCr = Math.max(5.5, pitch * 1.45);
    const toe = options.invertTone ? 0.135 : 0.045;
    const strokes = modulateAndSplit(pri.outXy, pri.outOffsets, pri.count, tone, detail, width, height, "primary", pitch, crossEnabled, crossThresh, crossStrength, gamma, stippleStrength, toe, minRCut, minLenPri, curveTol, widthTol, wasm);
    if (crossEnabled) {
        const cr = wasm
            ? traceStreamlinesWasm(wasm, tx, ty, tone, detail, width, height, crossPitch, 0.60, stepPx, Math.max(4.0, crossPitch * 1.0), crossThresh, crossAngleDeg, maxPts, maxStrokes)
            : traceStreamlinesTs(tx, ty, tone, detail, width, height, crossPitch, 0.60, stepPx, Math.max(4.0, crossPitch * 1.0), crossThresh, crossAngleDeg, maxPts, maxStrokes);
        rawPointCount += cr.count > 0 ? cr.outOffsets[cr.count] : 0;
        strokes.push(...modulateAndSplit(cr.outXy, cr.outOffsets, cr.count, tone, detail, width, height, "crosshatch", crossPitch, true, crossThresh, crossStrength, gamma, 0.0, toe, minRCut, minLenCr, curveTol, widthTol, wasm));
    }
    const unsortedTravelPx = penUpTravel(strokes);
    const sortedStrokes = sortStrokesTsp(strokes);
    const sortedTravelPx = penUpTravel(sortedStrokes);
    return {
        width,
        height,
        pitchPx: pitch,
        strokes: sortedStrokes,
        rawPointCount,
        unsortedTravelPx,
        sortedTravelPx,
        ...(returnFields ? { tx, ty, coh, tone, ...(detail ? { detail } : {}) } : {}),
    };
}
