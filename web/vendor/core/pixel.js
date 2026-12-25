/**
 * Pure TypeScript bit-aligned fallback mirroring python/burin_vec/_accel.c.
 * Uses Math.fround on float32 intermediates and IEEE-754 float64 accumulators
 * in sliding box blur & cubic least-squares normal equations for 3-way parity.
 */
export const BV_MAX_PIXELS = 33_554_432;
const BV_PI = Math.fround(3.14159265358979323846);
const f32 = Math.fround;
const _f32Buf = new ArrayBuffer(4);
const _i32View = new Int32Array(_f32Buf);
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
function boxBlur1dV(src, dst, W, H, r) {
    const inv = 1.0 / (2 * r + 1);
    for (let x = 0; x < W; x++) {
        let acc = src[x] * (r + 1);
        for (let k = 1; k <= r; k++) {
            const sy = k < H ? k : H - 1;
            acc += src[sy * W + x];
        }
        for (let y = 0; y < H; y++) {
            dst[y * W + x] = f32(acc * inv);
            let yAdd = y + r + 1;
            if (yAdd >= H)
                yAdd = H - 1;
            let ySub = y - r;
            if (ySub < 0)
                ySub = 0;
            acc += src[yAdd * W + x] - src[ySub * W + x];
        }
    }
}
function gaussianBlurF32(src, dst, tmp, W, H, sigmaIn) {
    const sigma = f32(sigmaIn);
    if (sigma <= f32(0.15)) {
        dst.set(src);
        return;
    }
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
        boxBlur1dV(tmp, dst, W, H, r0);
        boxBlur1dH(dst, tmp, W, H, r1);
        boxBlur1dV(tmp, dst, W, H, r1);
        boxBlur1dH(dst, tmp, W, H, r2);
        boxBlur1dV(tmp, dst, W, H, r2);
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
    const jxx = new Float32Array(N);
    const jxy = new Float32Array(N);
    const jyy = new Float32Array(N);
    const uF = new Float32Array(N);
    const vF = new Float32Array(N);
    for (let i = 0; i < N; i++)
        lum[i] = f32(gray[i] / f32(255.0));
    const sg = f32(sigmaGrad);
    const eb = f32(edgeBoost);
    const sgEff = sg > f32(0.3) ? sg : f32(1.2);
    gaussianBlurF32(lum, sm, tmp, W, H, sgEff);
    if (eb > f32(0.001)) {
        const dogWide = sgEff > f32(2.4) ? f32(sgEff * f32(1.5)) : f32(3.2);
        gaussianBlurF32(lum, jxx, tmp, W, H, dogWide);
        for (let i = 0; i < N; i++) {
            const lEnh = f32(lum[i] + f32(eb * f32(sm[i] - jxx[i])));
            toneOut[i] = clampf(f32(f32(1.0) - lEnh), 0.0, 1.0);
        }
    }
    else {
        for (let i = 0; i < N; i++)
            toneOut[i] = clampf(f32(f32(1.0) - lum[i]), 0.0, 1.0);
    }
    const inv32 = f32(1.0 / 32.0);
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
    const st = f32(sigmaTensor) > f32(0.5) ? f32(sigmaTensor) : f32(3.2);
    gaussianBlurF32(jxx, uF, tmp, W, H, st);
    jxx.set(uF);
    gaussianBlurF32(jxy, uF, tmp, W, H, st);
    jxy.set(uF);
    gaussianBlurF32(jyy, uF, tmp, W, H, st);
    jyy.set(uF);
    const baseRad = f32(f32(baseAngleDeg) * f32(BV_PI / f32(180.0)));
    const [sb2, cb2] = bvSincosf(f32(f32(2.0) * baseRad));
    const fs = clampf(f32(flowStrength), 0.0, 1.0);
    const baseW = f32(f32(f32(1.0 - fs) * f32(0.45)) + f32(0.012));
    for (let i = 0; i < N; i++) {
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
        if (eb > f32(0.001) && magGate > f32(0.001)) {
            const fine = clampf(f32(lum[i] - sm[i]), f32(-0.22), f32(0.22));
            const microG = f32(f32(eb * f32(1.35)) * magGate);
            toneOut[i] = clampf(f32(toneOut[i] - f32(microG * fine)), 0.0, 1.0);
        }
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
    gaussianBlurF32(cohOut, sm, tmp, W, H, f32(st * f32(1.15)));
    let diffSig = f32(st * f32(1.8));
    if (diffSig > f32(10.0))
        diffSig = f32(10.0);
    gaussianBlurF32(uF, jxx, tmp, W, H, diffSig);
    gaussianBlurF32(vF, jyy, tmp, W, H, diffSig);
    for (let i = 0; i < N; i++) {
        const wSharp = f32(f32(fs * cohOut[i]) * f32(0.75));
        uF[i] = f32(jxx[i] + f32(wSharp * uF[i]));
        vF[i] = f32(jyy[i] + f32(wSharp * vF[i]));
    }
    gaussianBlurF32(uF, jxx, tmp, W, H, f32(st * f32(0.85)));
    gaussianBlurF32(vF, jyy, tmp, W, H, f32(st * f32(0.85)));
    const [sBase, cBase] = bvSincosf(baseRad);
    for (let i = 0; i < N; i++) {
        const u = jxx[i];
        const v = jyy[i];
        const len = f32(Math.sqrt(f32(f32(u * u) + f32(v * v))));
        let uf = cb2;
        let vf = sb2;
        if (len > f32(1e-7)) {
            uf = f32(u / len);
            vf = f32(v / len);
        }
        const tCoh = clampf(f32(f32(sm[i] - f32(0.04)) / f32(0.22)), 0.0, 1.0);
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
            const un = clampf(f32(uMix / mlen), -1.0, 1.0);
            const tx = f32(Math.sqrt(clampf(f32(f32(0.5) * f32(f32(1.0) + un)), 0.0, 1.0)));
            let ty = f32(Math.sqrt(clampf(f32(f32(0.5) * f32(f32(1.0) - un)), 0.0, 1.0)));
            if (vMix < 0.0)
                ty = f32(-ty);
            txOut[i] = tx;
            tyOut[i] = ty;
        }
        else {
            txOut[i] = cBase;
            tyOut[i] = sBase;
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
        const lum = new Float32Array(N);
        const sm = new Float32Array(N);
        const tmp = new Float32Array(N);
        const jxx = new Float32Array(N);
        const jxy = new Float32Array(N);
        const jyy = new Float32Array(N);
        for (let i = 0; i < N; i++)
            lum[i] = f32(gray[i] / f32(255.0));
        gaussianBlurF32(lum, sm, tmp, W, H, f32(1.0));
        const inv32 = f32(1.0 / 32.0);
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
        gaussianBlurF32(jxx, lum, tmp, W, H, f32(2.4));
        jxx.set(lum);
        gaussianBlurF32(jxy, lum, tmp, W, H, f32(2.4));
        jxy.set(lum);
        gaussianBlurF32(jyy, lum, tmp, W, H, f32(2.4));
        jyy.set(lum);
        for (let i = 0; i < N; i++) {
            const a = jxx[i] > 0.0 ? jxx[i] : 0.0;
            const b = jxy[i];
            const c = jyy[i] > 0.0 ? jyy[i] : 0.0;
            const diff = f32(a - c);
            const disc = f32(Math.sqrt(f32(f32(diff * diff) + f32(f32(4.0) * f32(b * b)))));
            let lam2 = f32(f32(0.5) * f32(f32(a + c) - disc));
            if (lam2 < 0.0)
                lam2 = 0.0;
            lum[i] = f32(Math.sqrt(lam2));
        }
        gaussianBlurF32(lum, sm, tmp, W, H, f32(4.5));
        const scaleA = f32(autoStr * f32(0.62));
        for (let i = 0; i < N; i++) {
            const t = clampf(f32(f32(sm[i] - f32(0.0085)) / f32(0.0235)), 0.0, 1.0);
            detailOut[i] = f32(f32(f32(t * t) * f32(f32(3.0) - f32(f32(2.0) * t))) * scaleA);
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
function sampleAlignedDir(txF, tyF, W, H, x, y, rx, ry, cosOff, sinOff, out) {
    const maxX = W > 1 ? f32(f32(W - 1) - f32(1e-3)) : f32(0.0);
    const maxY = H > 1 ? f32(f32(H - 1) - f32(1e-3)) : f32(0.0);
    const cx = clampf(x, 0.0, maxX);
    const cy = clampf(y, 0.0, maxY);
    const ix = Math.floor(cx) | 0;
    const iy = Math.floor(cy) | 0;
    const fx = f32(cx - ix);
    const fy = f32(cy - iy);
    const ix1 = ix + 1 < W ? ix + 1 : W - 1;
    const iy1 = iy + 1 < H ? iy + 1 : H - 1;
    const i00 = iy * W + ix;
    const i10 = iy * W + ix1;
    const i01 = iy1 * W + ix;
    const i11 = iy1 * W + ix1;
    const mfx = f32(1.0 - fx);
    const mfy = f32(1.0 - fy);
    const w0 = f32(mfx * mfy);
    const w1 = f32(fx * mfy);
    const w2 = f32(mfx * fy);
    const w3 = f32(fx * fy);
    let ax = f32(0.0);
    let ay = f32(0.0);
    const idxs = [i00, i10, i01, i11];
    const ws = [w0, w1, w2, w3];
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
function gridHasNeighbor(x, y, minD2, cellSz, gw, gh, head, nextNode, ptsXy, ptSid, curSid, ignoreFromIdx) {
    const gx = Math.floor(f32(x / cellSz)) | 0;
    const gy = Math.floor(f32(y / cellSz)) | 0;
    for (let dy = -1; dy <= 1; dy++) {
        const ny = gy + dy;
        if (ny < 0 || ny >= gh)
            continue;
        for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            if (nx < 0 || nx >= gw)
                continue;
            let node = head[ny * gw + nx];
            while (node >= 0) {
                if (ptSid[node] === curSid && node >= ignoreFromIdx) {
                    node = nextNode[node];
                    continue;
                }
                const ddx = f32(ptsXy[2 * node] - x);
                const ddy = f32(ptsXy[2 * node + 1] - y);
                if (f32(f32(ddx * ddx) + f32(ddy * ddy)) < minD2)
                    return true;
                node = nextNode[node];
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
    const step = f32(stepPx);
    const dg = f32(darkGate);
    const cellSz = dSep;
    const gw = (Math.floor(f32(W / cellSz)) | 0) + 2;
    const gh = (Math.floor(f32(H / cellSz)) | 0) + 2;
    const head = new Int32Array(gw * gh).fill(-1);
    const nextNode = new Int32Array(maxPts);
    const ptSid = new Int32Array(maxPts);
    const tmpFwd = new Float32Array(4096 * 2);
    const tmpBwd = new Float32Array(4096 * 2);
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
    let nStrokes = 0;
    outOffsets[0] = 0;
    const selfIgnoreSteps = (Math.floor(f32(f32(f32(3.2) * dSep) / step)) | 0) + 2;
    const maxBrightSteps = (Math.floor(f32(f32(f32(1.5) * dSep) / step)) | 0) + 2;
    let minPts = (Math.floor(f32(f32(minLenPx) / step)) | 0) + 1;
    if (minPts < 3)
        minPts = 3;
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
        if (sx < 1.0 || sy < 1.0 || sx >= W - 1 || sy >= H - 1)
            continue;
        const detS = detailF ? clampf(sampleScalarBilinear(detailF, W, H, sx, sy), 0.0, 1.0) : f32(0.0);
        const locSepS = f32(dSep / f32(f32(1.0) + f32(f32(0.58) * detS)));
        if (dg > 0.0) {
            const effGate = clampf(f32(dg - (detS > f32(0.65) ? f32(f32(f32(detS - f32(0.65)) / f32(0.35)) * f32(0.14)) : f32(0.0))), f32(0.08), f32(0.96));
            if (sampleScalarBilinear(toneF, W, H, sx, sy) < effGate)
                continue;
        }
        if (gridHasNeighbor(sx, sy, f32(f32(locSepS * locSepS) * f32(0.88)), cellSz, gw, gh, head, nextNode, outXy, ptSid, -1, 0)) {
            continue;
        }
        const ix0 = clampf(Math.floor(sx), 0.0, W - 1) | 0;
        const iy0 = clampf(Math.floor(sy), 0.0, H - 1) | 0;
        const tx0 = txF[iy0 * W + ix0];
        const ty0 = tyF[iy0 * W + ix0];
        const initDx = f32(f32(tx0 * cosOff) - f32(ty0 * sinOff));
        const initDy = f32(f32(tx0 * sinOff) + f32(ty0 * cosOff));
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
                sampleAlignedDir(txF, tyF, W, H, px, py, rx, ry, cosOff, sinOff, d1);
                const mx = f32(px + f32(f32(0.5) * f32(step * d1[0])));
                const my = f32(py + f32(f32(0.5) * f32(step * d1[1])));
                if (!(mx >= 0.5 && my >= 0.5 && mx < f32(f32(W - 1) - 0.5) && my < f32(f32(H - 1) - 0.5)))
                    break;
                sampleAlignedDir(txF, tyF, W, H, mx, my, d1[0], d1[1], cosOff, sinOff, d2);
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
                if (gridHasNeighbor(nx, ny, locTest2, cellSz, gw, gh, head, nextNode, outXy, ptSid, -1, 0))
                    break;
                let selfHit = false;
                for (let k = 0; k + selfIgnoreSteps < cnt; k += 2) {
                    const ddx = f32(buf[2 * k] - nx);
                    const ddy = f32(buf[2 * k + 1] - ny);
                    if (f32(f32(ddx * ddx) + f32(ddy * ddy)) < locTest2) {
                        selfHit = true;
                        break;
                    }
                }
                if (selfHit)
                    break;
                if (dir === 1) {
                    for (let k = selfIgnoreSteps; k < nF; k += 2) {
                        const ddx = f32(tmpFwd[2 * k] - nx);
                        const ddy = f32(tmpFwd[2 * k + 1] - ny);
                        if (f32(f32(ddx * ddx) + f32(ddy * ddy)) < locTest2) {
                            selfHit = true;
                            break;
                        }
                    }
                    if (selfHit)
                        break;
                }
                buf[2 * cnt] = nx;
                buf[2 * cnt + 1] = ny;
                cnt++;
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
        if (total < minPts || nPtsUsed + total > maxPts)
            continue;
        const sid = nStrokes;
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
        let seedStride = Math.floor(f32(f32(dSep * f32(0.95)) / step)) | 0;
        if (seedStride < 2)
            seedStride = 2;
        for (let idx = startIdx; idx < nPtsUsed; idx++) {
            const px = outXy[2 * idx];
            const py = outXy[2 * idx + 1];
            const gx = Math.floor(f32(px / cellSz)) | 0;
            const gy = Math.floor(f32(py / cellSz)) | 0;
            if (gx >= 0 && gx < gw && gy >= 0 && gy < gh) {
                const cell = gy * gw + gx;
                ptSid[idx] = sid;
                nextNode[idx] = head[cell];
                head[cell] = idx;
            }
            if ((idx - startIdx) % seedStride === 0 && idx > startIdx && idx + 1 < nPtsUsed && sqCnt + 2 <= seedCap) {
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
        }
        nStrokes++;
        outOffsets[nStrokes] = nPtsUsed;
    }
    return { outXy, outOffsets, count: nStrokes };
}
function fitCubicRec(ptsXy, rads, i0, i1, curveTol, widthTol, depth, outCubics, state, maxOut, tBuf) {
    const m = i1 - i0 + 1;
    if (m < 2 || state.nOut >= maxOut)
        return;
    const p0x = ptsXy[2 * i0];
    const p0y = ptsXy[2 * i0 + 1];
    const p3x = ptsXy[2 * i1];
    const p3y = ptsXy[2 * i1 + 1];
    const r0 = rads[i0];
    const r3 = rads[i1];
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
        const dx = f32(ptsXy[2 * (i0 + k)] - ptsXy[2 * (i0 + k - 1)]);
        const dy = f32(ptsXy[2 * (i0 + k) + 1] - ptsXy[2 * (i0 + k - 1) + 1]);
        tBuf[k] = f32(tBuf[k - 1] + f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy)))));
    }
    const tot = tBuf[m - 1];
    if (tot < f32(1e-6))
        return;
    const invTot = f32(f32(1.0) / tot);
    for (let k = 0; k < m; k++)
        tBuf[k] = f32(tBuf[k] * invTot);
    const ek = m - 1 < 3 ? m - 1 : 3;
    const v1x = f32(ptsXy[2 * (i0 + ek)] - p0x);
    const v1y = f32(ptsXy[2 * (i0 + ek) + 1] - p0y);
    const v2x = f32(ptsXy[2 * (i1 - ek)] - p3x);
    const v2y = f32(ptsXy[2 * (i1 - ek) + 1] - p3y);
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
        const rx = ptsXy[2 * (i0 + k)] - (b0 + b1) * p0x - (b2 + b3) * p3x;
        const ry = ptsXy[2 * (i0 + k) + 1] - (b0 + b1) * p0y - (b2 + b3) * p3y;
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
        const ex = f32(f32(f32(mt2 * mt) * p0x) +
            f32(f32(f32(3.0) * f32(mt2 * t)) * p1x) +
            f32(f32(f32(3.0) * f32(mt * t2)) * p2x) +
            f32(f32(t2 * t) * p3x));
        const ey = f32(f32(f32(mt2 * mt) * p0y) +
            f32(f32(f32(3.0) * f32(mt2 * t)) * p1y) +
            f32(f32(f32(3.0) * f32(mt * t2)) * p2y) +
            f32(f32(t2 * t) * p3y));
        const dx = f32(ptsXy[2 * (i0 + k)] - ex);
        const dy = f32(ptsXy[2 * (i0 + k) + 1] - ey);
        const err = f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy))));
        if (err > maxErr) {
            maxErr = err;
            maxI = k;
        }
        const we = f32(Math.abs(f32(rads[i0 + k] - f32(f32(mt * r0) + f32(t * r3)))));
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
    fitCubicRec(ptsXy, rads, i0, i0 + split, curveTol, widthTol, depth + 1, outCubics, state, maxOut, tBuf);
    fitCubicRec(ptsXy, rads, i0 + split, i1, curveTol, widthTol, depth + 1, outCubics, state, maxOut, tBuf);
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
    fitCubicRec(ptsXy, rads, 0, nPts - 1, ct, wt, 0, outCubics, state, safeMax, tBuf);
    return { outCubics, count: state.nOut };
}
