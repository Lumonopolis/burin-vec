/* Portable freestanding C99 kernel for burin-vec:
 *   1. Multi-scale Gaussian smoothing + local DoG edge-crisp tone map.
 *   2. 2x2 Structure Tensor + double-angle coherence-weighted harmonic ETF diffusion.
 *   3. Jobard-Lefer evenly-spaced RK2 streamline integrator with O(1) linked-grid spacing.
 * Compiles natively (.so for Python) and to strictly freestanding wasm32 (Browser/Node) from one source.
 */
#include <stddef.h>
#include <stdint.h>

#define BV_MAX_PIXELS 33554432LL
#define BV_PI 3.14159265358979323846f

#ifdef __wasm__
extern unsigned char __heap_base;
static uintptr_t bv_heap_ptr = 0;

static void bv_heap_ensure(uintptr_t end_addr) {
    uint64_t cur_bytes = (uint64_t)__builtin_wasm_memory_size(0) * 65536ULL;
    uint64_t end64 = (uint64_t)end_addr;
    if (end64 > cur_bytes) {
        uint64_t diff = end64 - cur_bytes;
        if (diff > 0x7FFF0000ULL) __builtin_trap();
        uint64_t need_pages = (diff + 65535ULL) >> 16;
        if (need_pages > 32767ULL) __builtin_trap();
        if (__builtin_wasm_memory_grow(0, (int)need_pages) == -1) __builtin_trap();
    }
}

uint32_t bv_wasm_mark(void) {
    if (bv_heap_ptr == 0) bv_heap_ptr = ((uintptr_t)&__heap_base + 15UL) & ~15UL;
    return (uint32_t)bv_heap_ptr;
}

void bv_wasm_reset(uint32_t mark) {
    uintptr_t base = ((uintptr_t)&__heap_base + 15UL) & ~15UL;
    bv_heap_ptr = (mark >= (uint32_t)base) ? (uintptr_t)mark : base;
}

static void *bv_malloc_impl(size_t n) {
    if (n > 0x7FFF0000UL) __builtin_trap();
    if (bv_heap_ptr == 0) bv_heap_ptr = ((uintptr_t)&__heap_base + 15UL) & ~15UL;
    if (bv_heap_ptr > (uintptr_t)0xFFFFFFE0UL) __builtin_trap();
    uintptr_t hdr = (bv_heap_ptr + 15UL) & ~15UL;
    uintptr_t p = hdr + 16UL;
    uintptr_t aligned = (n + 15UL) & ~15UL;
    uintptr_t next = p + aligned;
    if (next < p) __builtin_trap();
    bv_heap_ensure(next);
    *((uint32_t *)hdr) = (uint32_t)n;
    bv_heap_ptr = next;
    return (void *)p;
}

uint32_t bv_wasm_alloc(uint32_t n) { return (uint32_t)(uintptr_t)bv_malloc_impl((size_t)n); }

void *memset(void *dst, int v, size_t n) {
    unsigned char *p = (unsigned char *)dst;
    for (size_t i = 0; i < n; i++) p[i] = (unsigned char)v;
    return dst;
}

void *memcpy(void *dst, const void *src, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    for (size_t i = 0; i < n; i++) d[i] = s[i];
    return dst;
}

static void *malloc(size_t n) { return bv_malloc_impl(n); }
static void *calloc(size_t cnt, size_t sz) {
    if (cnt > 0 && sz > (0x7FFF0000UL / cnt)) __builtin_trap();
    size_t tot = cnt * sz;
    void *p = bv_malloc_impl(tot);
    memset(p, 0, tot);
    return p;
}
static void free(void *p) { (void)p; }
static float sqrtf(float x) { return __builtin_sqrtf(x); }
static float floorf(float x) { return __builtin_floorf(x); }
static float fabsf(float x) { return __builtin_fabsf(x); }
static double fabs(double x) { return __builtin_fabs(x); }
#else
#include <stdlib.h>
#include <string.h>
#include <math.h>
#endif

/* Shared deterministic expf/sincosf polynomial across native C99, WASM, and pure TS (0-ULP parity). */
static float bv_expf(float x) {
    if (x < -80.0f) return 0.0f;
    if (x > 80.0f) return 1e34f;
    const float inv_ln2 = 1.4426950408889634f;
    const float ln2 = 0.6931471805599453f;
    int k = (int)(x * inv_ln2 + (x >= 0.0f ? 0.5f : -0.5f));
    float r = x - (float)k * ln2;
    float r2 = r * r;
    float p = 1.0f + r + r2 * (0.5f + r * (0.16666667f + r * (0.041666668f + r * (0.008333334f + r * 0.001388889f))));
    int32_t e = (k + 127) << 23;
    float s;
    memcpy(&s, &e, 4);
    return p * s;
}

static void bv_sincosf(float x, float *s_out, float *c_out) {
    const float two_pi = 6.283185307179586f;
    float q = floorf((x + BV_PI) / two_pi);
    x -= q * two_pi;
    int sign_c = 1;
    if (x > 0.5f * BV_PI) { x = BV_PI - x; sign_c = -1; }
    else if (x < -0.5f * BV_PI) { x = -BV_PI - x; sign_c = -1; }
    float x2 = x * x;
    *s_out = x * (1.0f + x2 * (-0.16666667f + x2 * (0.008333331f + x2 * (-0.000198409f + x2 * 2.7526e-6f))));
    float c = 1.0f + x2 * (-0.5f + x2 * (0.041666664f + x2 * (-0.001388839f + x2 * 2.47609e-5f)));
    *c_out = sign_c > 0 ? c : -c;
}

static inline int bv_isfinitef(float x) {
    return (x - x) == 0.0f;
}

static inline float bv_cleanf(float x, float def, float lo, float hi) {
    if (!bv_isfinitef(x)) return def;
    return x < lo ? lo : (x > hi ? hi : x);
}

static inline int bv_dims_valid(int W, int H) {
    if (W <= 0 || H <= 0) return 0;
    return ((int64_t)W * (int64_t)H) <= BV_MAX_PIXELS;
}

static inline float bv_clampf(float x, float lo, float hi) {
    if (!bv_isfinitef(x)) return lo;
    return x < lo ? lo : (x > hi ? hi : x);
}

/* Exact O(1)-per-pixel 3-pass sliding box blur approximating Gaussian(sigma) cleanly in ~4 ops/px.
 * Uses double accumulator to prevent catastrophic cancellation drift on 1080p+ rows/columns.
 */
static void box_blur_1d_h(const float *src, float *dst, int W, int H, int r) {
    double inv = 1.0 / (double)(2 * r + 1);
    for (int y = 0; y < H; y++) {
        int row = y * W;
        double acc = (double)src[row] * (double)(r + 1);
        for (int k = 1; k <= r; k++) {
            int sx = k < W ? k : W - 1;
            acc += (double)src[row + sx];
        }
        for (int x = 0; x < W; x++) {
            dst[row + x] = (float)(acc * inv);
            int x_add = x + r + 1;
            if (x_add >= W) x_add = W - 1;
            int x_sub = x - r;
            if (x_sub < 0) x_sub = 0;
            acc += (double)src[row + x_add] - (double)src[row + x_sub];
        }
    }
}

static void box_blur_1d_v(const float *src, float *dst, int W, int H, int r) {
    double inv = 1.0 / (double)(2 * r + 1);
    for (int x = 0; x < W; x++) {
        double acc = (double)src[x] * (double)(r + 1);
        for (int k = 1; k <= r; k++) {
            int sy = k < H ? k : H - 1;
            acc += (double)src[sy * W + x];
        }
        for (int y = 0; y < H; y++) {
            dst[y * W + x] = (float)(acc * inv);
            int y_add = y + r + 1;
            if (y_add >= H) y_add = H - 1;
            int y_sub = y - r;
            if (y_sub < 0) y_sub = 0;
            acc += (double)src[y_add * W + x] - (double)src[y_sub * W + x];
        }
    }
}

static void gaussian_blur_f32(const float *src, float *dst, float *tmp, int W, int H, float sigma) {
    int N = W * H;
    if (!bv_isfinitef(sigma) || sigma <= 0.15f) {
        memcpy(dst, src, (size_t)N * sizeof(float));
        return;
    }
    if (sigma > 64.0f) sigma = 64.0f;
    if (sigma >= 1.6f) {
        /* 3-pass sliding box approximation (Kovesi exact radii): O(1)/px regardless of sigma! */
        float w_ideal = sqrtf(4.0f * sigma * sigma + 1.0f);
        int wl = (int)floorf(w_ideal);
        if ((wl & 1) == 0) wl--;
        if (wl < 3) wl = 3;
        int wu = wl + 2;
        float m_ideal = (12.0f * sigma * sigma - 3.0f * (float)(wl * wl) - 12.0f * (float)wl - 9.0f)
                      / (float)(-4 * wl - 4);
        int m = (int)floorf(m_ideal + 0.5f);
        if (m < 0) m = 0;
        if (m > 3) m = 3;
        int r0 = ((0 < m ? wl : wu) - 1) >> 1;
        int r1 = ((1 < m ? wl : wu) - 1) >> 1;
        int r2 = ((2 < m ? wl : wu) - 1) >> 1;
        box_blur_1d_h(src, tmp, W, H, r0);
        box_blur_1d_v(tmp, dst, W, H, r0);
        box_blur_1d_h(dst, tmp, W, H, r1);
        box_blur_1d_v(tmp, dst, W, H, r1);
        box_blur_1d_h(dst, tmp, W, H, r2);
        box_blur_1d_v(tmp, dst, W, H, r2);
        return;
    }
    int rad = (int)floorf(sigma * 3.0f + 0.5f);
    if (rad < 1) rad = 1;
    if (rad > 8) rad = 8;
    float ker[17];
    float ksum = 0.0f;
    float inv2s2 = 1.0f / (2.0f * sigma * sigma);
    for (int k = -rad; k <= rad; k++) {
        float w = bv_expf(-(float)(k * k) * inv2s2);
        ker[k + rad] = w;
        ksum += w;
    }
    float inv_sum = 1.0f / ksum;
    for (int k = 0; k <= 2 * rad; k++) ker[k] *= inv_sum;

    for (int y = 0; y < H; y++) {
        int row = y * W;
        for (int x = 0; x < W; x++) {
            float acc = 0.0f;
            for (int k = -rad; k <= rad; k++) {
                int sx = x + k;
                if (sx < 0) sx = 0;
                else if (sx >= W) sx = W - 1;
                acc += src[row + sx] * ker[k + rad];
            }
            tmp[row + x] = acc;
        }
    }
    for (int y = 0; y < H; y++) {
        int row = y * W;
        for (int x = 0; x < W; x++) {
            float acc = 0.0f;
            for (int k = -rad; k <= rad; k++) {
                int sy = y + k;
                if (sy < 0) sy = 0;
                else if (sy >= H) sy = H - 1;
                acc += tmp[sy * W + x] * ker[k + rad];
            }
            dst[row + x] = acc;
        }
    }
}

/* Compute smoothed darkness tone map + double-angle harmonic structure-tensor ETF field.
 * Outputs:
 *   tx_out, ty_out: unit tangent vector per pixel (parallel to image contours / isophotes)
 *   coh_out:        local anisotropy coherence in [0, 1]
 *   tone_out:       local target darkness in [0, 1] (0=white paper, 1=solid black ink)
 */
void bv_compute_etf(
    const uint8_t *gray,
    int W,
    int H,
    float sigma_grad,
    float sigma_tensor,
    float flow_strength,
    float base_angle_deg,
    float edge_boost,
    float *tx_out,
    float *ty_out,
    float *coh_out,
    float *tone_out
) {
    if (!gray || !tx_out || !ty_out || !coh_out || !tone_out || !bv_dims_valid(W, H)) return;
    sigma_grad = bv_cleanf(sigma_grad, 1.4f, 0.3f, 24.0f);
    sigma_tensor = bv_cleanf(sigma_tensor, 3.2f, 0.5f, 32.0f);
    flow_strength = bv_cleanf(flow_strength, 0.88f, 0.0f, 1.0f);
    base_angle_deg = bv_cleanf(base_angle_deg, -22.0f, -3600.0f, 3600.0f);
    edge_boost = bv_cleanf(edge_boost, 0.18f, 0.0f, 2.0f);
    int N = W * H;

    float *lum = (float *)malloc((size_t)N * sizeof(float));
    float *sm = (float *)malloc((size_t)N * sizeof(float));
    float *tmp = (float *)malloc((size_t)N * sizeof(float));
    float *jxx = (float *)malloc((size_t)N * sizeof(float));
    float *jxy = (float *)malloc((size_t)N * sizeof(float));
    float *jyy = (float *)malloc((size_t)N * sizeof(float));
    float *u_f = (float *)malloc((size_t)N * sizeof(float));
    float *v_f = (float *)malloc((size_t)N * sizeof(float));
    if (!lum || !sm || !tmp || !jxx || !jxy || !jyy || !u_f || !v_f) {
        memset(tx_out, 0, (size_t)N * sizeof(float));
        memset(ty_out, 0, (size_t)N * sizeof(float));
        memset(coh_out, 0, (size_t)N * sizeof(float));
        memset(tone_out, 0, (size_t)N * sizeof(float));
        free(lum); free(sm); free(tmp); free(jxx); free(jxy); free(jyy); free(u_f); free(v_f);
        return;
    }

    for (int i = 0; i < N; i++) lum[i] = (float)gray[i] / 255.0f;

    /* 1. Local tone darkness map with subtle unsharp edge accentuation */
    float sg_eff = sigma_grad > 0.3f ? sigma_grad : 1.2f;
    gaussian_blur_f32(lum, sm, tmp, W, H, sg_eff);
    if (edge_boost > 0.001f) {
        float dog_wide = sg_eff > 2.4f ? (sg_eff * 1.5f) : 3.2f;
        gaussian_blur_f32(lum, jxx, tmp, W, H, dog_wide);
        for (int i = 0; i < N; i++) {
            float l_enh = lum[i] + edge_boost * (sm[i] - jxx[i]);
            tone_out[i] = bv_clampf(1.0f - l_enh, 0.0f, 1.0f);
        }
    } else {
        for (int i = 0; i < N; i++) tone_out[i] = bv_clampf(1.0f - lum[i], 0.0f, 1.0f);
    }

    /* 2. Scharr-like centered gradients on smoothed luminance -> raw 2x2 structure tensor */
    for (int y = 0; y < H; y++) {
        int ym = y > 0 ? y - 1 : 0;
        int yp = y < H - 1 ? y + 1 : H - 1;
        for (int x = 0; x < W; x++) {
            int xm = x > 0 ? x - 1 : 0;
            int xp = x < W - 1 ? x + 1 : W - 1;
            float gx = (
                3.0f * (sm[ym * W + xp] - sm[ym * W + xm]) +
                10.0f * (sm[y * W + xp] - sm[y * W + xm]) +
                3.0f * (sm[yp * W + xp] - sm[yp * W + xm])
            ) * (1.0f / 32.0f);
            float gy = (
                3.0f * (sm[yp * W + xm] - sm[ym * W + xm]) +
                10.0f * (sm[yp * W + x] - sm[ym * W + x]) +
                3.0f * (sm[yp * W + xp] - sm[ym * W + xp])
            ) * (1.0f / 32.0f);
            int idx = y * W + x;
            jxx[idx] = gx * gx;
            jxy[idx] = gx * gy;
            jyy[idx] = gy * gy;
        }
    }

    /* 3. Smooth structure tensor at sigma_tensor */
    float st = sigma_tensor > 0.5f ? sigma_tensor : 3.2f;
    gaussian_blur_f32(jxx, u_f, tmp, W, H, st);
    memcpy(jxx, u_f, (size_t)N * sizeof(float));
    gaussian_blur_f32(jxy, u_f, tmp, W, H, st);
    memcpy(jxy, u_f, (size_t)N * sizeof(float));
    gaussian_blur_f32(jyy, u_f, tmp, W, H, st);
    memcpy(jyy, u_f, (size_t)N * sizeof(float));

    /* 4. Extract coherence & double-angle field (cos 2theta, sin 2theta) for headless tangent:
     * Tangent eigenvector of smaller eigenvalue satisfies:
     *   cos(2*theta_t) = -(jxx - jyy) / disc,  sin(2*theta_t) = -2*jxy / disc
     * This exact algebraic identity avoids atan2/cos/sin in the inner loop!
     */
    float base_rad = base_angle_deg * (BV_PI / 180.0f);
    float sb2, cb2;
    bv_sincosf(2.0f * base_rad, &sb2, &cb2);
    float fs = bv_clampf(flow_strength, 0.0f, 1.0f);
    float base_w = (1.0f - fs) * 0.45f + 0.012f;

    for (int i = 0; i < N; i++) {
        float a = jxx[i] > 0.0f ? jxx[i] : 0.0f;
        float b = jxy[i];
        float c = jyy[i] > 0.0f ? jyy[i] : 0.0f;
        float diff = a - c;
        float disc = sqrtf(diff * diff + 4.0f * b * b);
        float trace = a + c;
        float lam1 = 0.5f * (trace + disc);
        if (lam1 < 0.0f) lam1 = 0.0f;
        /* Smooth noise-floor gate suppresses flat-backdrop grain while preserving facial/drapery contours */
        float g_norm = bv_clampf((sqrtf(lam1) - 0.0045f) / 0.0155f, 0.0f, 1.0f);
        float mag_gate = g_norm * g_norm * (3.0f - 2.0f * g_norm);
        float aniso = disc / (trace + 1e-7f);
        float coh = bv_clampf(aniso * aniso * mag_gate, 0.0f, 1.0f);
        coh_out[i] = coh;

        /* Contrast-gated fine micro-detail sharpening: keeps eyes, lashes, lips & speculars razor-sharp
         * while staying 0 on flat backdrops & film grain where mag_gate == 0.
         */
        if (edge_boost > 0.001f && mag_gate > 0.001f) {
            float fine = bv_clampf(lum[i] - sm[i], -0.22f, 0.22f);
            float micro_g = edge_boost * 1.35f * mag_gate;
            tone_out[i] = bv_clampf(tone_out[i] - micro_g * fine, 0.0f, 1.0f);
        }

        if (disc > 1e-9f) {
            float u = -diff / disc;
            float v = -2.0f * b / disc;
            float w = fs * coh;
            u_f[i] = w * u + base_w * cb2;
            v_f[i] = w * v + base_w * sb2;
        } else {
            u_f[i] = base_w * cb2;
            v_f[i] = base_w * sb2;
        }
    }

    /* 5. Localized coherence envelope (reusing sm) + moderate harmonic diffusion,
     * then anisotropy-gated smoothstep blend back to crisp ruled base angle in low-coherence zones.
     * Eliminates contour aura halos on flat backdrops and wormy swirls on smooth skin!
     */
    gaussian_blur_f32(coh_out, sm, tmp, W, H, st * 1.15f);

    float diff_sig = st * 1.8f;
    if (diff_sig > 10.0f) diff_sig = 10.0f;
    gaussian_blur_f32(u_f, jxx, tmp, W, H, diff_sig);
    gaussian_blur_f32(v_f, jyy, tmp, W, H, diff_sig);

    for (int i = 0; i < N; i++) {
        float w_sharp = fs * coh_out[i] * 0.75f;
        u_f[i] = jxx[i] + w_sharp * u_f[i];
        v_f[i] = jyy[i] + w_sharp * v_f[i];
    }
    gaussian_blur_f32(u_f, jxx, tmp, W, H, st * 0.85f);
    gaussian_blur_f32(v_f, jyy, tmp, W, H, st * 0.85f);

    /* 6. Anisotropy-gated blend toward crisp ruled base angle + algebraic half-angle recovery */
    float s_base, c_base;
    bv_sincosf(base_rad, &s_base, &c_base);
    for (int i = 0; i < N; i++) {
        float u = jxx[i], v = jyy[i];
        float len = sqrtf(u * u + v * v);
        float uf = cb2, vf = sb2;
        if (len > 1e-7f) {
            uf = u / len;
            vf = v / len;
        }
        float t_coh = bv_clampf((sm[i] - 0.04f) / 0.22f, 0.0f, 1.0f);
        float blend = fs * t_coh * t_coh * (3.0f - 2.0f * t_coh);
        /* Singularity-free smooth tie-break when anatomical tangent crosses base angle near 90 deg */
        float u_mix = blend * uf + (1.0f - blend) * cb2;
        float v_mix = blend * vf + (1.0f - blend) * sb2;
        float dot = uf * cb2 + vf * sb2;
        if (dot < -0.80f) {
            float t_sing = bv_clampf((-0.80f - dot) / 0.20f, 0.0f, 1.0f);
            float ramp = t_sing * t_sing * (3.0f - 2.0f * t_sing);
            float cross_s = (vf * cb2 - uf * sb2) < 0.0f ? -1.0f : 1.0f;
            float s_w = 4.0f * blend * (1.0f - blend) * 0.16f * ramp * cross_s;
            u_mix += s_w * (-sb2);
            v_mix += s_w * cb2;
        }
        float mlen = sqrtf(u_mix * u_mix + v_mix * v_mix);
        if (mlen > 1e-7f) {
            float un = bv_clampf(u_mix / mlen, -1.0f, 1.0f);
            float tx = sqrtf(bv_clampf(0.5f * (1.0f + un), 0.0f, 1.0f));
            float ty = sqrtf(bv_clampf(0.5f * (1.0f - un), 0.0f, 1.0f));
            if (v_mix < 0.0f) ty = -ty;
            tx_out[i] = tx;
            ty_out[i] = ty;
        } else {
            tx_out[i] = c_base;
            ty_out[i] = s_base;
        }
    }

    free(lum); free(sm); free(tmp); free(jxx); free(jxy); free(jyy); free(u_f); free(v_f);
}

/* Apply user-drawn directional flow-guide segments in double-angle space (cos 2theta, sin 2theta)
 * using compact C1 quartic falloff w = (1 - d^2 / R^2)^2 * strength for d < R.
 * Each segment packs 6 floats: [x0, y0, x1, y1, radius_px, strength].
 */
void bv_apply_flow_guides(
    float *tx_io,
    float *ty_io,
    float *coh_io,
    int W,
    int H,
    const float *segs,
    int n_segs
) {
    if (!tx_io || !ty_io || !coh_io || !segs || n_segs <= 0 || !bv_dims_valid(W, H)) return;
    if (n_segs > 16384) n_segs = 16384;
    int N = W * H;

    float *gu = (float *)calloc((size_t)N, sizeof(float));
    float *gv = (float *)calloc((size_t)N, sizeof(float));
    float *gw = (float *)calloc((size_t)N, sizeof(float));
    if (!gu || !gv || !gw) {
        free(gu); free(gv); free(gw);
        return;
    }

    for (int s = 0; s < n_segs; s++) {
        const float *sg = segs + (size_t)s * 6;
        float ax = sg[0], ay = sg[1], bx = sg[2], by = sg[3];
        if (!bv_isfinitef(ax) || !bv_isfinitef(ay) || !bv_isfinitef(bx) || !bv_isfinitef(by)) continue;
        float rad = bv_cleanf(sg[4], 48.0f, 4.0f, 512.0f);
        float strength = bv_cleanf(sg[5], 0.92f, 0.0f, 1.0f);
        if (strength <= 0.0f) continue;

        float min_x = ax < bx ? ax : bx;
        float max_x = ax > bx ? ax : bx;
        float min_y = ay < by ? ay : by;
        float max_y = ay > by ? ay : by;
        if (max_x + rad < 0.0f || min_x - rad > (float)(W - 1) || max_y + rad < 0.0f || min_y - rad > (float)(H - 1)) {
            continue;
        }

        float dx = bx - ax;
        float dy = by - ay;
        if (!bv_isfinitef(dx) || !bv_isfinitef(dy)) continue;
        float abs_dx = fabsf(dx);
        float abs_dy = fabsf(dy);
        float m_d = abs_dx > abs_dy ? abs_dx : abs_dy;
        if (m_d < 1e-2f) continue;
        float sdx = dx / m_d;
        float sdy = dy / m_d;
        float slen2 = sdx * sdx + sdy * sdy;
        float slen = sqrtf(slen2);
        float gx = sdx / slen;
        float gy = sdy / slen;
        float ug = gx * gx - gy * gy;
        float vg = 2.0f * gx * gy;

        float fx0 = bv_clampf(floorf(min_x - rad) - 1.0f, 0.0f, (float)(W - 1));
        float fx1 = bv_clampf(floorf(max_x + rad) + 1.0f, 0.0f, (float)(W - 1));
        float fy0 = bv_clampf(floorf(min_y - rad) - 1.0f, 0.0f, (float)(H - 1));
        float fy1 = bv_clampf(floorf(max_y + rad) + 1.0f, 0.0f, (float)(H - 1));
        int x0 = (int)fx0;
        int x1 = (int)fx1;
        int y0 = (int)fy0;
        int y1 = (int)fy1;
        float inv_r2 = 1.0f / (rad * rad);
        float inv_m_slen2 = 1.0f / (m_d * slen2);

        for (int py = y0; py <= y1; py++) {
            int row = py * W;
            float ey0 = (float)py - ay;
            for (int px = x0; px <= x1; px++) {
                float ex0 = (float)px - ax;
                float t = bv_clampf((ex0 * sdx + ey0 * sdy) * inv_m_slen2, 0.0f, 1.0f);
                float ex = ex0 - t * dx;
                float ey = ey0 - t * dy;
                float d2 = ex * ex + ey * ey;
                float q = 1.0f - d2 * inv_r2;
                if (q <= 0.0f) continue;
                float w = q * q * strength;
                int idx = row + px;
                gu[idx] += w * ug;
                gv[idx] += w * vg;
                if (w > gw[idx]) gw[idx] = w;
            }
        }
    }

    for (int i = 0; i < N; i++) {
        float alpha = gw[i];
        if (alpha <= 1e-6f) continue;
        if (alpha > 1.0f) alpha = 1.0f;
        float g_len = sqrtf(gu[i] * gu[i] + gv[i] * gv[i]);
        if (g_len <= 1e-7f) continue;
        float ug = gu[i] / g_len;
        float vg = gv[i] / g_len;

        float tx0 = tx_io[i];
        float ty0 = ty_io[i];
        float u0 = 2.0f * tx0 * tx0 - 1.0f;
        float v0 = 2.0f * tx0 * ty0;

        float um = (1.0f - alpha) * u0 + alpha * ug;
        float vm = (1.0f - alpha) * v0 + alpha * vg;
        float dot = u0 * ug + v0 * vg;
        if (dot < -0.85f) {
            float t_s = bv_clampf((-0.85f - dot) / 0.15f, 0.0f, 1.0f);
            float ramp = t_s * t_s * (3.0f - 2.0f * t_s);
            float cs = (v0 * ug - u0 * vg) < 0.0f ? -1.0f : 1.0f;
            float sw = 4.0f * alpha * (1.0f - alpha) * 0.20f * ramp * cs;
            um += sw * (-vg);
            vm += sw * ug;
        }
        float mlen = sqrtf(um * um + vm * vm);
        if (mlen > 1e-7f) {
            float un = bv_clampf(um / mlen, -1.0f, 1.0f);
            float tx = sqrtf(bv_clampf(0.5f * (1.0f + un), 0.0f, 1.0f));
            float ty = sqrtf(bv_clampf(0.5f * (1.0f - un), 0.0f, 1.0f));
            if (vm < 0.0f) ty = -ty;
            tx_io[i] = tx;
            ty_io[i] = ty;
        }
        if (alpha > coh_io[i]) coh_io[i] = alpha;
    }

    free(gu); free(gv); free(gw);
}

/* Compute adaptive micro-detail saliency map in [0, 1] from Shi-Tomasi minor structure-tensor
 * eigenvalue (peaks on eyes, lips, fine creases, specular jewelry; ~0 on flat sky/cheeks)
 * fused with optional artist-painted Detail/Hatch brush strokes [x0, y0, x1, y1, radius, strength].
 */
void bv_compute_detail_map(
    const uint8_t *gray,
    int W,
    int H,
    float auto_strength,
    const float *brush_segs,
    int n_brush_segs,
    float *detail_out
) {
    if (!detail_out || !bv_dims_valid(W, H)) return;
    int N = W * H;
    memset(detail_out, 0, (size_t)N * sizeof(float));
    auto_strength = bv_cleanf(auto_strength, 0.0f, 0.0f, 1.0f);

    if (gray && auto_strength > 0.001f) {
        float *lum = (float *)malloc((size_t)N * sizeof(float));
        float *sm = (float *)malloc((size_t)N * sizeof(float));
        float *tmp = (float *)malloc((size_t)N * sizeof(float));
        float *jxx = (float *)malloc((size_t)N * sizeof(float));
        float *jxy = (float *)malloc((size_t)N * sizeof(float));
        float *jyy = (float *)malloc((size_t)N * sizeof(float));
        if (lum && sm && tmp && jxx && jxy && jyy) {
            for (int i = 0; i < N; i++) lum[i] = (float)gray[i] / 255.0f;
            gaussian_blur_f32(lum, sm, tmp, W, H, 1.0f);
            for (int y = 0; y < H; y++) {
                int ym = y > 0 ? y - 1 : 0;
                int yp = y < H - 1 ? y + 1 : H - 1;
                for (int x = 0; x < W; x++) {
                    int xm = x > 0 ? x - 1 : 0;
                    int xp = x < W - 1 ? x + 1 : W - 1;
                    float gx = (
                        3.0f * (sm[ym * W + xp] - sm[ym * W + xm]) +
                        10.0f * (sm[y * W + xp] - sm[y * W + xm]) +
                        3.0f * (sm[yp * W + xp] - sm[yp * W + xm])
                    ) * (1.0f / 32.0f);
                    float gy = (
                        3.0f * (sm[yp * W + xm] - sm[ym * W + xm]) +
                        10.0f * (sm[yp * W + x] - sm[ym * W + x]) +
                        3.0f * (sm[yp * W + xp] - sm[ym * W + xp])
                    ) * (1.0f / 32.0f);
                    int idx = y * W + x;
                    jxx[idx] = gx * gx;
                    jxy[idx] = gx * gy;
                    jyy[idx] = gy * gy;
                }
            }
            gaussian_blur_f32(jxx, lum, tmp, W, H, 2.4f); memcpy(jxx, lum, (size_t)N * sizeof(float));
            gaussian_blur_f32(jxy, lum, tmp, W, H, 2.4f); memcpy(jxy, lum, (size_t)N * sizeof(float));
            gaussian_blur_f32(jyy, lum, tmp, W, H, 2.4f); memcpy(jyy, lum, (size_t)N * sizeof(float));

            for (int i = 0; i < N; i++) {
                float a = jxx[i] > 0.0f ? jxx[i] : 0.0f;
                float b = jxy[i];
                float c = jyy[i] > 0.0f ? jyy[i] : 0.0f;
                float diff = a - c;
                float disc = sqrtf(diff * diff + 4.0f * b * b);
                float lam2 = 0.5f * ((a + c) - disc);
                if (lam2 < 0.0f) lam2 = 0.0f;
                lum[i] = sqrtf(lam2);
            }
            gaussian_blur_f32(lum, sm, tmp, W, H, 4.5f);
            float scale_a = auto_strength * 0.62f;
            for (int i = 0; i < N; i++) {
                float t = bv_clampf((sm[i] - 0.0085f) / 0.0235f, 0.0f, 1.0f);
                detail_out[i] = t * t * (3.0f - 2.0f * t) * scale_a;
            }
        }
        free(lum); free(sm); free(tmp); free(jxx); free(jxy); free(jyy);
    }

    if (brush_segs && n_brush_segs > 0) {
        if (n_brush_segs > 16384) n_brush_segs = 16384;
        for (int s = 0; s < n_brush_segs; s++) {
            const float *sg = brush_segs + (size_t)s * 6;
            float ax = sg[0], ay = sg[1], bx = sg[2], by = sg[3];
            if (!bv_isfinitef(ax) || !bv_isfinitef(ay) || !bv_isfinitef(bx) || !bv_isfinitef(by)) continue;
            float rad = bv_cleanf(sg[4], 42.0f, 4.0f, 512.0f);
            float strength = bv_cleanf(sg[5], 1.0f, 0.0f, 1.0f);
            if (strength <= 0.0f) continue;

            float min_x = ax < bx ? ax : bx;
            float max_x = ax > bx ? ax : bx;
            float min_y = ay < by ? ay : by;
            float max_y = ay > by ? ay : by;
            if (max_x + rad < 0.0f || min_x - rad > (float)(W - 1) || max_y + rad < 0.0f || min_y - rad > (float)(H - 1)) {
                continue;
            }

            float dx = bx - ax;
            float dy = by - ay;
            if (!bv_isfinitef(dx) || !bv_isfinitef(dy)) continue;
            float abs_dx = fabsf(dx);
            float abs_dy = fabsf(dy);
            float m_d = abs_dx > abs_dy ? abs_dx : abs_dy;
            float sdx = m_d > 1e-3f ? (dx / m_d) : 0.0f;
            float sdy = m_d > 1e-3f ? (dy / m_d) : 0.0f;
            float slen2 = sdx * sdx + sdy * sdy;
            float inv_m_slen2 = m_d > 1e-3f ? (1.0f / (m_d * slen2)) : 0.0f;

            float fx0 = bv_clampf(floorf(min_x - rad) - 1.0f, 0.0f, (float)(W - 1));
            float fx1 = bv_clampf(floorf(max_x + rad) + 1.0f, 0.0f, (float)(W - 1));
            float fy0 = bv_clampf(floorf(min_y - rad) - 1.0f, 0.0f, (float)(H - 1));
            float fy1 = bv_clampf(floorf(max_y + rad) + 1.0f, 0.0f, (float)(H - 1));
            int x0 = (int)fx0;
            int x1 = (int)fx1;
            int y0 = (int)fy0;
            int y1 = (int)fy1;
            float inv_r2 = 1.0f / (rad * rad);

            for (int py = y0; py <= y1; py++) {
                int row = py * W;
                float ey0 = (float)py - ay;
                for (int px = x0; px <= x1; px++) {
                    float ex0 = (float)px - ax;
                    float t = m_d > 1e-3f ? bv_clampf((ex0 * sdx + ey0 * sdy) * inv_m_slen2, 0.0f, 1.0f) : 0.0f;
                    float ex = ex0 - t * dx;
                    float ey = ey0 - t * dy;
                    float d2 = ex * ex + ey * ey;
                    float q = 1.0f - d2 * inv_r2;
                    if (q <= 0.0f) continue;
                    float w = q * q * strength;
                    int idx = row + px;
                    if (w > detail_out[idx]) detail_out[idx] = w;
                }
            }
        }
    }
}

/* Bilinear sample of headless tangent field rotated by (cos_off, sin_off) and aligned to (rx, ry). */
static inline void sample_aligned_dir(
    const float *tx_f,
    const float *ty_f,
    int W,
    int H,
    float x,
    float y,
    float rx,
    float ry,
    float cos_off,
    float sin_off,
    float *dx_out,
    float *dy_out
) {
    float max_x = W > 1 ? ((float)(W - 1) - 1e-3f) : 0.0f;
    float max_y = H > 1 ? ((float)(H - 1) - 1e-3f) : 0.0f;
    float cx = bv_clampf(x, 0.0f, max_x);
    float cy = bv_clampf(y, 0.0f, max_y);
    int ix = (int)floorf(cx);
    int iy = (int)floorf(cy);
    float fx = cx - (float)ix;
    float fy = cy - (float)iy;
    int ix1 = ix + 1 < W ? ix + 1 : W - 1;
    int iy1 = iy + 1 < H ? iy + 1 : H - 1;

    int idxs[4] = { iy * W + ix, iy * W + ix1, iy1 * W + ix, iy1 * W + ix1 };
    float ws[4] = { (1.0f - fx) * (1.0f - fy), fx * (1.0f - fy), (1.0f - fx) * fy, fx * fy };
    float ax = 0.0f, ay = 0.0f;
    for (int k = 0; k < 4; k++) {
        float vx0 = tx_f[idxs[k]];
        float vy0 = ty_f[idxs[k]];
        float vx = vx0 * cos_off - vy0 * sin_off;
        float vy = vx0 * sin_off + vy0 * cos_off;
        if (vx * rx + vy * ry < 0.0f) { vx = -vx; vy = -vy; }
        ax += ws[k] * vx;
        ay += ws[k] * vy;
    }
    float ln = sqrtf(ax * ax + ay * ay);
    if (ln > 1e-6f) {
        *dx_out = ax / ln;
        *dy_out = ay / ln;
    } else {
        *dx_out = rx;
        *dy_out = ry;
    }
}

static inline float sample_scalar_bilinear(const float *arr, int W, int H, float x, float y) {
    if (!(x >= 0.0f && y >= 0.0f && x < (float)(W - 1) && y < (float)(H - 1))) {
        int ix = (int)bv_clampf(floorf(x + 0.5f), 0.0f, (float)(W - 1));
        int iy = (int)bv_clampf(floorf(y + 0.5f), 0.0f, (float)(H - 1));
        return arr[iy * W + ix];
    }
    int ix = (int)floorf(x);
    int iy = (int)floorf(y);
    float fx = x - (float)ix;
    float fy = y - (float)iy;
    int idx = iy * W + ix;
    float top = arr[idx] + fx * (arr[idx + 1] - arr[idx]);
    float bot = arr[idx + W] + fx * (arr[idx + W + 1] - arr[idx + W]);
    return top + fy * (bot - top);
}

/* Check if candidate point (x, y) is closer than min_d2 to any stored point in spatial grid. */
static inline int grid_has_neighbor(
    float x,
    float y,
    float min_d2,
    float cell_sz,
    int gw,
    int gh,
    const int32_t *head,
    const int32_t *next_node,
    const float *pts_xy,
    const int32_t *pt_sid,
    int cur_sid,
    int ignore_from_idx
) {
    int gx = (int)floorf(x / cell_sz);
    int gy = (int)floorf(y / cell_sz);
    for (int dy = -1; dy <= 1; dy++) {
        int ny = gy + dy;
        if (ny < 0 || ny >= gh) continue;
        for (int dx = -1; dx <= 1; dx++) {
            int nx = gx + dx;
            if (nx < 0 || nx >= gw) continue;
            int node = head[ny * gw + nx];
            while (node >= 0) {
                if (pt_sid[node] == cur_sid && node >= ignore_from_idx) {
                    node = next_node[node];
                    continue;
                }
                float ddx = pts_xy[2 * node] - x;
                float ddy = pts_xy[2 * node + 1] - y;
                if (ddx * ddx + ddy * ddy < min_d2) return 1;
                node = next_node[node];
            }
        }
    }
    return 0;
}

/* Jobard-Lefer evenly-spaced RK2 streamline generator with adaptive local micro-detail pitch
 * and arbitrary cross-hatch angle offset (e.g. 62 deg for authentic intaglio diamond lozenges).
 */
int bv_trace_streamlines(
    const float *tx_f,
    const float *ty_f,
    const float *tone_f,
    const float *detail_f,
    int W,
    int H,
    float pitch_px,
    float d_test_ratio,
    float step_px,
    float min_len_px,
    float dark_gate,
    float angle_offset_deg,
    int max_pts,
    int max_strokes,
    float *out_xy,
    int32_t *out_offsets
) {
    if (!tx_f || !ty_f || !tone_f || !out_xy || !out_offsets || !bv_dims_valid(W, H)) return 0;
    if (!bv_isfinitef(pitch_px) || !bv_isfinitef(d_test_ratio) || !bv_isfinitef(step_px)
        || !bv_isfinitef(min_len_px) || !bv_isfinitef(dark_gate) || !bv_isfinitef(angle_offset_deg)) return 0;
    if (pitch_px < 1.5f || pitch_px > 128.0f || step_px < 0.25f || step_px > 32.0f) return 0;
    if (max_pts < 64 || max_pts > 16777216 || max_strokes < 4 || max_strokes > 4194304) return 0;

    float d_sep = pitch_px;
    float test_ratio = bv_clampf(d_test_ratio, 0.35f, 0.95f);
    float off_rad = angle_offset_deg * (BV_PI / 180.0f);
    float sin_off, cos_off;
    bv_sincosf(off_rad, &sin_off, &cos_off);
    float cell_sz = d_sep;
    int gw = (int)floorf((float)W / cell_sz) + 2;
    int gh = (int)floorf((float)H / cell_sz) + 2;
    if (gw <= 0 || gh <= 0 || ((int64_t)gw * (int64_t)gh) > BV_MAX_PIXELS) return 0;
    int gN = gw * gh;

    int32_t *head = (int32_t *)malloc((size_t)gN * sizeof(int32_t));
    int32_t *next_node = (int32_t *)malloc((size_t)max_pts * sizeof(int32_t));
    int32_t *pt_sid = (int32_t *)malloc((size_t)max_pts * sizeof(int32_t));
    float *tmp_fwd = (float *)malloc(4096 * 2 * sizeof(float));
    float *tmp_bwd = (float *)malloc(4096 * 2 * sizeof(float));
    int seed_cap = max_pts < 262144 ? max_pts : 262144;
    float *grid_xy = (float *)malloc((size_t)seed_cap * 2 * sizeof(float));
    float *side_xy = (float *)malloc((size_t)seed_cap * 2 * sizeof(float));
    if (!head || !next_node || !pt_sid || !tmp_fwd || !tmp_bwd || !grid_xy || !side_xy) {
        free(head); free(next_node); free(pt_sid); free(tmp_fwd); free(tmp_bwd); free(grid_xy); free(side_xy);
        return 0;
    }
    for (int i = 0; i < gN; i++) head[i] = -1;

    /* Circular priority side-seed FIFO drains BEFORE fallback grid lattice */
    int sqh = 0, sqt = 0, sq_cnt = 0;
    int gqh = 0, gqt = 0;
    float seed_step = detail_f ? (d_sep * 0.88f) : (d_sep * 1.15f);
    int nx_s = (int)floorf((float)W / seed_step);
    int ny_s = (int)floorf((float)H / seed_step);
    if (nx_s < 1) nx_s = 1;
    if (ny_s < 1) ny_s = 1;
    float cx0 = 0.5f * (float)W;
    float cy0 = 0.5f * (float)H;
    if (sq_cnt < seed_cap) {
        side_xy[2 * sqt] = cx0;
        side_xy[2 * sqt + 1] = cy0;
        sqt++;
        if (sqt == seed_cap) sqt = 0;
        sq_cnt++;
    }
    for (int j = 0; j < ny_s && gqt < seed_cap; j++) {
        float sy = ((float)j + 0.5f) * seed_step;
        if (sy < 1.0f || sy >= (float)(H - 1)) continue;
        for (int i = 0; i < nx_s && gqt < seed_cap; i++) {
            float sx = ((float)i + 0.5f) * seed_step;
            if (sx < 1.0f || sx >= (float)(W - 1)) continue;
            if (dark_gate > 0.0f) {
                float det_g = detail_f ? bv_clampf(sample_scalar_bilinear(detail_f, W, H, sx, sy), 0.0f, 1.0f) : 0.0f;
                float eff_gate = bv_clampf(dark_gate - (det_g > 0.65f ? ((det_g - 0.65f) / 0.35f) * 0.14f : 0.0f), 0.08f, 0.96f);
                if (sample_scalar_bilinear(tone_f, W, H, sx, sy) < eff_gate) continue;
            }
            grid_xy[2 * gqt] = sx;
            grid_xy[2 * gqt + 1] = sy;
            gqt++;
        }
    }

    int n_pts_used = 0;
    int n_strokes = 0;
    out_offsets[0] = 0;
    int self_ignore_steps = (int)floorf((3.2f * d_sep) / step_px) + 2;
    int max_bright_steps = (int)floorf((1.5f * d_sep) / step_px) + 2;
    int min_pts = (int)floorf(min_len_px / step_px) + 1;
    if (min_pts < 3) min_pts = 3;

    while ((sq_cnt > 0 || gqh < gqt) && n_strokes < max_strokes && n_pts_used + 8 < max_pts) {
        float sx, sy;
        if (sq_cnt > 0) {
            sx = side_xy[2 * sqh];
            sy = side_xy[2 * sqh + 1];
            sqh++;
            if (sqh == seed_cap) sqh = 0;
            sq_cnt--;
        } else {
            sx = grid_xy[2 * gqh];
            sy = grid_xy[2 * gqh + 1];
            gqh++;
        }

        if (sx < 1.0f || sy < 1.0f || sx >= (float)(W - 1) || sy >= (float)(H - 1)) continue;
        float det_s = detail_f ? bv_clampf(sample_scalar_bilinear(detail_f, W, H, sx, sy), 0.0f, 1.0f) : 0.0f;
        float loc_sep_s = d_sep / (1.0f + 0.58f * det_s);
        if (dark_gate > 0.0f) {
            float eff_gate = bv_clampf(dark_gate - (det_s > 0.65f ? ((det_s - 0.65f) / 0.35f) * 0.14f : 0.0f), 0.08f, 0.96f);
            if (sample_scalar_bilinear(tone_f, W, H, sx, sy) < eff_gate) continue;
        }
        if (grid_has_neighbor(sx, sy, loc_sep_s * loc_sep_s * 0.88f, cell_sz, gw, gh, head, next_node, out_xy, pt_sid, -1, 0)) {
            continue;
        }

        /* Seed direction */
        int ix0 = (int)bv_clampf(floorf(sx), 0.0f, (float)(W - 1));
        int iy0 = (int)bv_clampf(floorf(sy), 0.0f, (float)(H - 1));
        float tx0 = tx_f[iy0 * W + ix0];
        float ty0 = ty_f[iy0 * W + ix0];
        float init_dx = tx0 * cos_off - ty0 * sin_off;
        float init_dy = tx0 * sin_off + ty0 * cos_off;

        int n_f = 0, n_b = 0;
        for (int dir = 0; dir < 2; dir++) {
            float *buf = (dir == 0) ? tmp_fwd : tmp_bwd;
            float rx = (dir == 0) ? init_dx : -init_dx;
            float ry = (dir == 0) ? init_dy : -init_dy;
            float px = sx, py = sy;
            int cnt = 0;
            int bright_run = 0;
            int max_half = 2048;

            for (int st = 0; st < max_half; st++) {
                /* RK2 midpoint integration */
                float d1x, d1y;
                sample_aligned_dir(tx_f, ty_f, W, H, px, py, rx, ry, cos_off, sin_off, &d1x, &d1y);
                float mx = px + 0.5f * step_px * d1x;
                float my = py + 0.5f * step_px * d1y;
                if (!(mx >= 0.5f && my >= 0.5f && mx < (float)(W - 1) - 0.5f && my < (float)(H - 1) - 0.5f)) break;

                float d2x, d2y;
                sample_aligned_dir(tx_f, ty_f, W, H, mx, my, d1x, d1y, cos_off, sin_off, &d2x, &d2y);
                if (!(d2x * rx + d2y * ry >= 0.65f)) break;

                float nx = px + step_px * d2x;
                float ny = py + step_px * d2y;
                if (!(nx >= 0.5f && ny >= 0.5f && nx < (float)(W - 1) - 0.5f && ny < (float)(H - 1) - 0.5f)) break;

                float det_n = detail_f ? bv_clampf(sample_scalar_bilinear(detail_f, W, H, nx, ny), 0.0f, 1.0f) : 0.0f;
                float loc_sep = d_sep / (1.0f + 0.58f * det_n);
                float loc_test = loc_sep * test_ratio;
                float loc_test2 = loc_test * loc_test;

                if (dark_gate > 0.0f) {
                    float eff_gate = bv_clampf(dark_gate - (det_n > 0.65f ? ((det_n - 0.65f) / 0.35f) * 0.14f : 0.0f), 0.08f, 0.96f);
                    float t_val = sample_scalar_bilinear(tone_f, W, H, nx, ny);
                    if (t_val < eff_gate * 0.85f) {
                        bright_run++;
                        if (bright_run > max_bright_steps) break;
                    } else {
                        bright_run = 0;
                    }
                }

                /* Check collision against previously accepted streamlines */
                if (grid_has_neighbor(nx, ny, loc_test2, cell_sz, gw, gh, head, next_node, out_xy, pt_sid, -1, 0)) {
                    break;
                }
                /* Check self-collision against earlier samples on THIS same streamline */
                int self_hit = 0;
                for (int k = 0; k + self_ignore_steps < cnt; k += 2) {
                    float ddx = buf[2 * k] - nx;
                    float ddy = buf[2 * k + 1] - ny;
                    if (ddx * ddx + ddy * ddy < loc_test2) { self_hit = 1; break; }
                }
                if (self_hit) break;
                if (dir == 1) {
                    for (int k = self_ignore_steps; k < n_f; k += 2) {
                        float ddx = tmp_fwd[2 * k] - nx;
                        float ddy = tmp_fwd[2 * k + 1] - ny;
                        if (ddx * ddx + ddy * ddy < loc_test2) { self_hit = 1; break; }
                    }
                    if (self_hit) break;
                }

                buf[2 * cnt] = nx;
                buf[2 * cnt + 1] = ny;
                cnt++;
                px = nx; py = ny;
                rx = d2x; ry = d2y;
            }
            if (dir == 0) n_f = cnt;
            else n_b = cnt;
        }

        int total = n_b + 1 + n_f;
        if (total < min_pts || n_pts_used + total > max_pts) continue;

        /* Commit streamline from tail of backward -> seed -> tip of forward */
        int sid = n_strokes;
        int start_idx = n_pts_used;
        for (int k = n_b - 1; k >= 0; k--) {
            out_xy[2 * n_pts_used] = tmp_bwd[2 * k];
            out_xy[2 * n_pts_used + 1] = tmp_bwd[2 * k + 1];
            n_pts_used++;
        }
        out_xy[2 * n_pts_used] = sx;
        out_xy[2 * n_pts_used + 1] = sy;
        n_pts_used++;
        for (int k = 0; k < n_f; k++) {
            out_xy[2 * n_pts_used] = tmp_fwd[2 * k];
            out_xy[2 * n_pts_used + 1] = tmp_fwd[2 * k + 1];
            n_pts_used++;
        }

        /* Insert committed points into spatial grid and enqueue adaptive Jobard-Lefer side seeds */
        int seed_stride = (int)floorf((d_sep * 0.95f) / step_px);
        if (seed_stride < 2) seed_stride = 2;
        for (int idx = start_idx; idx < n_pts_used; idx++) {
            float px = out_xy[2 * idx];
            float py = out_xy[2 * idx + 1];
            int gx = (int)floorf(px / cell_sz);
            int gy = (int)floorf(py / cell_sz);
            if (gx >= 0 && gx < gw && gy >= 0 && gy < gh) {
                int cell = gy * gw + gx;
                pt_sid[idx] = sid;
                next_node[idx] = head[cell];
                head[cell] = idx;
            }
            if (((idx - start_idx) % seed_stride) == 0 && idx > start_idx && idx + 1 < n_pts_used && sq_cnt + 2 <= seed_cap) {
                float ddx = out_xy[2 * (idx + 1)] - out_xy[2 * (idx - 1)];
                float ddy = out_xy[2 * (idx + 1) + 1] - out_xy[2 * (idx - 1) + 1];
                float ln = sqrtf(ddx * ddx + ddy * ddy);
                if (ln > 1e-5f) {
                    float nx = -ddy / ln;
                    float ny = ddx / ln;
                    float det_p = detail_f ? bv_clampf(sample_scalar_bilinear(detail_f, W, H, px, py), 0.0f, 1.0f) : 0.0f;
                    float off = (d_sep / (1.0f + 0.58f * det_p)) * 1.01f;
                    side_xy[2 * sqt] = px + nx * off;
                    side_xy[2 * sqt + 1] = py + ny * off;
                    sqt++;
                    if (sqt == seed_cap) sqt = 0;
                    side_xy[2 * sqt] = px - nx * off;
                    side_xy[2 * sqt + 1] = py - ny * off;
                    sqt++;
                    if (sqt == seed_cap) sqt = 0;
                    sq_cnt += 2;
                }
            }
        }

        n_strokes++;
        out_offsets[n_strokes] = n_pts_used;
    }

    free(head); free(next_node); free(pt_sid); free(tmp_fwd); free(tmp_bwd); free(grid_xy); free(side_xy);
    return n_strokes;
}

/* Fast freestanding C99 Schneider least-squares cubic Bézier + width-profile fitter.
 * Writes 10 floats per cubic: [p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y, r0, r3].
 */
static void fit_cubic_rec(
    const float *pts_xy,
    const float *rads,
    int i0,
    int i1,
    float curve_tol,
    float width_tol,
    int depth,
    float *out_cubics,
    int *n_out,
    int max_out,
    float *t_buf
) {
    int m = i1 - i0 + 1;
    if (m < 2 || *n_out >= max_out) return;
    float p0x = pts_xy[2 * i0], p0y = pts_xy[2 * i0 + 1];
    float p3x = pts_xy[2 * i1], p3y = pts_xy[2 * i1 + 1];
    float r0 = rads[i0], r3 = rads[i1];

    if (m == 2) {
        int o = (*n_out) * 10;
        out_cubics[o + 0] = p0x; out_cubics[o + 1] = p0y;
        out_cubics[o + 2] = p0x + (p3x - p0x) * (1.0f / 3.0f);
        out_cubics[o + 3] = p0y + (p3y - p0y) * (1.0f / 3.0f);
        out_cubics[o + 4] = p0x + (p3x - p0x) * (2.0f / 3.0f);
        out_cubics[o + 5] = p0y + (p3y - p0y) * (2.0f / 3.0f);
        out_cubics[o + 6] = p3x; out_cubics[o + 7] = p3y;
        out_cubics[o + 8] = r0; out_cubics[o + 9] = r3;
        (*n_out)++;
        return;
    }

    t_buf[0] = 0.0f;
    for (int k = 1; k < m; k++) {
        float dx = pts_xy[2 * (i0 + k)] - pts_xy[2 * (i0 + k - 1)];
        float dy = pts_xy[2 * (i0 + k) + 1] - pts_xy[2 * (i0 + k - 1) + 1];
        t_buf[k] = t_buf[k - 1] + sqrtf(dx * dx + dy * dy);
    }
    float tot = t_buf[m - 1];
    if (tot < 1e-6f) return;
    float inv_tot = 1.0f / tot;
    for (int k = 0; k < m; k++) t_buf[k] *= inv_tot;

    int ek = m - 1 < 3 ? m - 1 : 3;
    float v1x = pts_xy[2 * (i0 + ek)] - p0x, v1y = pts_xy[2 * (i0 + ek) + 1] - p0y;
    float v2x = pts_xy[2 * (i1 - ek)] - p3x, v2y = pts_xy[2 * (i1 - ek) + 1] - p3y;
    float l1 = sqrtf(v1x * v1x + v1y * v1y);
    float l2 = sqrtf(v2x * v2x + v2y * v2y);
    float t1x = l1 > 1e-6f ? v1x / l1 : 1.0f, t1y = l1 > 1e-6f ? v1y / l1 : 0.0f;
    float t2x = l2 > 1e-6f ? v2x / l2 : -1.0f, t2y = l2 > 1e-6f ? v2y / l2 : 0.0f;

    double c00 = 0.0, c01 = 0.0, c11 = 0.0, x0 = 0.0, x1 = 0.0;
    for (int k = 0; k < m; k++) {
        double t = (double)t_buf[k];
        double mt = 1.0 - t;
        double b0 = mt * mt * mt;
        double b1 = 3.0 * mt * mt * t;
        double b2 = 3.0 * mt * t * t;
        double b3 = t * t * t;
        double a1x = b1 * t1x, a1y = b1 * t1y;
        double a2x = b2 * t2x, a2y = b2 * t2y;
        c00 += a1x * a1x + a1y * a1y;
        c01 += a1x * a2x + a1y * a2y;
        c11 += a2x * a2x + a2y * a2y;
        double rx = (double)pts_xy[2 * (i0 + k)] - (b0 + b1) * p0x - (b2 + b3) * p3x;
        double ry = (double)pts_xy[2 * (i0 + k) + 1] - (b0 + b1) * p0y - (b2 + b3) * p3y;
        x0 += a1x * rx + a1y * ry;
        x1 += a2x * rx + a2y * ry;
    }
    double det = c00 * c11 - c01 * c01;
    double chord = (double)sqrtf((p3x - p0x) * (p3x - p0x) + (p3y - p0y) * (p3y - p0y));
    double def_a = chord / 3.0;
    double a1 = fabs(det) > 1e-9 ? (c11 * x0 - c01 * x1) / det : def_a;
    double a2 = fabs(det) > 1e-9 ? (c00 * x1 - c01 * x0) / det : def_a;
    double seg_eps = 1e-6 * (chord > 1.0 ? chord : 1.0);
    if (a1 < seg_eps || a2 < seg_eps || a1 > chord * 1.5 || a2 > chord * 1.5) {
        a1 = a2 = def_a;
    }
    float p1x = p0x + (float)(t1x * a1), p1y = p0y + (float)(t1y * a1);
    float p2x = p3x + (float)(t2x * a2), p2y = p3y + (float)(t2y * a2);

    float max_err = -1.0f, max_w_err = -1.0f;
    int max_i = 0, w_i = 0;
    for (int k = 0; k < m; k++) {
        float t = t_buf[k];
        float mt = 1.0f - t;
        float mt2 = mt * mt, t2 = t * t;
        float ex = mt2 * mt * p0x + 3.0f * mt2 * t * p1x + 3.0f * mt * t2 * p2x + t2 * t * p3x;
        float ey = mt2 * mt * p0y + 3.0f * mt2 * t * p1y + 3.0f * mt * t2 * p2y + t2 * t * p3y;
        float dx = pts_xy[2 * (i0 + k)] - ex;
        float dy = pts_xy[2 * (i0 + k) + 1] - ey;
        float err = sqrtf(dx * dx + dy * dy);
        if (err > max_err) { max_err = err; max_i = k; }
        float we = fabsf(rads[i0 + k] - (mt * r0 + t * r3));
        if (we > max_w_err) { max_w_err = we; w_i = k; }
    }

    if ((max_err <= curve_tol && max_w_err <= width_tol) || m <= 4 || depth >= 10) {
        int o = (*n_out) * 10;
        out_cubics[o + 0] = p0x; out_cubics[o + 1] = p0y;
        out_cubics[o + 2] = p1x; out_cubics[o + 3] = p1y;
        out_cubics[o + 4] = p2x; out_cubics[o + 5] = p2y;
        out_cubics[o + 6] = p3x; out_cubics[o + 7] = p3y;
        out_cubics[o + 8] = r0; out_cubics[o + 9] = r3;
        (*n_out)++;
        return;
    }

    int split = (max_err / (curve_tol > 1e-6f ? curve_tol : 1e-6f) >= max_w_err / (width_tol > 1e-6f ? width_tol : 1e-6f)) ? max_i : w_i;
    if (split < 2) split = 2;
    if (split > m - 3) split = m - 3;
    fit_cubic_rec(pts_xy, rads, i0, i0 + split, curve_tol, width_tol, depth + 1, out_cubics, n_out, max_out, t_buf);
    fit_cubic_rec(pts_xy, rads, i0 + split, i1, curve_tol, width_tol, depth + 1, out_cubics, n_out, max_out, t_buf);
}

int bv_fit_cubics(
    const float *pts_xy,
    const float *rads,
    int n_pts,
    float curve_tol,
    float width_tol,
    float *out_cubics,
    int max_cubics
) {
    if (!pts_xy || !rads || !out_cubics || n_pts < 2 || n_pts > 16777216 || max_cubics < 1 || max_cubics > 4194304) return 0;
    curve_tol = bv_cleanf(curve_tol, 0.40f, 1e-4f, 100.0f);
    width_tol = bv_cleanf(width_tol, 0.25f, 1e-4f, 100.0f);
    float *t_buf = (float *)malloc((size_t)n_pts * sizeof(float));
    if (!t_buf) return 0;
    int n_out = 0;
    fit_cubic_rec(pts_xy, rads, 0, n_pts - 1, curve_tol, width_tol, 0, out_cubics, &n_out, max_cubics, t_buf);
    free(t_buf);
    return n_out;
}
