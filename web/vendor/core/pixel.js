/**
 * Pure TypeScript bit-aligned fallback mirroring python/burin_vec/_accel.c.
 * Uses Math.fround on float32 intermediates and IEEE-754 float64 accumulators
 * in sliding box blur & cubic least-squares normal equations for 0-ULP 3-way parity.
 */
export const BV_MAX_PIXELS = 33_554_432;
const BV_PI = Math.fround(3.14159265358979323846);
const f32 = Math.fround;
const _f32Buf = new ArrayBuffer(4);
const _i32View = new Int32Array(_f32Buf);
const _u32View = new Uint32Array(_f32Buf);
const _f32View = new Float32Array(_f32Buf);
function bvExpf(xIn) {
    const x = f32(xIn);
    if (x < f32(-80.0))
        return f32(0.0);
    if (x > f32(80.0))
        return f32(1e34);
    const invLn2 = f32(1.4426950408889634);
    const ln2 = f32(0.6931471805599453);
    const k = Math.trunc(f32(f32(x * invLn2) + (x >= 0.0 ? f32(0.5) : f32(-0.5))));
    const r = f32(x - f32(f32(k) * ln2));
    const r2 = f32(r * r);
    const p = f32(f32(f32(1.0) + r) +
        f32(r2 *
            f32(f32(0.5) +
                f32(r *
                    f32(f32(0.16666667) +
                        f32(r * f32(f32(0.041666668) + f32(r * f32(f32(0.008333334) + f32(r * f32(0.001388889)))))))))));
    _i32View[0] = (k + 127) << 23;
    return f32(p * _f32View[0]);
}
function bvLogf(xIn) {
    const x = f32(xIn);
    if (x <= f32(1e-30))
        return f32(-69.07755);
    _f32View[0] = x;
    let bits = _u32View[0];
    let e = ((bits >>> 23) & 0xff) - 127;
    bits = ((bits & 0x007fffff) | 0x3f800000) >>> 0;
    _u32View[0] = bits;
    let m = _f32View[0];
    if (m > f32(1.41421356)) {
        m = f32(m * f32(0.5));
        e++;
    }
    const y = f32(f32(m - f32(1.0)) / f32(m + f32(1.0)));
    const y2 = f32(y * y);
    const p = f32(f32(f32(2.0) * y) *
        f32(f32(1.0) +
            f32(y2 *
                f32(f32(0.33333334) +
                    f32(y2 * f32(f32(0.20000000) + f32(y2 * f32(f32(0.14285715) + f32(y2 * f32(0.11111111))))))))));
    return f32(p + f32(f32(e) * f32(0.69314718)));
}
function bvPowf(aIn, bIn) {
    const a = f32(aIn);
    const b = f32(bIn);
    if (a <= f32(0.0))
        return f32(0.0);
    if (b === f32(1.0))
        return a;
    if (b === f32(0.0))
        return f32(1.0);
    return bvExpf(f32(b * bvLogf(a)));
}
function bvSincosf(xIn) {
    const twoPi = f32(6.283185307179586);
    let x = f32(xIn);
    const q = f32(Math.floor(f32(f32(x + BV_PI) / twoPi)));
    x = f32(x - f32(q * twoPi));
    let signC = 1;
    const halfPi = f32(f32(0.5) * BV_PI);
    if (x > halfPi) {
        x = f32(BV_PI - x);
        signC = -1;
    }
    else if (x < f32(-halfPi)) {
        x = f32(f32(-BV_PI) - x);
        signC = -1;
    }
    const x2 = f32(x * x);
    const s = f32(x *
        f32(f32(1.0) +
            f32(x2 *
                f32(f32(-0.16666667) +
                    f32(x2 * f32(f32(0.008333331) + f32(x2 * f32(f32(-0.000198409) + f32(x2 * f32(2.7526e-6))))))))));
    const c = f32(f32(1.0) +
        f32(x2 *
            f32(f32(-0.5) +
                f32(x2 * f32(f32(0.041666664) + f32(x2 * f32(f32(-0.001388839) + f32(x2 * f32(2.47609e-5)))))))));
    return [s, signC > 0 ? c : f32(-c)];
}
function bvAcosOverPi(zIn) {
    const z = f32(zIn);
    if (z <= f32(-1.0))
        return f32(1.0);
    if (z >= f32(1.0))
        return f32(0.0);
    const a = z < 0.0 ? f32(-z) : z;
    let res;
    if (a <= f32(0.72)) {
        const a2 = f32(a * a);
        res = f32(f32(0.5) -
            f32(a *
                f32(f32(0.31830989) +
                    f32(a2 * f32(f32(0.05305165) + f32(a2 * f32(f32(0.02387324) + f32(a2 * f32(0.01420000)))))))));
    }
    else {
        const d = f32(f32(1.0) - a);
        res = f32(f32(f32(Math.sqrt(f32(f32(2.0) * d))) * f32(0.31830989)) *
            f32(f32(1.0) + f32(d * f32(f32(0.08333334) + f32(d * f32(0.01875000))))));
    }
    return z < 0.0 ? f32(f32(1.0) - res) : res;
}
function clampf(x, lo, hi) {
    if (!Number.isFinite(x))
        return lo;
    return x < lo ? lo : x > hi ? hi : x;
}
function cleanf(x, def, lo, hi) {
    const xf = f32(x);
    if (!Number.isFinite(xf))
        return f32(def);
    return clampf(xf, f32(lo), f32(hi));
}
function dimsValid(W, H) {
    return Number.isInteger(W) && Number.isInteger(H) && W > 0 && H > 0 && W * H <= BV_MAX_PIXELS;
}
function bilerp4(v00, v10, v01, v11, fx, fy) {
    const top = f32(v00 + f32(fx * f32(v10 - v00)));
    const bot = f32(v01 + f32(fx * f32(v11 - v01)));
    return f32(top + f32(fy * f32(bot - top)));
}
function upsampleHalf1Ch(arr2, Wt, Ht, dst, W, H) {
    const maxWt = f32(Wt - 1);
    for (let y = 0; y < H; y++) {
        const dRow = y * W;
        let iy = y > 0 ? (y - 1) >> 1 : 0;
        let fy = y === 0 ? f32(0.0) : (y & 1) !== 0 ? f32(0.25) : f32(0.75);
        if (iy >= Ht - 1) {
            iy = Ht - 1;
            fy = f32(0.0);
        }
        const iy1 = iy + 1 < Ht ? iy + 1 : Ht - 1;
        const r0 = iy * Wt;
        const r1 = iy1 * Wt;
        dst[dRow] = f32(arr2[r0] + f32(fy * f32(arr2[r1] - arr2[r0])));
        let x = 1;
        let xLim = (Wt - 1) * 2;
        if (xLim > W - 1)
            xLim = W - 1;
        for (let k = 0; x + 1 <= xLim; k++, x += 2) {
            const a00 = arr2[r0 + k];
            const a10 = arr2[r0 + k + 1];
            const a01 = arr2[r1 + k];
            const a11 = arr2[r1 + k + 1];
            const d0 = f32(a10 - a00);
            const d1 = f32(a11 - a01);
            const t1 = f32(a00 + f32(f32(0.25) * d0));
            const b1 = f32(a01 + f32(f32(0.25) * d1));
            const t2 = f32(a00 + f32(f32(0.75) * d0));
            const b2 = f32(a01 + f32(f32(0.75) * d1));
            dst[dRow + x] = f32(t1 + f32(fy * f32(b1 - t1)));
            dst[dRow + x + 1] = f32(t2 + f32(fy * f32(b2 - t2)));
        }
        for (; x < W; x++) {
            let sx = f32(f32(f32(x) - f32(0.5)) * f32(0.5));
            if (sx < 0.0)
                sx = f32(0.0);
            if (sx > maxWt)
                sx = maxWt;
            const ix = sx | 0;
            const ix1 = ix + 1 < Wt ? ix + 1 : Wt - 1;
            const fx = f32(sx - f32(ix));
            dst[dRow + x] = bilerp4(arr2[r0 + ix], arr2[r0 + ix1], arr2[r1 + ix], arr2[r1 + ix1], fx, fy);
        }
    }
}
function boxBlur1dH(src, dst, W, H, r) {
    const inv = 1.0 / (2 * r + 1);
    for (let y = 0; y < H; y++) {
        const row = y * W;
        let acc = src[row] * (r + 1);
        for (let k = 1; k <= r; k++) {
            const sx = k < W ? k : W - 1;
            acc += src[row + sx];
        }
        for (let x = 0; x < W; x++) {
            dst[row + x] = f32(acc * inv);
            let xAdd = x + r + 1;
            if (xAdd >= W)
                xAdd = W - 1;
            let xSub = x - r;
            if (xSub < 0)
                xSub = 0;
            acc += src[row + xAdd] - src[row + xSub];
        }
    }
}
function boxBlur1dV(src, dst, accRow, W, H, r) {
    const inv = 1.0 / (2 * r + 1);
    const r1 = r + 1;
    for (let x = 0; x < W; x++)
        accRow[x] = src[x] * r1;
    for (let k = 1; k <= r; k++) {
        const sy = k < H ? k : H - 1;
        const sRow = sy * W;
        for (let x = 0; x < W; x++)
            accRow[x] += src[sRow + x];
    }
    for (let y = 0; y < H; y++) {
        const dRow = y * W;
        let yAdd = y + r + 1;
        if (yAdd >= H)
            yAdd = H - 1;
        let ySub = y - r;
        if (ySub < 0)
            ySub = 0;
        const addRow = yAdd * W;
        const subRow = ySub * W;
        for (let x = 0; x < W; x++) {
            dst[dRow + x] = f32(accRow[x] * inv);
            accRow[x] += src[addRow + x] - src[subRow + x];
        }
    }
}
function gaussianBlurF32(src, dst, tmp, accRow, W, H, sigmaIn) {
    let sigma = f32(sigmaIn);
    if (!Number.isFinite(sigma) || sigma <= f32(0.15)) {
        dst.set(src);
        return;
    }
    if (sigma > f32(64.0))
        sigma = f32(64.0);
    if (sigma >= f32(1.6)) {
        const wIdeal = f32(Math.sqrt(f32(f32(4.0) * f32(sigma * sigma) + f32(1.0))));
        let wl = Math.floor(wIdeal) | 0;
        if ((wl & 1) === 0)
            wl--;
        if (wl < 3)
            wl = 3;
        const wu = wl + 2;
        const t12s = f32(f32(12.0) * sigma);
        const mNum = f32(f32(f32(f32(t12s * sigma) - f32(f32(3.0) * f32(wl * wl))) - f32(f32(12.0) * f32(wl))) - f32(9.0));
        const mIdeal = f32(mNum / f32(-4 * wl - 4));
        let m = Math.floor(f32(mIdeal + f32(0.5))) | 0;
        if (m < 0)
            m = 0;
        if (m > 3)
            m = 3;
        const r0 = ((0 < m ? wl : wu) - 1) >> 1;
        const r1 = ((1 < m ? wl : wu) - 1) >> 1;
        const r2 = ((2 < m ? wl : wu) - 1) >> 1;
        boxBlur1dH(src, tmp, W, H, r0);
        boxBlur1dV(tmp, dst, accRow, W, H, r0);
        boxBlur1dH(dst, tmp, W, H, r1);
        boxBlur1dV(tmp, dst, accRow, W, H, r1);
        boxBlur1dH(dst, tmp, W, H, r2);
        boxBlur1dV(tmp, dst, accRow, W, H, r2);
        return;
    }
    let rad = Math.floor(f32(f32(sigma * f32(3.0)) + f32(0.5))) | 0;
    if (rad < 1)
        rad = 1;
    if (rad > 8)
        rad = 8;
    const ker = new Float32Array(2 * rad + 1);
    let ksum = f32(0.0);
    const inv2s2 = f32(f32(1.0) / f32(f32(2.0) * f32(sigma * sigma)));
    for (let k = -rad; k <= rad; k++) {
        const w = bvExpf(f32(-f32(k * k) * inv2s2));
        ker[k + rad] = w;
        ksum = f32(ksum + w);
    }
    const invSum = f32(f32(1.0) / ksum);
    for (let k = 0; k <= 2 * rad; k++)
        ker[k] = f32(ker[k] * invSum);
    for (let y = 0; y < H; y++) {
        const row = y * W;
        for (let x = 0; x < W; x++) {
            let acc = f32(0.0);
            for (let k = -rad; k <= rad; k++) {
                let sx = x + k;
                if (sx < 0)
                    sx = 0;
                else if (sx >= W)
                    sx = W - 1;
                acc = f32(acc + f32(src[row + sx] * ker[k + rad]));
            }
            tmp[row + x] = acc;
        }
    }
    for (let y = 0; y < H; y++) {
        const row = y * W;
        for (let x = 0; x < W; x++) {
            let acc = f32(0.0);
            for (let k = -rad; k <= rad; k++) {
                let sy = y + k;
                if (sy < 0)
                    sy = 0;
                else if (sy >= H)
                    sy = H - 1;
                acc = f32(acc + f32(tmp[sy * W + x] * ker[k + rad]));
            }
            dst[row + x] = acc;
        }
    }
}
function solveTensorEtfTs(jxx, jxy, jyy, uF, vF, cohOut, smCoh, mgOut, tmp, accRow, Wt, Ht, st, useHalf, fs, baseW, cb2, sb2) {
    const Nt = Wt * Ht;
    gaussianBlurF32(jxx, uF, tmp, accRow, Wt, Ht, st);
    jxx.set(uF);
    gaussianBlurF32(jxy, uF, tmp, accRow, Wt, Ht, st);
    jxy.set(uF);
    gaussianBlurF32(jyy, uF, tmp, accRow, Wt, Ht, st);
    jyy.set(uF);
    for (let i = 0; i < Nt; i++) {
        const a = jxx[i] > 0.0 ? jxx[i] : 0.0;
        const b = jxy[i];
        const c = jyy[i] > 0.0 ? jyy[i] : 0.0;
        const diff = f32(a - c);
        const disc = f32(Math.sqrt(f32(f32(diff * diff) + f32(f32(4.0) * f32(b * b)))));
        const trace = f32(a + c);
        let lam1 = f32(f32(0.5) * f32(trace + disc));
        if (lam1 < 0.0)
            lam1 = 0.0;
        const gNorm = clampf(f32(f32(f32(Math.sqrt(lam1)) - f32(0.0045)) / f32(0.0155)), 0.0, 1.0);
        const magGate = f32(f32(gNorm * gNorm) * f32(f32(3.0) - f32(f32(2.0) * gNorm)));
        const aniso = f32(disc / f32(trace + f32(1e-7)));
        const coh = clampf(f32(f32(aniso * aniso) * magGate), 0.0, 1.0);
        cohOut[i] = coh;
        mgOut[i] = magGate;
        if (disc > f32(1e-9)) {
            const u = f32(-diff / disc);
            const v = f32(f32(f32(-2.0) * b) / disc);
            const w = f32(fs * coh);
            uF[i] = f32(f32(w * u) + f32(baseW * cb2));
            vF[i] = f32(f32(w * v) + f32(baseW * sb2));
        }
        else {
            uF[i] = f32(baseW * cb2);
            vF[i] = f32(baseW * sb2);
        }
    }
    gaussianBlurF32(cohOut, smCoh, tmp, accRow, Wt, Ht, f32(st * f32(1.15)));
    let diffSig = f32(st * f32(1.8));
    const maxDiff = useHalf ? f32(4.6) : f32(10.0);
    if (diffSig > maxDiff)
        diffSig = maxDiff;
    gaussianBlurF32(uF, jxx, tmp, accRow, Wt, Ht, diffSig);
    gaussianBlurF32(vF, jyy, tmp, accRow, Wt, Ht, diffSig);
    for (let i = 0; i < Nt; i++) {
        const wSharp = f32(f32(fs * cohOut[i]) * f32(0.75));
        uF[i] = f32(jxx[i] + f32(wSharp * uF[i]));
        vF[i] = f32(jyy[i] + f32(wSharp * vF[i]));
    }
    gaussianBlurF32(uF, jxx, tmp, accRow, Wt, Ht, f32(st * f32(0.85)));
    gaussianBlurF32(vF, jyy, tmp, accRow, Wt, Ht, f32(st * f32(0.85)));
    for (let i = 0; i < Nt; i++) {
        const u = jxx[i];
        const v = jyy[i];
        const len = f32(Math.sqrt(f32(f32(u * u) + f32(v * v))));
        let uf = cb2;
        let vf = sb2;
        if (len > f32(1e-7)) {
            uf = f32(u / len);
            vf = f32(v / len);
        }
        const tCoh = clampf(f32(f32(smCoh[i] - f32(0.04)) / f32(0.22)), 0.0, 1.0);
        const blend = f32(f32(f32(fs * tCoh) * tCoh) * f32(f32(3.0) - f32(f32(2.0) * tCoh)));
        const oneMinus = f32(f32(1.0) - blend);
        let uMix = f32(f32(blend * uf) + f32(oneMinus * cb2));
        let vMix = f32(f32(blend * vf) + f32(oneMinus * sb2));
        const dot = f32(f32(uf * cb2) + f32(vf * sb2));
        if (dot < f32(-0.80)) {
            const tSing = clampf(f32(f32(f32(-0.80) - dot) / f32(0.20)), 0.0, 1.0);
            const ramp = f32(f32(tSing * tSing) * f32(f32(3.0) - f32(f32(2.0) * tSing)));
            const crossS = f32(f32(vf * cb2) - f32(uf * sb2)) < 0.0 ? f32(-1.0) : f32(1.0);
            const sW = f32(f32(f32(f32(f32(f32(4.0) * blend) * oneMinus) * f32(0.16)) * ramp) * crossS);
            uMix = f32(uMix + f32(sW * f32(-sb2)));
            vMix = f32(vMix + f32(sW * cb2));
        }
        const mlen = f32(Math.sqrt(f32(f32(uMix * uMix) + f32(vMix * vMix))));
        if (mlen > f32(1e-7)) {
            jxx[i] = f32(uMix / mlen);
            jyy[i] = f32(vMix / mlen);
        }
        else {
            jxx[i] = cb2;
            jyy[i] = sb2;
        }
    }
}
function doubleAngleToTangentTs(u, v, cBase, sBase, txOut, tyOut, idx) {
    const mlen = f32(Math.sqrt(f32(f32(u * u) + f32(v * v))));
    if (mlen > f32(1e-7)) {
        const un = clampf(f32(u / mlen), -1.0, 1.0);
        const tx = f32(Math.sqrt(clampf(f32(f32(0.5) * f32(f32(1.0) + un)), 0.0, 1.0)));
        let ty = f32(Math.sqrt(clampf(f32(f32(0.5) * f32(f32(1.0) - un)), 0.0, 1.0)));
        if (v < 0.0)
            ty = f32(-ty);
        txOut[idx] = tx;
        tyOut[idx] = ty;
    }
    else {
        txOut[idx] = cBase;
        tyOut[idx] = sBase;
    }
}
export function computeEtfTs(gray, W, H, sigmaGrad, sigmaTensor, flowStrength, baseAngleDeg, edgeBoost) {
    const N = dimsValid(W, H) ? W * H : 0;
    const txOut = new Float32Array(N);
    const tyOut = new Float32Array(N);
    const cohOut = new Float32Array(N);
    const toneOut = new Float32Array(N);
    if (N === 0 || gray.length < N)
        return { tx: txOut, ty: tyOut, coh: cohOut, tone: toneOut };
    sigmaGrad = cleanf(sigmaGrad, 1.4, 0.3, 24.0);
    sigmaTensor = cleanf(sigmaTensor, 3.2, 0.5, 32.0);
    flowStrength = cleanf(flowStrength, 0.88, 0.0, 1.0);
    baseAngleDeg = cleanf(baseAngleDeg, -22.0, -3600.0, 3600.0);
    edgeBoost = cleanf(edgeBoost, 0.18, 0.0, 2.0);
    const lum = new Float32Array(N);
    const sm = new Float32Array(N);
    const tmp = new Float32Array(N);
    const accRow = new Float64Array(W);
    const inv255 = f32(f32(1.0) / f32(255.0));
    for (let i = 0; i < N; i++)
        lum[i] = f32(f32(gray[i]) * inv255);
    const sgEff = sigmaGrad > f32(0.3) ? sigmaGrad : f32(1.2);
    gaussianBlurF32(lum, sm, tmp, accRow, W, H, sgEff);
    const st = sigmaTensor > f32(0.5) ? sigmaTensor : f32(3.2);
    const baseRad = f32(baseAngleDeg * f32(BV_PI / f32(180.0)));
    const [sb2, cb2] = bvSincosf(f32(f32(2.0) * baseRad));
    const [sBase, cBase] = bvSincosf(baseRad);
    const fs = clampf(flowStrength, 0.0, 1.0);
    const baseW = f32(f32(f32(f32(1.0) - fs) * f32(0.45)) + f32(0.012));
    const useHalf = W >= 64 && H >= 64 && st >= f32(2.0);
    const Wt = useHalf ? (W + 1) >> 1 : W;
    const Ht = useHalf ? (H + 1) >> 1 : H;
    const Nt = Wt * Ht;
    const jxx = new Float32Array(Nt);
    const jxy = new Float32Array(Nt);
    const jyy = new Float32Array(Nt);
    const uF = new Float32Array(Nt);
    const vF = new Float32Array(Nt);
    const cohT = new Float32Array(Nt);
    const smcT = new Float32Array(Nt);
    const mgT = new Float32Array(Nt);
    if (edgeBoost > f32(0.001)) {
        const dogWide = sgEff > f32(2.4) ? f32(sgEff * f32(1.5)) : f32(3.2);
        if (useHalf) {
            for (let y2 = 0; y2 < Ht; y2++) {
                const y0 = y2 * 2;
                const y1 = y0 + 1 < H ? y0 + 1 : H - 1;
                const r0 = y0 * W;
                const r1 = y1 * W;
                const dst2 = y2 * Wt;
                for (let x2 = 0; x2 < Wt; x2++) {
                    const x0 = x2 * 2;
                    const x1 = x0 + 1 < W ? x0 + 1 : W - 1;
                    const s01 = f32(lum[r0 + x0] + lum[r0 + x1]);
                    const s2 = f32(s01 + lum[r1 + x0]);
                    uF[dst2 + x2] = f32(f32(0.25) * f32(s2 + lum[r1 + x1]));
                }
            }
            gaussianBlurF32(uF, vF, tmp, accRow, Wt, Ht, f32(dogWide * f32(0.5)));
            upsampleHalf1Ch(vF, Wt, Ht, tmp, W, H);
            for (let i = 0; i < N; i++) {
                toneOut[i] = clampf(f32(f32(1.0) - f32(lum[i] + f32(edgeBoost * f32(sm[i] - tmp[i])))), 0.0, 1.0);
            }
        }
        else {
            gaussianBlurF32(lum, jxx, tmp, accRow, W, H, dogWide);
            for (let i = 0; i < N; i++) {
                toneOut[i] = clampf(f32(f32(1.0) - f32(lum[i] + f32(edgeBoost * f32(sm[i] - jxx[i])))), 0.0, 1.0);
            }
        }
    }
    else {
        for (let i = 0; i < N; i++)
            toneOut[i] = clampf(f32(f32(1.0) - lum[i]), 0.0, 1.0);
    }
    const inv32 = f32(1.0 / 32.0);
    if (useHalf) {
        const ys = [0, 0];
        const xs = [0, 0];
        for (let y2 = 0; y2 < Ht; y2++) {
            ys[0] = y2 * 2;
            ys[1] = ys[0] + 1 < H ? ys[0] + 1 : H - 1;
            for (let x2 = 0; x2 < Wt; x2++) {
                xs[0] = x2 * 2;
                xs[1] = xs[0] + 1 < W ? xs[0] + 1 : W - 1;
                let sxx = f32(0.0);
                let sxy = f32(0.0);
                let syy = f32(0.0);
                for (let dy = 0; dy < 2; dy++) {
                    const y = ys[dy];
                    const ym = y > 0 ? y - 1 : 0;
                    const yp = y < H - 1 ? y + 1 : H - 1;
                    const rM = ym * W;
                    const r0 = y * W;
                    const rP = yp * W;
                    for (let dx = 0; dx < 2; dx++) {
                        const x = xs[dx];
                        const xm = x > 0 ? x - 1 : 0;
                        const xp = x < W - 1 ? x + 1 : W - 1;
                        const gx = f32(f32(f32(f32(f32(3.0) * f32(sm[rM + xp] - sm[rM + xm])) +
                            f32(f32(10.0) * f32(sm[r0 + xp] - sm[r0 + xm]))) + f32(f32(3.0) * f32(sm[rP + xp] - sm[rP + xm]))) * inv32);
                        const gy = f32(f32(f32(f32(f32(3.0) * f32(sm[rP + xm] - sm[rM + xm])) +
                            f32(f32(10.0) * f32(sm[rP + x] - sm[rM + x]))) + f32(f32(3.0) * f32(sm[rP + xp] - sm[rM + xp]))) * inv32);
                        sxx = f32(sxx + f32(gx * gx));
                        sxy = f32(sxy + f32(gx * gy));
                        syy = f32(syy + f32(gy * gy));
                    }
                }
                const idx2 = y2 * Wt + x2;
                jxx[idx2] = f32(f32(0.25) * sxx);
                jxy[idx2] = f32(f32(0.25) * sxy);
                jyy[idx2] = f32(f32(0.25) * syy);
            }
        }
    }
    else {
        for (let y = 0; y < H; y++) {
            const ym = y > 0 ? y - 1 : 0;
            const yp = y < H - 1 ? y + 1 : H - 1;
            const rM = ym * W;
            const r0 = y * W;
            const rP = yp * W;
            for (let x = 0; x < W; x++) {
                const xm = x > 0 ? x - 1 : 0;
                const xp = x < W - 1 ? x + 1 : W - 1;
                const gx = f32(f32(f32(f32(f32(3.0) * f32(sm[rM + xp] - sm[rM + xm])) +
                    f32(f32(10.0) * f32(sm[r0 + xp] - sm[r0 + xm]))) + f32(f32(3.0) * f32(sm[rP + xp] - sm[rP + xm]))) * inv32);
                const gy = f32(f32(f32(f32(f32(3.0) * f32(sm[rP + xm] - sm[rM + xm])) +
                    f32(f32(10.0) * f32(sm[rP + x] - sm[rM + x]))) + f32(f32(3.0) * f32(sm[rP + xp] - sm[rM + xp]))) * inv32);
                const idx = r0 + x;
                jxx[idx] = f32(gx * gx);
                jxy[idx] = f32(gx * gy);
                jyy[idx] = f32(gy * gy);
            }
        }
    }
    solveTensorEtfTs(jxx, jxy, jyy, uF, vF, cohT, smcT, mgT, tmp, accRow, Wt, Ht, useHalf ? f32(st * f32(0.46)) : st, useHalf, fs, baseW, cb2, sb2);
    if (useHalf) {
        upsampleHalf1Ch(cohT, Wt, Ht, cohOut, W, H);
        upsampleHalf1Ch(jxx, Wt, Ht, txOut, W, H);
        upsampleHalf1Ch(jyy, Wt, Ht, tyOut, W, H);
        if (edgeBoost > f32(0.001)) {
            upsampleHalf1Ch(mgT, Wt, Ht, tmp, W, H);
            const eb135 = f32(edgeBoost * f32(1.35));
            for (let i = 0; i < N; i++) {
                const mgV = tmp[i];
                if (mgV > f32(0.001)) {
                    const fine = clampf(f32(lum[i] - sm[i]), f32(-0.22), f32(0.22));
                    toneOut[i] = clampf(f32(toneOut[i] - f32(f32(eb135 * mgV) * fine)), 0.0, 1.0);
                }
            }
        }
        for (let i = 0; i < N; i++) {
            cohOut[i] = clampf(cohOut[i], 0.0, 1.0);
            doubleAngleToTangentTs(txOut[i], tyOut[i], cBase, sBase, txOut, tyOut, i);
        }
    }
    else {
        const eb135 = f32(edgeBoost * f32(1.35));
        for (let i = 0; i < N; i++) {
            cohOut[i] = cohT[i];
            if (edgeBoost > f32(0.001) && mgT[i] > f32(0.001)) {
                const fine = clampf(f32(lum[i] - sm[i]), f32(-0.22), f32(0.22));
                toneOut[i] = clampf(f32(toneOut[i] - f32(f32(eb135 * mgT[i]) * fine)), 0.0, 1.0);
            }
            doubleAngleToTangentTs(jxx[i], jyy[i], cBase, sBase, txOut, tyOut, i);
        }
    }
    return { tx: txOut, ty: tyOut, coh: cohOut, tone: toneOut };
}
export function applyFlowGuidesTs(txIo, tyIo, cohIo, W, H, segs, nSegs) {
    if (!dimsValid(W, H) || nSegs <= 0 || segs.length < nSegs * 6)
        return;
    const N = W * H;
    if (txIo.length < N || tyIo.length < N || cohIo.length < N)
        return;
    const count = nSegs > 16384 ? 16384 : nSegs;
    const gu = new Float32Array(N);
    const gv = new Float32Array(N);
    const gw = new Float32Array(N);
    for (let s = 0; s < count; s++) {
        const o = s * 6;
        const ax = f32(segs[o + 0]);
        const ay = f32(segs[o + 1]);
        const bx = f32(segs[o + 2]);
        const by = f32(segs[o + 3]);
        if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by))
            continue;
        const rad = cleanf(segs[o + 4], 48.0, 4.0, 512.0);
        const strength = cleanf(segs[o + 5], 0.92, 0.0, 1.0);
        if (strength <= 0.0)
            continue;
        const minX = ax < bx ? ax : bx;
        const maxX = ax > bx ? ax : bx;
        const minY = ay < by ? ay : by;
        const maxY = ay > by ? ay : by;
        if (f32(maxX + rad) < 0.0 ||
            f32(minX - rad) > f32(W - 1) ||
            f32(maxY + rad) < 0.0 ||
            f32(minY - rad) > f32(H - 1)) {
            continue;
        }
        const dx = f32(bx - ax);
        const dy = f32(by - ay);
        if (!Number.isFinite(dx) || !Number.isFinite(dy))
            continue;
        const absDx = Math.abs(dx);
        const absDy = Math.abs(dy);
        const mD = absDx > absDy ? absDx : absDy;
        if (mD < f32(1e-2))
            continue;
        const sdx = f32(dx / mD);
        const sdy = f32(dy / mD);
        const slen2 = f32(f32(sdx * sdx) + f32(sdy * sdy));
        const slen = f32(Math.sqrt(slen2));
        const gx = f32(sdx / slen);
        const gy = f32(sdy / slen);
        const ug = f32(f32(gx * gx) - f32(gy * gy));
        const vg = f32(f32(f32(2.0) * gx) * gy);
        const x0 = clampf(f32(Math.floor(f32(minX - rad)) - f32(1.0)), 0.0, f32(W - 1)) | 0;
        const x1 = clampf(f32(Math.floor(f32(maxX + rad)) + f32(1.0)), 0.0, f32(W - 1)) | 0;
        const y0 = clampf(f32(Math.floor(f32(minY - rad)) - f32(1.0)), 0.0, f32(H - 1)) | 0;
        const y1 = clampf(f32(Math.floor(f32(maxY + rad)) + f32(1.0)), 0.0, f32(H - 1)) | 0;
        const invR2 = f32(f32(1.0) / f32(rad * rad));
        const invMSlen2 = f32(f32(1.0) / f32(mD * slen2));
        for (let py = y0; py <= y1; py++) {
            const row = py * W;
            const ey0 = f32(f32(py) - ay);
            for (let px = x0; px <= x1; px++) {
                const ex0 = f32(f32(px) - ax);
                const t = clampf(f32(f32(f32(ex0 * sdx) + f32(ey0 * sdy)) * invMSlen2), 0.0, 1.0);
                const ex = f32(ex0 - f32(t * dx));
                const ey = f32(ey0 - f32(t * dy));
                const d2 = f32(f32(ex * ex) + f32(ey * ey));
                const q = f32(f32(1.0) - f32(d2 * invR2));
                if (q <= 0.0)
                    continue;
                const w = f32(f32(q * q) * strength);
                const idx = row + px;
                gu[idx] = f32(gu[idx] + f32(w * ug));
                gv[idx] = f32(gv[idx] + f32(w * vg));
                if (w > gw[idx])
                    gw[idx] = w;
            }
        }
    }
    for (let i = 0; i < N; i++) {
        let alpha = gw[i];
        if (alpha <= f32(1e-6))
            continue;
        if (alpha > f32(1.0))
            alpha = f32(1.0);
        const gLen = f32(Math.sqrt(f32(f32(gu[i] * gu[i]) + f32(gv[i] * gv[i]))));
        if (gLen <= f32(1e-7))
            continue;
        const ug = f32(gu[i] / gLen);
        const vg = f32(gv[i] / gLen);
        const tx0 = txIo[i];
        const ty0 = tyIo[i];
        const u0 = f32(f32(f32(f32(2.0) * tx0) * tx0) - f32(1.0));
        const v0 = f32(f32(f32(2.0) * tx0) * ty0);
        const oneMinus = f32(f32(1.0) - alpha);
        let um = f32(f32(oneMinus * u0) + f32(alpha * ug));
        let vm = f32(f32(oneMinus * v0) + f32(alpha * vg));
        const dot = f32(f32(u0 * ug) + f32(v0 * vg));
        if (dot < f32(-0.85)) {
            const tS = clampf(f32(f32(f32(-0.85) - dot) / f32(0.15)), 0.0, 1.0);
            const ramp = f32(f32(tS * tS) * f32(f32(3.0) - f32(f32(2.0) * tS)));
            const cs = f32(f32(v0 * ug) - f32(u0 * vg)) < 0.0 ? f32(-1.0) : f32(1.0);
            const sw = f32(f32(f32(f32(f32(f32(4.0) * alpha) * oneMinus) * f32(0.20)) * ramp) * cs);
            um = f32(um + f32(sw * f32(-vg)));
            vm = f32(vm + f32(sw * ug));
        }
        const mlen = f32(Math.sqrt(f32(f32(um * um) + f32(vm * vm))));
        if (mlen > f32(1e-7)) {
            const un = clampf(f32(um / mlen), -1.0, 1.0);
            const tx = f32(Math.sqrt(clampf(f32(f32(0.5) * f32(f32(1.0) + un)), 0.0, 1.0)));
            let ty = f32(Math.sqrt(clampf(f32(f32(0.5) * f32(f32(1.0) - un)), 0.0, 1.0)));
            if (vm < 0.0)
                ty = f32(-ty);
            txIo[i] = tx;
            tyIo[i] = ty;
        }
        if (alpha > cohIo[i])
            cohIo[i] = alpha;
    }
}
export function computeDetailMapTs(gray, W, H, autoStrength, brushSegs, nBrushSegs) {
    const N = dimsValid(W, H) ? W * H : 0;
    const detailOut = new Float32Array(N);
    if (N === 0)
        return detailOut;
    const autoStr = cleanf(autoStrength, 0.0, 0.0, 1.0);
    if (gray && gray.length >= N && autoStr > f32(0.001)) {
        const useHalf = W >= 64 && H >= 64;
        const Wt = useHalf ? (W + 1) >> 1 : W;
        const Ht = useHalf ? (H + 1) >> 1 : H;
        const Nt = Wt * Ht;
        const lum = new Float32Array(Nt);
        const sm = new Float32Array(Nt);
        const tmp = new Float32Array(Nt);
        const jxx = new Float32Array(Nt);
        const jxy = new Float32Array(Nt);
        const jyy = new Float32Array(Nt);
        const acc = new Float64Array(Wt);
        if (useHalf) {
            const inv1020 = f32(f32(1.0) / f32(1020.0));
            for (let y2 = 0; y2 < Ht; y2++) {
                const y0 = y2 * 2;
                const y1 = y0 + 1 < H ? y0 + 1 : H - 1;
                const r0 = y0 * W;
                const r1 = y1 * W;
                const dst = y2 * Wt;
                for (let x2 = 0; x2 < Wt; x2++) {
                    const x0 = x2 * 2;
                    const x1 = x0 + 1 < W ? x0 + 1 : W - 1;
                    lum[dst + x2] = f32(f32(gray[r0 + x0] + gray[r0 + x1] + gray[r1 + x0] + gray[r1 + x1]) * inv1020);
                }
            }
        }
        else {
            const inv255 = f32(f32(1.0) / f32(255.0));
            for (let i = 0; i < Nt; i++)
                lum[i] = f32(f32(gray[i]) * inv255);
        }
        gaussianBlurF32(lum, sm, tmp, acc, Wt, Ht, useHalf ? f32(0.5) : f32(1.0));
        const gScale = useHalf ? f32(1.0 / 64.0) : f32(1.0 / 32.0);
        for (let y = 0; y < Ht; y++) {
            const ym = y > 0 ? y - 1 : 0;
            const yp = y < Ht - 1 ? y + 1 : Ht - 1;
            const rM = ym * Wt;
            const r0 = y * Wt;
            const rP = yp * Wt;
            for (let x = 0; x < Wt; x++) {
                const xm = x > 0 ? x - 1 : 0;
                const xp = x < Wt - 1 ? x + 1 : Wt - 1;
                const gx = f32(f32(f32(f32(f32(3.0) * f32(sm[rM + xp] - sm[rM + xm])) +
                    f32(f32(10.0) * f32(sm[r0 + xp] - sm[r0 + xm]))) + f32(f32(3.0) * f32(sm[rP + xp] - sm[rP + xm]))) * gScale);
                const gy = f32(f32(f32(f32(f32(3.0) * f32(sm[rP + xm] - sm[rM + xm])) +
                    f32(f32(10.0) * f32(sm[rP + x] - sm[rM + x]))) + f32(f32(3.0) * f32(sm[rP + xp] - sm[rM + xp]))) * gScale);
                const idx = r0 + x;
                jxx[idx] = f32(gx * gx);
                jxy[idx] = f32(gx * gy);
                jyy[idx] = f32(gy * gy);
            }
        }
        const b1 = useHalf ? f32(1.2) : f32(2.4);
        gaussianBlurF32(jxx, lum, tmp, acc, Wt, Ht, b1);
        jxx.set(lum);
        gaussianBlurF32(jxy, lum, tmp, acc, Wt, Ht, b1);
        jxy.set(lum);
        gaussianBlurF32(jyy, lum, tmp, acc, Wt, Ht, b1);
        jyy.set(lum);
        for (let i = 0; i < Nt; i++) {
            const a = jxx[i] > 0.0 ? jxx[i] : 0.0;
            const b = jxy[i];
            const c = jyy[i] > 0.0 ? jyy[i] : 0.0;
            const diff = f32(a - c);
            const disc = f32(Math.sqrt(f32(f32(diff * diff) + f32(f32(4.0) * f32(b * b)))));
            const lam2 = f32(f32(0.5) * f32(f32(a + c) - disc));
            lum[i] = lam2 > 0.0 ? f32(Math.sqrt(lam2)) : f32(0.0);
        }
        gaussianBlurF32(lum, sm, tmp, acc, Wt, Ht, useHalf ? f32(2.25) : f32(4.5));
        const scaleA = f32(autoStr * f32(0.62));
        for (let i = 0; i < Nt; i++) {
            const t = clampf(f32(f32(sm[i] - f32(0.0085)) / f32(0.0235)), 0.0, 1.0);
            lum[i] = f32(f32(f32(t * t) * f32(f32(3.0) - f32(f32(2.0) * t))) * scaleA);
        }
        if (useHalf) {
            upsampleHalf1Ch(lum, Wt, Ht, detailOut, W, H);
        }
        else {
            detailOut.set(lum);
        }
    }
    if (brushSegs && nBrushSegs > 0 && brushSegs.length >= nBrushSegs * 6) {
        const count = nBrushSegs > 16384 ? 16384 : nBrushSegs;
        for (let s = 0; s < count; s++) {
            const o = s * 6;
            const ax = f32(brushSegs[o + 0]);
            const ay = f32(brushSegs[o + 1]);
            const bx = f32(brushSegs[o + 2]);
            const by = f32(brushSegs[o + 3]);
            if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by))
                continue;
            const rad = cleanf(brushSegs[o + 4], 42.0, 4.0, 512.0);
            const strength = cleanf(brushSegs[o + 5], 1.0, 0.0, 1.0);
            if (strength <= 0.0)
                continue;
            const minX = ax < bx ? ax : bx;
            const maxX = ax > bx ? ax : bx;
            const minY = ay < by ? ay : by;
            const maxY = ay > by ? ay : by;
            if (f32(maxX + rad) < 0.0 ||
                f32(minX - rad) > f32(W - 1) ||
                f32(maxY + rad) < 0.0 ||
                f32(minY - rad) > f32(H - 1)) {
                continue;
            }
            const dx = f32(bx - ax);
            const dy = f32(by - ay);
            if (!Number.isFinite(dx) || !Number.isFinite(dy))
                continue;
            const absDx = Math.abs(dx);
            const absDy = Math.abs(dy);
            const mD = absDx > absDy ? absDx : absDy;
            const sdx = mD > f32(1e-3) ? f32(dx / mD) : f32(0.0);
            const sdy = mD > f32(1e-3) ? f32(dy / mD) : f32(0.0);
            const slen2 = f32(f32(sdx * sdx) + f32(sdy * sdy));
            const invMSlen2 = mD > f32(1e-3) ? f32(f32(1.0) / f32(mD * slen2)) : f32(0.0);
            const x0 = clampf(f32(Math.floor(f32(minX - rad)) - f32(1.0)), 0.0, f32(W - 1)) | 0;
            const x1 = clampf(f32(Math.floor(f32(maxX + rad)) + f32(1.0)), 0.0, f32(W - 1)) | 0;
            const y0 = clampf(f32(Math.floor(f32(minY - rad)) - f32(1.0)), 0.0, f32(H - 1)) | 0;
            const y1 = clampf(f32(Math.floor(f32(maxY + rad)) + f32(1.0)), 0.0, f32(H - 1)) | 0;
            const invR2 = f32(f32(1.0) / f32(rad * rad));
            for (let py = y0; py <= y1; py++) {
                const row = py * W;
                const ey0 = f32(f32(py) - ay);
                for (let px = x0; px <= x1; px++) {
                    const ex0 = f32(f32(px) - ax);
                    const t = mD > f32(1e-3) ? clampf(f32(f32(f32(ex0 * sdx) + f32(ey0 * sdy)) * invMSlen2), 0.0, 1.0) : f32(0.0);
                    const ex = f32(ex0 - f32(t * dx));
                    const ey = f32(ey0 - f32(t * dy));
                    const d2 = f32(f32(ex * ex) + f32(ey * ey));
                    const q = f32(f32(1.0) - f32(d2 * invR2));
                    if (q <= 0.0)
                        continue;
                    const w = f32(f32(q * q) * strength);
                    const idx = row + px;
                    if (w > detailOut[idx])
                        detailOut[idx] = w;
                }
            }
        }
    }
    return detailOut;
}
function sampleAlignedDir(txF, tyF, W, H, x, y, rx, ry, cosOff, sinOff, isRot, out) {
    let ix;
    let iy;
    let ix1;
    let iy1;
    let fx;
    let fy;
    if (x >= 0.0 && y >= 0.0 && x < f32(W - 1) && y < f32(H - 1)) {
        ix = x | 0;
        iy = y | 0;
        ix1 = ix + 1;
        iy1 = iy + 1;
        fx = f32(x - f32(ix));
        fy = f32(y - f32(iy));
    }
    else {
        const maxX = W > 1 ? f32(f32(W - 1) - f32(1e-3)) : f32(0.0);
        const maxY = H > 1 ? f32(f32(H - 1) - f32(1e-3)) : f32(0.0);
        const cx = clampf(x, 0.0, maxX);
        const cy = clampf(y, 0.0, maxY);
        ix = Math.floor(cx) | 0;
        iy = Math.floor(cy) | 0;
        ix1 = ix + 1 < W ? ix + 1 : W - 1;
        iy1 = iy + 1 < H ? iy + 1 : H - 1;
        fx = f32(cx - f32(ix));
        fy = f32(cy - f32(iy));
    }
    const r0 = iy * W;
    const r1 = iy1 * W;
    const idxs = [r0 + ix, r0 + ix1, r1 + ix, r1 + ix1];
    const mfx = f32(1.0 - fx);
    const mfy = f32(1.0 - fy);
    const ws = [f32(mfx * mfy), f32(fx * mfy), f32(mfx * fy), f32(fx * fy)];
    let ax = f32(0.0);
    let ay = f32(0.0);
    if (!isRot) {
        for (let k = 0; k < 4; k++) {
            let vx = txF[idxs[k]];
            let vy = tyF[idxs[k]];
            if (f32(f32(vx * rx) + f32(vy * ry)) < 0.0) {
                vx = f32(-vx);
                vy = f32(-vy);
            }
            ax = f32(ax + f32(ws[k] * vx));
            ay = f32(ay + f32(ws[k] * vy));
        }
    }
    else {
        for (let k = 0; k < 4; k++) {
            const vx0 = txF[idxs[k]];
            const vy0 = tyF[idxs[k]];
            let vx = f32(f32(vx0 * cosOff) - f32(vy0 * sinOff));
            let vy = f32(f32(vx0 * sinOff) + f32(vy0 * cosOff));
            if (f32(f32(vx * rx) + f32(vy * ry)) < 0.0) {
                vx = f32(-vx);
                vy = f32(-vy);
            }
            ax = f32(ax + f32(ws[k] * vx));
            ay = f32(ay + f32(ws[k] * vy));
        }
    }
    const ln = f32(Math.sqrt(f32(f32(ax * ax) + f32(ay * ay))));
    if (ln > f32(1e-6)) {
        out[0] = f32(ax / ln);
        out[1] = f32(ay / ln);
    }
    else {
        out[0] = rx;
        out[1] = ry;
    }
}
function sampleScalarBilinear(arr, W, H, x, y) {
    if (!(x >= 0.0 && y >= 0.0 && x < W - 1 && y < H - 1)) {
        const ix = clampf(Math.floor(f32(x + f32(0.5))), 0.0, W - 1) | 0;
        const iy = clampf(Math.floor(f32(y + f32(0.5))), 0.0, H - 1) | 0;
        return arr[iy * W + ix];
    }
    const ix = Math.floor(x) | 0;
    const iy = Math.floor(y) | 0;
    const fx = f32(x - ix);
    const fy = f32(y - iy);
    const idx = iy * W + ix;
    const top = f32(arr[idx] + f32(fx * f32(arr[idx + 1] - arr[idx])));
    const bot = f32(arr[idx + W] + f32(fx * f32(arr[idx + W + 1] - arr[idx + W])));
    return f32(top + f32(fy * f32(bot - top)));
}
function gridHasNeighborO1(x, y, minD2, invCell, gw, gh, head, nodeX, nodeY, nodeNext, nodeSid, nodeStepId, curSid, curStepId, selfIgnoreSteps) {
    const gx = Math.floor(f32(x * invCell)) | 0;
    const gy = Math.floor(f32(y * invCell)) | 0;
    const y0 = gy > 0 ? gy - 1 : 0;
    const y1 = gy + 1 < gh ? gy + 1 : gh - 1;
    const x0 = gx > 0 ? gx - 1 : 0;
    const x1 = gx + 1 < gw ? gx + 1 : gw - 1;
    for (let ny = y0; ny <= y1; ny++) {
        const row = ny * gw;
        for (let nx = x0; nx <= x1; nx++) {
            let idx = head[row + nx];
            while (idx >= 0) {
                if (nodeSid[idx] === curSid) {
                    let ds = curStepId - nodeStepId[idx];
                    if (ds < 0)
                        ds = -ds;
                    if (ds < selfIgnoreSteps) {
                        idx = nodeNext[idx];
                        continue;
                    }
                }
                const ddx = f32(nodeX[idx] - x);
                const ddy = f32(nodeY[idx] - y);
                if (f32(f32(ddx * ddx) + f32(ddy * ddy)) < minD2)
                    return true;
                idx = nodeNext[idx];
            }
        }
    }
    return false;
}
export function traceStreamlinesTs(txF, tyF, toneF, detailF, W, H, pitchPx, dTestRatio, stepPx, minLenPx, darkGate, angleOffsetDeg, maxPts, maxStrokes) {
    const outXy = new Float32Array(maxPts * 2);
    const outOffsets = new Int32Array(maxStrokes + 1);
    if (!dimsValid(W, H) ||
        !Number.isFinite(pitchPx) ||
        !Number.isFinite(dTestRatio) ||
        !Number.isFinite(stepPx) ||
        !Number.isFinite(minLenPx) ||
        !Number.isFinite(darkGate) ||
        !Number.isFinite(angleOffsetDeg) ||
        pitchPx < 1.5 ||
        pitchPx > 128.0 ||
        stepPx < 0.25 ||
        stepPx > 32.0 ||
        !Number.isInteger(maxPts) ||
        maxPts < 64 ||
        maxPts > 16777216 ||
        !Number.isInteger(maxStrokes) ||
        maxStrokes < 4 ||
        maxStrokes > 4194304 ||
        txF.length < W * H ||
        tyF.length < W * H ||
        toneF.length < W * H ||
        (detailF !== null && detailF.length < W * H)) {
        return { outXy, outOffsets, count: 0 };
    }
    const dSep = f32(pitchPx);
    const testRatio = clampf(f32(dTestRatio), f32(0.35), f32(0.95));
    const offRad = f32(f32(angleOffsetDeg) * f32(BV_PI / f32(180.0)));
    const [sinOff, cosOff] = bvSincosf(offRad);
    const isRot = Math.abs(f32(angleOffsetDeg)) > f32(1e-4);
    const step = f32(stepPx);
    const dg = f32(darkGate);
    const cellSz = dSep;
    const invCell = f32(f32(1.0) / cellSz);
    const gw = (Math.floor(f32(f32(W) * invCell)) | 0) + 2;
    const gh = (Math.floor(f32(f32(H) * invCell)) | 0) + 2;
    if (gw <= 0 || gh <= 0 || gw * gh > BV_MAX_PIXELS)
        return { outXy, outOffsets, count: 0 };
    const nodeCap = maxPts + 4100;
    const head = new Int32Array(gw * gh).fill(-1);
    const nodeX = new Float32Array(nodeCap);
    const nodeY = new Float32Array(nodeCap);
    const nodeNext = new Int32Array(nodeCap);
    const nodeSid = new Int32Array(nodeCap);
    const nodeStepId = new Int32Array(nodeCap);
    const candCells = new Int32Array(4100);
    const tmpFwd = new Float32Array(2048 * 2);
    const tmpBwd = new Float32Array(2048 * 2);
    const seedCap = Math.min(maxPts, 262144);
    const gridXy = new Float32Array(seedCap * 2);
    const sideXy = new Float32Array(seedCap * 2);
    let sqh = 0;
    let sqt = 0;
    let sqCnt = 0;
    let gqh = 0;
    let gqt = 0;
    const seedStep = detailF ? f32(dSep * f32(0.88)) : f32(dSep * f32(1.15));
    let nxS = Math.floor(f32(W / seedStep)) | 0;
    let nyS = Math.floor(f32(H / seedStep)) | 0;
    if (nxS < 1)
        nxS = 1;
    if (nyS < 1)
        nyS = 1;
    if (sqCnt < seedCap) {
        sideXy[2 * sqt] = f32(f32(0.5) * W);
        sideXy[2 * sqt + 1] = f32(f32(0.5) * H);
        sqt++;
        if (sqt === seedCap)
            sqt = 0;
        sqCnt++;
    }
    for (let j = 0; j < nyS && gqt < seedCap; j++) {
        const sy = f32(f32(j + 0.5) * seedStep);
        if (sy < 1.0 || sy >= H - 1)
            continue;
        for (let i = 0; i < nxS && gqt < seedCap; i++) {
            const sx = f32(f32(i + 0.5) * seedStep);
            if (sx < 1.0 || sx >= W - 1)
                continue;
            if (dg > 0.0) {
                const detG = detailF ? clampf(sampleScalarBilinear(detailF, W, H, sx, sy), 0.0, 1.0) : f32(0.0);
                const effGate = clampf(f32(dg - (detG > f32(0.65) ? f32(f32(f32(detG - f32(0.65)) / f32(0.35)) * f32(0.14)) : f32(0.0))), f32(0.08), f32(0.96));
                if (sampleScalarBilinear(toneF, W, H, sx, sy) < effGate)
                    continue;
            }
            gridXy[2 * gqt] = sx;
            gridXy[2 * gqt + 1] = sy;
            gqt++;
        }
    }
    let nPtsUsed = 0;
    let nNodes = 0;
    let nStrokes = 0;
    outOffsets[0] = 0;
    const selfIgnoreSteps = (Math.floor(f32(f32(f32(3.2) * dSep) / step)) | 0) + 2;
    const maxBrightSteps = (Math.floor(f32(f32(f32(1.5) * dSep) / step)) | 0) + 2;
    let minPts = (Math.floor(f32(f32(minLenPx) / step)) | 0) + 1;
    if (minPts < 3)
        minPts = 3;
    let seedStride = Math.floor(f32(f32(dSep * f32(0.95)) / step)) | 0;
    if (seedStride < 2)
        seedStride = 2;
    const d1 = new Float32Array(2);
    const d2 = new Float32Array(2);
    while ((sqCnt > 0 || gqh < gqt) && nStrokes < maxStrokes && nPtsUsed + 8 < maxPts) {
        let sx;
        let sy;
        if (sqCnt > 0) {
            sx = sideXy[2 * sqh];
            sy = sideXy[2 * sqh + 1];
            sqh++;
            if (sqh === seedCap)
                sqh = 0;
            sqCnt--;
        }
        else {
            sx = gridXy[2 * gqh];
            sy = gridXy[2 * gqh + 1];
            gqh++;
        }
        if (!(sx >= 1.0 && sy >= 1.0 && sx < W - 1 && sy < H - 1))
            continue;
        const detS = detailF ? clampf(sampleScalarBilinear(detailF, W, H, sx, sy), 0.0, 1.0) : f32(0.0);
        const locSepS = f32(dSep / f32(f32(1.0) + f32(f32(0.58) * detS)));
        if (dg > 0.0) {
            const effGate = clampf(f32(dg - (detS > f32(0.65) ? f32(f32(f32(detS - f32(0.65)) / f32(0.35)) * f32(0.14)) : f32(0.0))), f32(0.08), f32(0.96));
            if (sampleScalarBilinear(toneF, W, H, sx, sy) < effGate)
                continue;
        }
        if (gridHasNeighborO1(sx, sy, f32(f32(locSepS * locSepS) * f32(0.88)), invCell, gw, gh, head, nodeX, nodeY, nodeNext, nodeSid, nodeStepId, -1, 0, selfIgnoreSteps)) {
            continue;
        }
        const ix0 = clampf(Math.floor(sx), 0.0, W - 1) | 0;
        const iy0 = clampf(Math.floor(sy), 0.0, H - 1) | 0;
        const tx0 = txF[iy0 * W + ix0];
        const ty0 = tyF[iy0 * W + ix0];
        const initDx = isRot ? f32(f32(tx0 * cosOff) - f32(ty0 * sinOff)) : tx0;
        const initDy = isRot ? f32(f32(tx0 * sinOff) + f32(ty0 * cosOff)) : ty0;
        const sid = nStrokes;
        const savedNodes = nNodes;
        let candCnt = 0;
        {
            const gx = Math.floor(f32(sx * invCell)) | 0;
            const gy = Math.floor(f32(sy * invCell)) | 0;
            if (gx >= 0 && gx < gw && gy >= 0 && gy < gh && nNodes < nodeCap) {
                const cell = gy * gw + gx;
                nodeX[nNodes] = sx;
                nodeY[nNodes] = sy;
                nodeNext[nNodes] = head[cell];
                nodeSid[nNodes] = sid;
                nodeStepId[nNodes] = 0;
                head[cell] = nNodes;
                candCells[candCnt++] = cell;
                nNodes++;
            }
        }
        let nF = 0;
        let nB = 0;
        for (let dir = 0; dir < 2; dir++) {
            const buf = dir === 0 ? tmpFwd : tmpBwd;
            let rx = dir === 0 ? initDx : f32(-initDx);
            let ry = dir === 0 ? initDy : f32(-initDy);
            let px = sx;
            let py = sy;
            let cnt = 0;
            let brightRun = 0;
            const maxHalf = 2048;
            for (let st = 0; st < maxHalf; st++) {
                sampleAlignedDir(txF, tyF, W, H, px, py, rx, ry, cosOff, sinOff, isRot, d1);
                const mx = f32(px + f32(f32(0.5) * f32(step * d1[0])));
                const my = f32(py + f32(f32(0.5) * f32(step * d1[1])));
                if (!(mx >= 0.5 && my >= 0.5 && mx < f32(f32(W - 1) - 0.5) && my < f32(f32(H - 1) - 0.5)))
                    break;
                sampleAlignedDir(txF, tyF, W, H, mx, my, d1[0], d1[1], cosOff, sinOff, isRot, d2);
                if (!(f32(f32(d2[0] * rx) + f32(d2[1] * ry)) >= f32(0.65)))
                    break;
                const nx = f32(px + f32(step * d2[0]));
                const ny = f32(py + f32(step * d2[1]));
                if (!(nx >= 0.5 && ny >= 0.5 && nx < f32(f32(W - 1) - 0.5) && ny < f32(f32(H - 1) - 0.5)))
                    break;
                const detN = detailF ? clampf(sampleScalarBilinear(detailF, W, H, nx, ny), 0.0, 1.0) : f32(0.0);
                const locSep = f32(dSep / f32(f32(1.0) + f32(f32(0.58) * detN)));
                const locTest = f32(locSep * testRatio);
                const locTest2 = f32(locTest * locTest);
                if (dg > 0.0) {
                    const effGate = clampf(f32(dg - (detN > f32(0.65) ? f32(f32(f32(detN - f32(0.65)) / f32(0.35)) * f32(0.14)) : f32(0.0))), f32(0.08), f32(0.96));
                    const tVal = sampleScalarBilinear(toneF, W, H, nx, ny);
                    if (tVal < f32(effGate * f32(0.85))) {
                        brightRun++;
                        if (brightRun > maxBrightSteps)
                            break;
                    }
                    else {
                        brightRun = 0;
                    }
                }
                const stepId = dir === 0 ? cnt + 1 : -(cnt + 1);
                if (gridHasNeighborO1(nx, ny, locTest2, invCell, gw, gh, head, nodeX, nodeY, nodeNext, nodeSid, nodeStepId, sid, stepId, selfIgnoreSteps)) {
                    break;
                }
                buf[2 * cnt] = nx;
                buf[2 * cnt + 1] = ny;
                cnt++;
                const gx = Math.floor(f32(nx * invCell)) | 0;
                const gy = Math.floor(f32(ny * invCell)) | 0;
                if (gx >= 0 && gx < gw && gy >= 0 && gy < gh && nNodes < nodeCap && candCnt < 4100) {
                    const cell = gy * gw + gx;
                    nodeX[nNodes] = nx;
                    nodeY[nNodes] = ny;
                    nodeNext[nNodes] = head[cell];
                    nodeSid[nNodes] = sid;
                    nodeStepId[nNodes] = stepId;
                    head[cell] = nNodes;
                    candCells[candCnt++] = cell;
                    nNodes++;
                }
                px = nx;
                py = ny;
                rx = d2[0];
                ry = d2[1];
            }
            if (dir === 0)
                nF = cnt;
            else
                nB = cnt;
        }
        const total = nB + 1 + nF;
        if (total < minPts || nPtsUsed + total > maxPts) {
            for (let k = candCnt - 1; k >= 0; k--) {
                const idx = savedNodes + k;
                head[candCells[k]] = nodeNext[idx];
            }
            nNodes = savedNodes;
            continue;
        }
        const startIdx = nPtsUsed;
        for (let k = nB - 1; k >= 0; k--) {
            outXy[2 * nPtsUsed] = tmpBwd[2 * k];
            outXy[2 * nPtsUsed + 1] = tmpBwd[2 * k + 1];
            nPtsUsed++;
        }
        outXy[2 * nPtsUsed] = sx;
        outXy[2 * nPtsUsed + 1] = sy;
        nPtsUsed++;
        for (let k = 0; k < nF; k++) {
            outXy[2 * nPtsUsed] = tmpFwd[2 * k];
            outXy[2 * nPtsUsed + 1] = tmpFwd[2 * k + 1];
            nPtsUsed++;
        }
        for (let idx = startIdx + seedStride; idx + 1 < nPtsUsed && sqCnt + 2 <= seedCap; idx += seedStride) {
            const px = outXy[2 * idx];
            const py = outXy[2 * idx + 1];
            const ddx = f32(outXy[2 * (idx + 1)] - outXy[2 * (idx - 1)]);
            const ddy = f32(outXy[2 * (idx + 1) + 1] - outXy[2 * (idx - 1) + 1]);
            const ln = f32(Math.sqrt(f32(f32(ddx * ddx) + f32(ddy * ddy))));
            if (ln > f32(1e-5)) {
                const nx = f32(-ddy / ln);
                const ny = f32(ddx / ln);
                const detP = detailF ? clampf(sampleScalarBilinear(detailF, W, H, px, py), 0.0, 1.0) : f32(0.0);
                const off = f32(f32(dSep / f32(f32(1.0) + f32(f32(0.58) * detP))) * f32(1.01));
                sideXy[2 * sqt] = f32(px + f32(nx * off));
                sideXy[2 * sqt + 1] = f32(py + f32(ny * off));
                sqt++;
                if (sqt === seedCap)
                    sqt = 0;
                sideXy[2 * sqt] = f32(px - f32(nx * off));
                sideXy[2 * sqt + 1] = f32(py - f32(ny * off));
                sqt++;
                if (sqt === seedCap)
                    sqt = 0;
                sqCnt += 2;
            }
        }
        nStrokes++;
        outOffsets[nStrokes] = nPtsUsed;
    }
    return { outXy, outOffsets, count: nStrokes };
}
function fitCubicRec(ptsXy, ptsBase, rads, radsBase, i0, i1, curveTol, widthTol, depth, outCubics, state, maxOut, tBuf) {
    const m = i1 - i0 + 1;
    if (m < 2 || state.nOut >= maxOut)
        return;
    const p0x = ptsXy[ptsBase + 2 * i0];
    const p0y = ptsXy[ptsBase + 2 * i0 + 1];
    const p3x = ptsXy[ptsBase + 2 * i1];
    const p3y = ptsXy[ptsBase + 2 * i1 + 1];
    const r0 = rads[radsBase + i0];
    const r3 = rads[radsBase + i1];
    if (m === 2) {
        const o = state.nOut * 10;
        outCubics[o + 0] = p0x;
        outCubics[o + 1] = p0y;
        outCubics[o + 2] = f32(p0x + f32(f32(p3x - p0x) * f32(1.0 / 3.0)));
        outCubics[o + 3] = f32(p0y + f32(f32(p3y - p0y) * f32(1.0 / 3.0)));
        outCubics[o + 4] = f32(p0x + f32(f32(p3x - p0x) * f32(2.0 / 3.0)));
        outCubics[o + 5] = f32(p0y + f32(f32(p3y - p0y) * f32(2.0 / 3.0)));
        outCubics[o + 6] = p3x;
        outCubics[o + 7] = p3y;
        outCubics[o + 8] = r0;
        outCubics[o + 9] = r3;
        state.nOut++;
        return;
    }
    tBuf[0] = 0.0;
    for (let k = 1; k < m; k++) {
        const dx = f32(ptsXy[ptsBase + 2 * (i0 + k)] - ptsXy[ptsBase + 2 * (i0 + k - 1)]);
        const dy = f32(ptsXy[ptsBase + 2 * (i0 + k) + 1] - ptsXy[ptsBase + 2 * (i0 + k - 1) + 1]);
        tBuf[k] = f32(tBuf[k - 1] + f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy)))));
    }
    const tot = tBuf[m - 1];
    if (tot < f32(1e-6))
        return;
    const invTot = f32(f32(1.0) / tot);
    for (let k = 0; k < m; k++)
        tBuf[k] = f32(tBuf[k] * invTot);
    const ek = m - 1 < 3 ? m - 1 : 3;
    const v1x = f32(ptsXy[ptsBase + 2 * (i0 + ek)] - p0x);
    const v1y = f32(ptsXy[ptsBase + 2 * (i0 + ek) + 1] - p0y);
    const v2x = f32(ptsXy[ptsBase + 2 * (i1 - ek)] - p3x);
    const v2y = f32(ptsXy[ptsBase + 2 * (i1 - ek) + 1] - p3y);
    const l1 = f32(Math.sqrt(f32(f32(v1x * v1x) + f32(v1y * v1y))));
    const l2 = f32(Math.sqrt(f32(f32(v2x * v2x) + f32(v2y * v2y))));
    const t1x = l1 > f32(1e-6) ? f32(v1x / l1) : f32(1.0);
    const t1y = l1 > f32(1e-6) ? f32(v1y / l1) : f32(0.0);
    const t2x = l2 > f32(1e-6) ? f32(v2x / l2) : f32(-1.0);
    const t2y = l2 > f32(1e-6) ? f32(v2y / l2) : f32(0.0);
    let c00 = 0.0;
    let c01 = 0.0;
    let c11 = 0.0;
    let x0 = 0.0;
    let x1 = 0.0;
    for (let k = 0; k < m; k++) {
        const t = tBuf[k];
        const mt = 1.0 - t;
        const b0 = mt * mt * mt;
        const b1 = 3.0 * mt * mt * t;
        const b2 = 3.0 * mt * t * t;
        const b3 = t * t * t;
        const a1x = b1 * t1x;
        const a1y = b1 * t1y;
        const a2x = b2 * t2x;
        const a2y = b2 * t2y;
        c00 += a1x * a1x + a1y * a1y;
        c01 += a1x * a2x + a1y * a2y;
        c11 += a2x * a2x + a2y * a2y;
        const rx = ptsXy[ptsBase + 2 * (i0 + k)] - (b0 + b1) * p0x - (b2 + b3) * p3x;
        const ry = ptsXy[ptsBase + 2 * (i0 + k) + 1] - (b0 + b1) * p0y - (b2 + b3) * p3y;
        x0 += a1x * rx + a1y * ry;
        x1 += a2x * rx + a2y * ry;
    }
    const det = c00 * c11 - c01 * c01;
    const dxC = f32(p3x - p0x);
    const dyC = f32(p3y - p0y);
    const chord = f32(Math.sqrt(f32(f32(dxC * dxC) + f32(dyC * dyC))));
    const defA = chord / 3.0;
    let a1 = Math.abs(det) > 1e-9 ? (c11 * x0 - c01 * x1) / det : defA;
    let a2 = Math.abs(det) > 1e-9 ? (c00 * x1 - c01 * x0) / det : defA;
    const segEps = 1e-6 * (chord > 1.0 ? chord : 1.0);
    if (a1 < segEps || a2 < segEps || a1 > chord * 1.5 || a2 > chord * 1.5) {
        a1 = defA;
        a2 = defA;
    }
    const p1x = f32(p0x + f32(t1x * a1));
    const p1y = f32(p0y + f32(t1y * a1));
    const p2x = f32(p3x + f32(t2x * a2));
    const p2y = f32(p3y + f32(t2y * a2));
    let maxErr = f32(-1.0);
    let maxWErr = f32(-1.0);
    let maxI = 0;
    let wI = 0;
    for (let k = 0; k < m; k++) {
        const t = tBuf[k];
        const mt = f32(1.0 - t);
        const mt2 = f32(mt * mt);
        const t2 = f32(t * t);
        const ex0 = f32(f32(mt2 * mt) * p0x);
        const ex1 = f32(f32(f32(f32(3.0) * mt2) * t) * p1x);
        const ex2 = f32(f32(f32(f32(3.0) * mt) * t2) * p2x);
        const ex3 = f32(f32(t2 * t) * p3x);
        const ex = f32(f32(f32(ex0 + ex1) + ex2) + ex3);
        const ey0 = f32(f32(mt2 * mt) * p0y);
        const ey1 = f32(f32(f32(f32(3.0) * mt2) * t) * p1y);
        const ey2 = f32(f32(f32(f32(3.0) * mt) * t2) * p2y);
        const ey3 = f32(f32(t2 * t) * p3y);
        const ey = f32(f32(f32(ey0 + ey1) + ey2) + ey3);
        const dx = f32(ptsXy[ptsBase + 2 * (i0 + k)] - ex);
        const dy = f32(ptsXy[ptsBase + 2 * (i0 + k) + 1] - ey);
        const err = f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy))));
        if (err > maxErr) {
            maxErr = err;
            maxI = k;
        }
        const we = f32(Math.abs(f32(rads[radsBase + i0 + k] - f32(f32(mt * r0) + f32(t * r3)))));
        if (we > maxWErr) {
            maxWErr = we;
            wI = k;
        }
    }
    if ((maxErr <= curveTol && maxWErr <= widthTol) || m <= 4 || depth >= 10) {
        const o = state.nOut * 10;
        outCubics[o + 0] = p0x;
        outCubics[o + 1] = p0y;
        outCubics[o + 2] = p1x;
        outCubics[o + 3] = p1y;
        outCubics[o + 4] = p2x;
        outCubics[o + 5] = p2y;
        outCubics[o + 6] = p3x;
        outCubics[o + 7] = p3y;
        outCubics[o + 8] = r0;
        outCubics[o + 9] = r3;
        state.nOut++;
        return;
    }
    const cDen = curveTol > f32(1e-6) ? curveTol : f32(1e-6);
    const wDen = widthTol > f32(1e-6) ? widthTol : f32(1e-6);
    let split = f32(maxErr / cDen) >= f32(maxWErr / wDen) ? maxI : wI;
    if (split < 2)
        split = 2;
    if (split > m - 3)
        split = m - 3;
    fitCubicRec(ptsXy, ptsBase, rads, radsBase, i0, i0 + split, curveTol, widthTol, depth + 1, outCubics, state, maxOut, tBuf);
    fitCubicRec(ptsXy, ptsBase, rads, radsBase, i0 + split, i1, curveTol, widthTol, depth + 1, outCubics, state, maxOut, tBuf);
}
export function fitCubicsTs(ptsXy, rads, nPts, curveTol, widthTol, maxCubics) {
    const safeMax = Number.isInteger(maxCubics) && maxCubics >= 1 && maxCubics <= 4194304 ? maxCubics : 0;
    const outCubics = new Float32Array(Math.max(1, safeMax) * 10);
    if (!Number.isInteger(nPts) ||
        nPts < 2 ||
        nPts > 16777216 ||
        safeMax < 1 ||
        ptsXy.length < nPts * 2 ||
        rads.length < nPts) {
        return { outCubics, count: 0 };
    }
    const ct = cleanf(curveTol, 0.40, 1e-4, 100.0);
    const wt = cleanf(widthTol, 0.25, 1e-4, 100.0);
    const tBuf = new Float32Array(nPts);
    const state = { nOut: 0 };
    fitCubicRec(ptsXy, 0, rads, 0, 0, nPts - 1, ct, wt, 0, outCubics, state, safeMax, tBuf);
    return { outCubics, count: state.nOut };
}
function buildCsrGridTs(rawXy, rawOffsets, nRaw, W, H, cellSzIn) {
    if (nRaw <= 0)
        return null;
    let cellSz = f32(cellSzIn);
    if (cellSz < f32(1.5))
        cellSz = f32(1.5);
    const invC = f32(f32(1.0) / cellSz);
    const gw = (Math.floor(f32(f32(W) * invC)) | 0) + 2;
    const gh = (Math.floor(f32(f32(H) * invC)) | 0) + 2;
    if (gw <= 0 || gh <= 0 || gw * gh > BV_MAX_PIXELS)
        return null;
    const gN = gw * gh;
    const off = new Int32Array(gN + 1);
    let totalSub = 0;
    for (let li = 0; li < nRaw; li++) {
        const p0 = rawOffsets[li];
        const p1 = rawOffsets[li + 1];
        for (let idx = p0; idx < p1; idx += 2) {
            const px = rawXy[2 * idx];
            const py = rawXy[2 * idx + 1];
            if (!(px >= 0.0 && py >= 0.0 && px < W && py < H))
                continue;
            const gx = Math.floor(f32(px * invC)) | 0;
            const gy = Math.floor(f32(py * invC)) | 0;
            if (gx >= 0 && gx < gw && gy >= 0 && gy < gh) {
                off[gy * gw + gx + 1]++;
                totalSub++;
            }
        }
    }
    if (totalSub <= 0)
        return null;
    for (let i = 0; i < gN; i++)
        off[i + 1] += off[i];
    const vx = new Float32Array(totalSub);
    const vy = new Float32Array(totalSub);
    const vsid = new Int32Array(totalSub);
    const cur = new Int32Array(gN);
    cur.set(off.subarray(0, gN));
    for (let li = 0; li < nRaw; li++) {
        const p0 = rawOffsets[li];
        const p1 = rawOffsets[li + 1];
        for (let idx = p0; idx < p1; idx += 2) {
            const px = rawXy[2 * idx];
            const py = rawXy[2 * idx + 1];
            if (!(px >= 0.0 && py >= 0.0 && px < W && py < H))
                continue;
            const gx = Math.floor(f32(px * invC)) | 0;
            const gy = Math.floor(f32(py * invC)) | 0;
            if (gx >= 0 && gx < gw && gy >= 0 && gy < gh) {
                const pos = cur[gy * gw + gx]++;
                vx[pos] = px;
                vy[pos] = py;
                vsid[pos] = li;
            }
        }
    }
    return { gw, gh, invCell: invC, off, vx, vy, vsid };
}
export function modulateAndFitTs(rawXy, rawOffsets, nRaw, crXy, crOffsets, nCr, crPitchPxIn, tone, detail, W, H, pitchPxIn, primaryPitchPxIn, layerIsCross, crossEnabled, crossThreshIn, crossStrengthIn, gammaIn, stippleStrengthIn, highlightToeIn, minRCutIn, minLenPxIn, curveTolIn, widthTolIn, maxOutPts, maxOutCubics, maxOutStrokes) {
    const empty = {
        outPtsXy: new Float32Array(0),
        outRads: new Float32Array(0),
        outPtOff: new Int32Array(1),
        outCubics: new Float32Array(0),
        outCubOff: new Int32Array(1),
        count: 0,
    };
    if (!dimsValid(W, H) ||
        nRaw <= 0 ||
        nRaw > 4194304 ||
        maxOutPts < 16 ||
        maxOutPts > 16777216 ||
        maxOutCubics < 8 ||
        maxOutCubics > 4194304 ||
        maxOutStrokes < 1 ||
        maxOutStrokes > 4194304 ||
        rawOffsets.length < nRaw + 1) {
        return empty;
    }
    const pitchPx = cleanf(pitchPxIn, 6.0, 1.5, 128.0);
    const primaryPitchPx = cleanf(primaryPitchPxIn, 6.0, 1.5, 128.0);
    const crPitchPx = cleanf(crPitchPxIn, f32(pitchPx * f32(1.22)), 1.5, 128.0);
    const crossThresh = cleanf(crossThreshIn, 0.50, 0.05, 0.98);
    const crossStrength = cleanf(crossStrengthIn, 0.72, 0.0, 1.0);
    const gamma = cleanf(gammaIn, 1.0, 0.2, 4.0);
    const stippleStrength = cleanf(stippleStrengthIn, 0.0, 0.0, 1.0);
    const highlightToe = cleanf(highlightToeIn, 0.025, 0.0, 0.5);
    const minRCut = cleanf(minRCutIn, 0.10, 0.01, 32.0);
    const minLenPx = cleanf(minLenPxIn, 4.0, 0.5, 4096.0);
    const curveTol = cleanf(curveTolIn, 0.65, 1e-4, 100.0);
    const widthTol = cleanf(widthTolIn, 0.20, 1e-4, 100.0);
    if (rawOffsets[0] < 0)
        return empty;
    const totalRawPts = rawOffsets[nRaw];
    if (totalRawPts < 3 || totalRawPts > 16777216 || rawXy.length < totalRawPts * 2)
        return empty;
    let maxLineM = 0;
    for (let li = 0; li < nRaw; li++) {
        const p0 = rawOffsets[li];
        const p1 = rawOffsets[li + 1];
        if (p0 < 0 || p1 < p0 || p1 > totalRawPts)
            return empty;
        const m = p1 - p0;
        if (m > maxLineM)
            maxLineM = m;
    }
    if (maxLineM < 3)
        return empty;
    const selfG = buildCsrGridTs(rawXy, rawOffsets, nRaw, W, H, f32(pitchPx * f32(1.45)));
    if (!selfG)
        return empty;
    let crG = null;
    if (!layerIsCross && crossEnabled && crXy && crOffsets && nCr > 0 && nCr <= 4194304 && crOffsets.length >= nCr + 1) {
        if (crOffsets[0] >= 0 && crOffsets[nCr] <= 16777216 && crXy.length >= crOffsets[nCr] * 2) {
            let crOk = true;
            const totCr = crOffsets[nCr];
            for (let ci = 0; ci < nCr; ci++) {
                if (crOffsets[ci] < 0 || crOffsets[ci + 1] < crOffsets[ci] || crOffsets[ci + 1] > totCr) {
                    crOk = false;
                    break;
                }
            }
            if (crOk)
                crG = buildCsrGridTs(crXy, crOffsets, nCr, W, H, f32(crPitchPx * f32(1.45)));
        }
    }
    const sp = new Float32Array(maxLineM);
    const crPres = new Float32Array(maxLineM);
    const radii = new Float32Array(maxLineM);
    const smBuf = new Float32Array(maxLineM);
    const dRawArr = new Float32Array(maxLineM);
    const dArr = new Float32Array(maxLineM);
    const detArr = new Float32Array(maxLineM);
    const maxRArr = new Float32Array(maxLineM);
    const tBuf = new Float32Array(maxLineM);
    const outPtsXy = new Float32Array(maxOutPts * 2);
    const outRads = new Float32Array(maxOutPts);
    const outPtOff = new Int32Array(maxOutStrokes + 1);
    const outCubics = new Float32Array(maxOutCubics * 10);
    const outCubOff = new Int32Array(maxOutStrokes + 1);
    const maxRRatio = layerIsCross ? f32(0.47) : f32(0.55);
    const hardCapR = f32(f32(0.575) * primaryPitchPx);
    const toeLo = highlightToe;
    const toeHi = f32(highlightToe + f32(0.045));
    const toeDiff = f32(toeHi - toeLo);
    const invToe = f32(f32(1.0) / (toeDiff > f32(1e-4) ? toeDiff : f32(1e-4)));
    let stipPeriod = f32(pitchPx * f32(1.85));
    if (stipPeriod < f32(5.2))
        stipPeriod = f32(5.2);
    const twoPi = f32(f32(2.0) * BV_PI);
    const invStipOmega = f32(twoPi / stipPeriod);
    const maxX = W > 1 ? f32(f32(W - 1) - f32(1e-3)) : f32(0.0);
    const maxY = H > 1 ? f32(f32(H - 1) - f32(1e-3)) : f32(0.0);
    const crChkR = f32(crPitchPx * f32(0.92));
    const crChkR2 = f32(crChkR * crChkR);
    let crGateLo = f32(crossThresh - f32(0.16));
    if (crGateLo < f32(0.04))
        crGateLo = f32(0.04);
    let outStrokes = 0;
    let outPts = 0;
    let outCubs = 0;
    outPtOff[0] = 0;
    outCubOff[0] = 0;
    const cubState = { nOut: 0 };
    for (let li = 0; li < nRaw; li++) {
        const pStart = rawOffsets[li];
        const pEnd = rawOffsets[li + 1];
        const m = pEnd - pStart;
        if (m < 3)
            continue;
        const ptsBase = pStart * 2;
        for (let i = 0; i < m; i++) {
            const px = clampf(rawXy[ptsBase + 2 * i], 0.0, maxX);
            const py = clampf(rawXy[ptsBase + 2 * i + 1], 0.0, maxY);
            dRawArr[i] = clampf(sampleScalarBilinear(tone, W, H, px, py), 0.0, 1.0);
            detArr[i] = detail ? clampf(sampleScalarBilinear(detail, W, H, px, py), 0.0, 1.0) : f32(0.0);
        }
        for (let i = 0; i < m; i += 2) {
            const px = clampf(rawXy[ptsBase + 2 * i], 0.0, maxX);
            const py = clampf(rawXy[ptsBase + 2 * i + 1], 0.0, maxY);
            const lp = f32(pitchPx / f32(f32(1.0) + f32(f32(0.58) * detArr[i])));
            const i0 = i > 0 ? i - 1 : 0;
            const i1 = i + 1 < m ? i + 1 : m - 1;
            const ttx = f32(rawXy[ptsBase + 2 * i1] - rawXy[ptsBase + 2 * i0]);
            const tty = f32(rawXy[ptsBase + 2 * i1 + 1] - rawXy[ptsBase + 2 * i0 + 1]);
            const ln = f32(Math.sqrt(f32(f32(ttx * ttx) + f32(tty * tty))));
            const tx = !Number.isFinite(ln) || ln < f32(1e-6) ? f32(1.0) : f32(ttx / ln);
            const ty = !Number.isFinite(ln) || ln < f32(1e-6) ? f32(0.0) : f32(tty / ln);
            const nx = f32(-ty);
            const ny = tx;
            let gx = f32(px * selfG.invCell) | 0;
            let gy = f32(py * selfG.invCell) | 0;
            if (gx < 0)
                gx = 0;
            else if (gx >= selfG.gw)
                gx = selfG.gw - 1;
            if (gy < 0)
                gy = 0;
            else if (gy >= selfG.gh)
                gy = selfG.gh - 1;
            const y0 = gy > 0 ? gy - 1 : 0;
            const y1 = gy + 1 < selfG.gh ? gy + 1 : selfG.gh - 1;
            const x0 = gx > 0 ? gx - 1 : 0;
            const x1 = gx + 1 < selfG.gw ? gx + 1 : selfG.gw - 1;
            const maxD = f32(lp * f32(1.65));
            const maxD2 = f32(maxD * maxD);
            let bl = maxD;
            let br = maxD;
            for (let nyC = y0; nyC <= y1; nyC++) {
                const row = nyC * selfG.gw;
                const sStart = selfG.off[row + x0];
                const sEnd = selfG.off[row + x1 + 1];
                for (let j = sStart; j < sEnd; j++) {
                    if (selfG.vsid[j] === li)
                        continue;
                    const vx = f32(selfG.vx[j] - px);
                    const vy = f32(selfG.vy[j] - py);
                    const d2 = f32(f32(vx * vx) + f32(vy * vy));
                    if (d2 >= maxD2)
                        continue;
                    const dn = f32(f32(vx * nx) + f32(vy * ny));
                    const adn = dn < 0.0 ? f32(-dn) : dn;
                    let dt = f32(f32(vx * tx) + f32(vy * ty));
                    if (dt < 0.0)
                        dt = f32(-dt);
                    if (dt > f32(adn * f32(1.15)))
                        continue;
                    if (dn >= 0.0) {
                        if (adn < bl)
                            bl = adn;
                    }
                    else {
                        if (adn < br)
                            br = adn;
                    }
                }
            }
            const wLoc = f32(f32(0.5) * f32((bl < maxD ? bl : lp) + (br < maxD ? br : lp)));
            sp[i] = clampf(wLoc, f32(f32(0.48) * lp), f32(f32(1.55) * lp));
        }
        for (let i = 1; i < m; i += 2) {
            sp[i] = i + 1 < m ? f32(f32(0.5) * f32(sp[i - 1] + sp[i + 1])) : sp[i - 1];
        }
        if (m >= 5) {
            smBuf[0] = sp[0];
            smBuf[1] = sp[1];
            smBuf[m - 2] = sp[m - 2];
            smBuf[m - 1] = sp[m - 1];
            for (let i = 2; i < m - 2; i++) {
                smBuf[i] = f32(f32(f32(f32(f32(f32(0.10) * sp[i - 2]) + f32(f32(0.20) * sp[i - 1])) + f32(f32(0.40) * sp[i])) +
                    f32(f32(0.20) * sp[i + 1])) + f32(f32(0.10) * sp[i + 2]));
            }
            for (let i = 0; i < m; i++)
                sp[i] = smBuf[i];
        }
        if (!layerIsCross && crossEnabled) {
            if (crG) {
                for (let i = 0; i < m; i += 2) {
                    if (dRawArr[i] <= crGateLo) {
                        crPres[i] = f32(0.0);
                        continue;
                    }
                    const px = clampf(rawXy[ptsBase + 2 * i], 0.0, maxX);
                    const py = clampf(rawXy[ptsBase + 2 * i + 1], 0.0, maxY);
                    let gx = f32(px * crG.invCell) | 0;
                    let gy = f32(py * crG.invCell) | 0;
                    if (gx < 0)
                        gx = 0;
                    else if (gx >= crG.gw)
                        gx = crG.gw - 1;
                    if (gy < 0)
                        gy = 0;
                    else if (gy >= crG.gh)
                        gy = crG.gh - 1;
                    const y0 = gy > 0 ? gy - 1 : 0;
                    const y1 = gy + 1 < crG.gh ? gy + 1 : crG.gh - 1;
                    const x0 = gx > 0 ? gx - 1 : 0;
                    const x1 = gx + 1 < crG.gw ? gx + 1 : crG.gw - 1;
                    let found = false;
                    for (let nyC = y0; nyC <= y1 && !found; nyC++) {
                        const row = nyC * crG.gw;
                        const sStart = crG.off[row + x0];
                        const sEnd = crG.off[row + x1 + 1];
                        for (let j = sStart; j < sEnd; j++) {
                            const vx = f32(crG.vx[j] - px);
                            const vy = f32(crG.vy[j] - py);
                            if (f32(f32(vx * vx) + f32(vy * vy)) < crChkR2) {
                                found = true;
                                break;
                            }
                        }
                    }
                    crPres[i] = found ? f32(1.0) : f32(0.0);
                }
                for (let i = 1; i < m; i += 2) {
                    crPres[i] = i + 1 < m ? f32(f32(0.5) * f32(crPres[i - 1] + crPres[i + 1])) : crPres[i - 1];
                }
                if (m >= 5) {
                    smBuf[0] = crPres[0];
                    smBuf[1] = crPres[1];
                    smBuf[m - 2] = crPres[m - 2];
                    smBuf[m - 1] = crPres[m - 1];
                    for (let i = 2; i < m - 2; i++) {
                        smBuf[i] = f32(f32(f32(f32(f32(f32(0.10) * crPres[i - 2]) + f32(f32(0.20) * crPres[i - 1])) + f32(f32(0.40) * crPres[i])) +
                            f32(f32(0.20) * crPres[i + 1])) + f32(f32(0.10) * crPres[i + 2]));
                    }
                    for (let i = 0; i < m; i++)
                        crPres[i] = smBuf[i];
                }
            }
            else {
                for (let i = 0; i < m; i++)
                    crPres[i] = f32(0.0);
            }
        }
        for (let i = 0; i < m; i++) {
            const dr = dRawArr[i];
            const dv = detArr[i];
            let dClean = dr;
            if (toeLo > 0.0) {
                if (dr <= toeLo) {
                    dClean = f32(0.0);
                }
                else {
                    const tToe = clampf(f32(f32(dr - toeLo) * invToe), 0.0, 1.0);
                    dClean = f32(dr * f32(f32(tToe * tToe) * f32(f32(3.0) - f32(f32(2.0) * tToe))));
                }
            }
            const d = gamma !== f32(1.0) ? bvPowf(dClean, gamma) : dClean;
            dArr[i] = d;
            const dEff = clampf(f32(d + f32(clampf(f32(f32(d - f32(0.78)) / f32(0.22)), 0.0, 1.0) * f32(0.04))), 0.0, f32(1.05));
            let f;
            if (crossEnabled) {
                const effCt = clampf(f32(crossThresh - (dv > f32(0.65) ? f32(f32(f32(dv - f32(0.65)) / f32(0.35)) * f32(0.14)) : f32(0.0))), f32(0.08), f32(0.96));
                let denCt = f32(f32(1.0) - effCt);
                if (denCt < f32(1e-4))
                    denCt = f32(1e-4);
                const u = clampf(f32(f32(d - effCt) / denCt), 0.0, 1.0);
                const u125 = f32(u * f32(Math.sqrt(f32(Math.sqrt(u)))));
                const f2 = clampf(f32(f32(crossStrength * u125) * d), 0.0, f32(0.85));
                if (layerIsCross) {
                    f = f2;
                }
                else {
                    const f2Eff = f32(f2 * crPres[i]);
                    let denF = f32(f32(1.0) - f2Eff);
                    if (denF < f32(0.15))
                        denF = f32(0.15);
                    f = clampf(f32(f32(dEff - f2Eff) / denF), 0.0, f32(1.08));
                }
            }
            else {
                f = clampf(dEff, 0.0, f32(1.08));
            }
            let maxR = f32(maxRRatio * sp[i]);
            if (maxR > hardCapR)
                maxR = hardCapR;
            maxRArr[i] = maxR;
            radii[i] = clampf(f32(f32(f32(f32(0.5) * sp[i]) * f32(1.08)) * f), 0.0, maxR);
        }
        if (m >= 5) {
            smBuf[0] = radii[0];
            smBuf[1] = f32(f32(f32(f32(0.25) * radii[0]) + f32(f32(0.50) * radii[1])) + f32(f32(0.25) * radii[2]));
            smBuf[m - 2] = f32(f32(f32(f32(0.25) * radii[m - 3]) + f32(f32(0.50) * radii[m - 2])) + f32(f32(0.25) * radii[m - 1]));
            smBuf[m - 1] = radii[m - 1];
            for (let i = 2; i < m - 2; i++) {
                smBuf[i] = f32(f32(f32(f32(f32(f32(0.06) * radii[i - 2]) + f32(f32(0.24) * radii[i - 1])) + f32(f32(0.40) * radii[i])) +
                    f32(f32(0.24) * radii[i + 1])) + f32(f32(0.06) * radii[i + 2]));
            }
            for (let i = 0; i < m; i++)
                radii[i] = smBuf[i];
        }
        if (!layerIsCross && stippleStrength > f32(0.02)) {
            let sArc = f32(0.0);
            const hPhi = (Math.imul(li, 2654435761) & 0xffff) >>> 0;
            const phi = f32(f32(f32(hPhi) / f32(65536.0)) * twoPi);
            for (let i = 0; i < m; i++) {
                if (i > 0) {
                    const dx = f32(rawXy[ptsBase + 2 * i] - rawXy[ptsBase + 2 * (i - 1)]);
                    const dy = f32(rawXy[ptsBase + 2 * i + 1] - rawXy[ptsBase + 2 * (i - 1) + 1]);
                    sArc = f32(sArc + f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy)))));
                }
                const uSt = f32(f32(clampf(f32(f32(f32(0.25) - dArr[i]) / f32(0.20)), 0.0, 1.0) * stippleStrength) *
                    clampf(f32(f32(1.0) - f32(detArr[i] * f32(0.9))), 0.0, 1.0));
                if (uSt > f32(0.03) && radii[i] >= minRCut) {
                    const [, cW] = bvSincosf(f32(f32(invStipOmega * sArc) + phi));
                    const wave = f32(f32(0.5) + f32(f32(0.5) * cW));
                    const tau = f32(uSt * f32(0.65));
                    if (wave < tau) {
                        radii[i] = f32(0.0);
                    }
                    else {
                        let duty = bvAcosOverPi(clampf(f32(f32(f32(2.0) * tau) - f32(1.0)), f32(-0.98), f32(1.0)));
                        if (duty < f32(0.35))
                            duty = f32(0.35);
                        let comp = f32(f32(1.0) / duty);
                        if (comp > f32(1.85))
                            comp = f32(1.85);
                        const rNew = f32(radii[i] * comp);
                        radii[i] = rNew < maxRArr[i] ? rNew : maxRArr[i];
                    }
                }
            }
        }
        let i = 0;
        while (i < m && outStrokes < maxOutStrokes) {
            if (!(radii[i] >= minRCut)) {
                i++;
                continue;
            }
            let j = i;
            while (j < m && radii[j] >= minRCut)
                j++;
            const a = i > 0 ? i - 1 : 0;
            const b = j + 1 < m ? j + 1 : m;
            const subM = b - a;
            if (subM >= 3 && outPts + subM <= maxOutPts && outCubs + 2 <= maxOutCubics) {
                let slen = f32(0.0);
                for (let k = 1; k < subM; k++) {
                    const dx = f32(rawXy[ptsBase + 2 * (a + k)] - rawXy[ptsBase + 2 * (a + k - 1)]);
                    const dy = f32(rawXy[ptsBase + 2 * (a + k) + 1] - rawXy[ptsBase + 2 * (a + k - 1) + 1]);
                    slen = f32(slen + f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy)))));
                }
                if (Number.isFinite(slen) && slen >= minLenPx) {
                    const dstP = outPts * 2;
                    for (let k = 0; k < subM; k++) {
                        outPtsXy[dstP + 2 * k] = rawXy[ptsBase + 2 * (a + k)];
                        outPtsXy[dstP + 2 * k + 1] = rawXy[ptsBase + 2 * (a + k) + 1];
                        outRads[outPts + k] = radii[a + k];
                    }
                    outRads[outPts] = i > 0 ? f32(0.08) : f32(outRads[outPts] * f32(0.90));
                    outRads[outPts + subM - 1] = j < m ? f32(0.08) : f32(outRads[outPts + subM - 1] * f32(0.90));
                    cubState.nOut = outCubs;
                    fitCubicRec(outPtsXy, dstP, outRads, outPts, 0, subM - 1, curveTol, widthTol, 0, outCubics, cubState, maxOutCubics, tBuf);
                    const nC = cubState.nOut - outCubs;
                    if (nC > 0) {
                        outPts += subM;
                        outCubs += nC;
                        outStrokes++;
                        outPtOff[outStrokes] = outPts;
                        outCubOff[outStrokes] = outCubs;
                    }
                }
            }
            i = j;
        }
    }
    return {
        outPtsXy: outPtsXy.subarray(0, outPts * 2),
        outRads: outRads.subarray(0, outPts),
        outPtOff: outPtOff.subarray(0, outStrokes + 1),
        outCubics: outCubics.subarray(0, outCubs * 10),
        outCubOff: outCubOff.subarray(0, outStrokes + 1),
        count: outStrokes,
    };
}
export function sortStrokesTspTs(startXy, endXy, n) {
    const order = new Int32Array(Math.max(0, n));
    const rev = new Uint8Array(Math.max(0, n));
    if (n <= 0 || n > 4194304 || startXy.length < n * 2 || endXy.length < n * 2)
        return { order, rev };
    if (n <= 2) {
        for (let i = 0; i < n; i++) {
            order[i] = i;
            rev[i] = 0;
        }
        return { order, rev };
    }
    let cur = 0;
    let bestD = f32(1e38);
    for (let i = 0; i < n; i++) {
        const sx = startXy[2 * i];
        const sy = startXy[2 * i + 1];
        const d = f32(f32(sx * sx) + f32(sy * sy));
        if (d < bestD) {
            bestD = d;
            cur = i;
        }
    }
    order[0] = cur;
    rev[0] = 0;
    let cx = endXy[2 * cur];
    let cy = endXy[2 * cur + 1];
    const rem = new Int32Array(n);
    let remLen = 0;
    for (let i = 0; i < n; i++)
        if (i !== cur)
            rem[remLen++] = i;
    for (let step = 1; step < n; step++) {
        let bestPos = 0;
        let bestDist = f32(1e38);
        let r = 0;
        for (let k = 0; k < remLen; k++) {
            const idx = rem[k];
            const dx = f32(startXy[2 * idx] - cx);
            const dy = f32(startXy[2 * idx + 1] - cy);
            const ds = f32(f32(dx * dx) + f32(dy * dy));
            if (ds < bestDist) {
                bestDist = ds;
                bestPos = k;
                r = 0;
            }
            const ex = f32(endXy[2 * idx] - cx);
            const ey = f32(endXy[2 * idx + 1] - cy);
            const de = f32(f32(ex * ex) + f32(ey * ey));
            if (de < bestDist) {
                bestDist = de;
                bestPos = k;
                r = 1;
            }
        }
        const nxt = rem[bestPos];
        rem[bestPos] = rem[--remLen];
        order[step] = nxt;
        rev[step] = r;
        if (r) {
            cx = startXy[2 * nxt];
            cy = startXy[2 * nxt + 1];
        }
        else {
            cx = endXy[2 * nxt];
            cy = endXy[2 * nxt + 1];
        }
    }
    return { order, rev };
}
