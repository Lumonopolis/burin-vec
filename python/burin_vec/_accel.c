/* Portable freestanding C99 / WASM-SIMD128 kernel for burin-vec:
 *   1. Row-major SIMD128 Gaussian smoothing + band-limited half-res Structure Tensor & harmonic ETF.
 *   2. Band-limited half-res Shi-Tomasi adaptive micro-detail saliency + full-res artist brushes.
 *   3. O(1) Jobard-Lefer evenly-spaced RK2 streamline integrator with O(1) grid self-collision rollback.
 *   4. CSR perpendicular-cone Voronoi photometric equilibration + crosshatch-aware widths + duty-cycle stipple + batched cubics.
 *   5. Cache-contiguous greedy nearest-neighbor + reversal TSP stroke ordering.
 * Compiles natively (.so for Python) and to strictly freestanding wasm32-simd128 from one source.
 */
#include <stddef.h>
#include <stdint.h>

#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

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
        if (__builtin_wasm_memory_grow(0, (int)need_pages) == (size_t)-1) __builtin_trap();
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

/* Shared deterministic expf/logf/powf/sincosf/acos_over_pi across native C99, WASM, and pure TS (0-ULP parity). */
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

static float bv_logf(float x) {
    if (x <= 1e-30f) return -69.07755f;
    uint32_t bits;
    memcpy(&bits, &x, 4);
    int32_t e = (int32_t)((bits >> 23) & 0xFFu) - 127;
    bits = (bits & 0x007FFFFFu) | 0x3F800000u;
    float m;
    memcpy(&m, &bits, 4);
    if (m > 1.41421356f) {
        m *= 0.5f;
        e++;
    }
    float y = (m - 1.0f) / (m + 1.0f);
    float y2 = y * y;
    float p = 2.0f * y * (1.0f + y2 * (0.33333334f + y2 * (0.20000000f + y2 * (0.14285715f + y2 * 0.11111111f))));
    return p + (float)e * 0.69314718f;
}

static float bv_powf(float a, float b) {
    if (a <= 0.0f) return 0.0f;
    if (b == 1.0f) return a;
    if (b == 0.0f) return 1.0f;
    return bv_expf(b * bv_logf(a));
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

static float bv_acos_over_pi(float z) {
    if (z <= -1.0f) return 1.0f;
    if (z >= 1.0f) return 0.0f;
    float a = z < 0.0f ? -z : z;
    float res;
    if (a <= 0.72f) {
        float a2 = a * a;
        res = 0.5f - a * (0.31830989f + a2 * (0.05305165f + a2 * (0.02387324f + a2 * 0.01420000f)));
    } else {
        float d = 1.0f - a;
        res = sqrtf(2.0f * d) * 0.31830989f * (1.0f + d * (0.08333334f + d * 0.01875000f));
    }
    return z < 0.0f ? (1.0f - res) : res;
}

static inline int bv_isfinitef(float x) { return (x - x) == 0.0f; }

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

/* Row-major cache-coherent O(1)/px sliding box blur (0-ULP bit-identical to scalar double loop). */
static void box_blur_1d_h(const float *src, float *dst, int W, int H, int r) {
    double inv = 1.0 / (double)(2 * r + 1);
    for (int y = 0; y < H; y++) {
        const float *srow = src + (size_t)y * W;
        float *drow = dst + (size_t)y * W;
        double acc = (double)srow[0] * (double)(r + 1);
        for (int k = 1; k <= r; k++) {
            int sx = k < W ? k : W - 1;
            acc += (double)srow[sx];
        }
        int x_mid_end = W - r - 1;
        int x = 0;
        for (; x < W && x <= r; x++) {
            drow[x] = (float)(acc * inv);
            int x_add = x + r + 1;
            if (x_add >= W) x_add = W - 1;
            acc += (double)srow[x_add] - (double)srow[0];
        }
        for (; x < x_mid_end; x++) {
            drow[x] = (float)(acc * inv);
            acc += (double)srow[x + r + 1] - (double)srow[x - r];
        }
        for (; x < W; x++) {
            drow[x] = (float)(acc * inv);
            int x_add = x + r + 1;
            if (x_add >= W) x_add = W - 1;
            int x_sub = x - r;
            if (x_sub < 0) x_sub = 0;
            acc += (double)srow[x_add] - (double)srow[x_sub];
        }
    }
}

static void box_blur_1d_v(const float *src, float *dst, double *acc_row, int W, int H, int r) {
    double inv = 1.0 / (double)(2 * r + 1);
    double r1 = (double)(r + 1);
    for (int x = 0; x < W; x++) acc_row[x] = (double)src[x] * r1;
    for (int k = 1; k <= r; k++) {
        int sy = k < H ? k : H - 1;
        const float *srow = src + (size_t)sy * W;
        int x = 0;
#ifdef __wasm_simd128__
        for (; x + 4 <= W; x += 4) {
            v128_t f4 = wasm_v128_load(srow + x);
            v128_t lo = wasm_f64x2_promote_low_f32x4(f4);
            v128_t hi = wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(f4, f4, 2, 3, 2, 3));
            wasm_v128_store(acc_row + x, wasm_f64x2_add(wasm_v128_load(acc_row + x), lo));
            wasm_v128_store(acc_row + x + 2, wasm_f64x2_add(wasm_v128_load(acc_row + x + 2), hi));
        }
#endif
        for (; x < W; x++) acc_row[x] += (double)srow[x];
    }

#ifdef __wasm_simd128__
    v128_t vinv = wasm_f64x2_splat(inv);
#endif
    for (int y = 0; y < H; y++) {
        float *drow = dst + (size_t)y * W;
        int y_add = y + r + 1;
        if (y_add >= H) y_add = H - 1;
        int y_sub = y - r;
        if (y_sub < 0) y_sub = 0;
        const float *add_row = src + (size_t)y_add * W;
        const float *sub_row = src + (size_t)y_sub * W;
        int x = 0;
#ifdef __wasm_simd128__
        for (; x + 4 <= W; x += 4) {
            v128_t a0 = wasm_v128_load(acc_row + x);
            v128_t a1 = wasm_v128_load(acc_row + x + 2);
            v128_t p0 = wasm_f32x4_demote_f64x2_zero(wasm_f64x2_mul(a0, vinv));
            v128_t p1 = wasm_f32x4_demote_f64x2_zero(wasm_f64x2_mul(a1, vinv));
            wasm_v128_store(drow + x, wasm_i32x4_shuffle(p0, p1, 0, 1, 4, 5));

            v128_t fa = wasm_v128_load(add_row + x);
            v128_t fs = wasm_v128_load(sub_row + x);
            v128_t da0 = wasm_f64x2_sub(wasm_f64x2_promote_low_f32x4(fa), wasm_f64x2_promote_low_f32x4(fs));
            v128_t da1 = wasm_f64x2_sub(
                wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(fa, fa, 2, 3, 2, 3)),
                wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(fs, fs, 2, 3, 2, 3))
            );
            wasm_v128_store(acc_row + x, wasm_f64x2_add(a0, da0));
            wasm_v128_store(acc_row + x + 2, wasm_f64x2_add(a1, da1));
        }
#endif
        for (; x < W; x++) {
            drow[x] = (float)(acc_row[x] * inv);
            acc_row[x] += (double)add_row[x] - (double)sub_row[x];
        }
    }
}

static void gaussian_blur_f32(const float *src, float *dst, float *tmp, double *acc_row, int W, int H, float sigma) {
    int N = W * H;
    if (!bv_isfinitef(sigma) || sigma <= 0.15f) {
        memcpy(dst, src, (size_t)N * sizeof(float));
        return;
    }
    if (sigma > 64.0f) sigma = 64.0f;
    if (sigma >= 1.6f) {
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
        box_blur_1d_v(tmp, dst, acc_row, W, H, r0);
        box_blur_1d_h(dst, tmp, W, H, r1);
        box_blur_1d_v(tmp, dst, acc_row, W, H, r1);
        box_blur_1d_h(dst, tmp, W, H, r2);
        box_blur_1d_v(tmp, dst, acc_row, W, H, r2);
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
        const float *srow = src + (size_t)y * W;
        float *trow = tmp + (size_t)y * W;
        int x = 0;
        for (; x < rad && x < W; x++) {
            float acc = 0.0f;
            for (int k = -rad; k <= rad; k++) {
                int sx = x + k;
                if (sx < 0) sx = 0;
                else if (sx >= W) sx = W - 1;
                acc += srow[sx] * ker[k + rad];
            }
            trow[x] = acc;
        }
        int x_end = W - rad;
#ifdef __wasm_simd128__
        for (; x + 4 <= x_end; x += 4) {
            v128_t acc = wasm_f32x4_splat(0.0f);
            for (int k = -rad; k <= rad; k++) {
                acc = wasm_f32x4_add(acc, wasm_f32x4_mul(wasm_v128_load(srow + x + k), wasm_f32x4_splat(ker[k + rad])));
            }
            wasm_v128_store(trow + x, acc);
        }
#endif
        for (; x < x_end; x++) {
            float acc = 0.0f;
            for (int k = -rad; k <= rad; k++) acc += srow[x + k] * ker[k + rad];
            trow[x] = acc;
        }
        for (; x < W; x++) {
            float acc = 0.0f;
            for (int k = -rad; k <= rad; k++) {
                int sx = x + k;
                if (sx < 0) sx = 0;
                else if (sx >= W) sx = W - 1;
                acc += srow[sx] * ker[k + rad];
            }
            trow[x] = acc;
        }
    }

    for (int y = 0; y < H; y++) {
        float *drow = dst + (size_t)y * W;
        const float *rows[17];
        for (int k = -rad; k <= rad; k++) {
            int sy = y + k;
            if (sy < 0) sy = 0;
            else if (sy >= H) sy = H - 1;
            rows[k + rad] = tmp + (size_t)sy * W;
        }
        int x = 0;
#ifdef __wasm_simd128__
        for (; x + 4 <= W; x += 4) {
            v128_t acc = wasm_f32x4_splat(0.0f);
            for (int k = 0; k <= 2 * rad; k++) {
                acc = wasm_f32x4_add(acc, wasm_f32x4_mul(wasm_v128_load(rows[k] + x), wasm_f32x4_splat(ker[k])));
            }
            wasm_v128_store(drow + x, acc);
        }
#endif
        for (; x < W; x++) {
            float acc = 0.0f;
            for (int k = 0; k <= 2 * rad; k++) acc += rows[k][x] * ker[k];
            drow[x] = acc;
        }
    }
}

static inline float bilerp4(float v00, float v10, float v01, float v11, float fx, float fy) {
    float top = v00 + fx * (v10 - v00);
    float bot = v01 + fx * (v11 - v01);
    return top + fy * (bot - top);
}

/* Fast exact 2x bilinear upsample of a single half-res channel (0-ULP identical to sample_bilinear_half). */
static void upsample_half_1ch(const float *arr2, int Wt, int Ht, float *dst, int W, int H) {
    for (int y = 0; y < H; y++) {
        float *drow = dst + (size_t)y * W;
        int iy = (y > 0) ? ((y - 1) >> 1) : 0;
        float fy = (y == 0) ? 0.0f : ((y & 1) ? 0.25f : 0.75f);
        if (iy >= Ht - 1) { iy = Ht - 1; fy = 0.0f; }
        int iy1 = iy + 1 < Ht ? iy + 1 : Ht - 1;
        const float *r0 = arr2 + (size_t)iy * Wt;
        const float *r1 = arr2 + (size_t)iy1 * Wt;

        drow[0] = r0[0] + fy * (r1[0] - r0[0]);
        int x = 1;
        int x_lim = (Wt - 1) * 2;
        if (x_lim > W - 1) x_lim = W - 1;
        for (int k = 0; x + 1 <= x_lim; k++, x += 2) {
            float a00 = r0[k], a10 = r0[k + 1], a01 = r1[k], a11 = r1[k + 1];
            float d0 = a10 - a00, d1 = a11 - a01;
            float t1 = a00 + 0.25f * d0, b1 = a01 + 0.25f * d1;
            float t2 = a00 + 0.75f * d0, b2 = a01 + 0.75f * d1;
            drow[x]     = t1 + fy * (b1 - t1);
            drow[x + 1] = t2 + fy * (b2 - t2);
        }
        for (; x < W; x++) {
            float sx = ((float)x - 0.5f) * 0.5f;
            if (sx < 0.0f) sx = 0.0f;
            if (sx > (float)(Wt - 1)) sx = (float)(Wt - 1);
            int ix = (int)sx;
            int ix1 = ix + 1 < Wt ? ix + 1 : Wt - 1;
            float fx = sx - (float)ix;
            drow[x] = bilerp4(r0[ix], r0[ix1], r1[ix], r1[ix1], fx, fy);
        }
    }
}

/* Core structure-tensor + double-angle harmonic ETF + singularity-resolved unit (u_mix, v_mix) on (Wt, Ht). */
static void solve_tensor_etf(
    float *jxx, float *jxy, float *jyy,
    float *u_f, float *v_f, float *coh_out, float *sm_coh, float *mg_out,
    float *tmp, double *acc_row,
    int Wt, int Ht, float st, int use_half, float fs, float base_w, float cb2, float sb2
) {
    int Nt = Wt * Ht;
    gaussian_blur_f32(jxx, u_f, tmp, acc_row, Wt, Ht, st); memcpy(jxx, u_f, (size_t)Nt * sizeof(float));
    gaussian_blur_f32(jxy, u_f, tmp, acc_row, Wt, Ht, st); memcpy(jxy, u_f, (size_t)Nt * sizeof(float));
    gaussian_blur_f32(jyy, u_f, tmp, acc_row, Wt, Ht, st); memcpy(jyy, u_f, (size_t)Nt * sizeof(float));

    for (int i = 0; i < Nt; i++) {
        float a = jxx[i] > 0.0f ? jxx[i] : 0.0f;
        float b = jxy[i];
        float c = jyy[i] > 0.0f ? jyy[i] : 0.0f;
        float diff = a - c;
        float disc = sqrtf(diff * diff + 4.0f * b * b);
        float trace = a + c;
        float lam1 = 0.5f * (trace + disc);
        if (lam1 < 0.0f) lam1 = 0.0f;
        float g_norm = bv_clampf((sqrtf(lam1) - 0.0045f) / 0.0155f, 0.0f, 1.0f);
        float mag_gate = g_norm * g_norm * (3.0f - 2.0f * g_norm);
        float aniso = disc / (trace + 1e-7f);
        float coh = bv_clampf(aniso * aniso * mag_gate, 0.0f, 1.0f);
        coh_out[i] = coh;
        mg_out[i] = mag_gate;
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

    gaussian_blur_f32(coh_out, sm_coh, tmp, acc_row, Wt, Ht, st * 1.15f);
    float diff_sig = st * 1.8f;
    float max_diff = use_half ? 4.6f : 10.0f;
    if (diff_sig > max_diff) diff_sig = max_diff;
    gaussian_blur_f32(u_f, jxx, tmp, acc_row, Wt, Ht, diff_sig);
    gaussian_blur_f32(v_f, jyy, tmp, acc_row, Wt, Ht, diff_sig);
    for (int i = 0; i < Nt; i++) {
        float w_sharp = fs * coh_out[i] * 0.75f;
        u_f[i] = jxx[i] + w_sharp * u_f[i];
        v_f[i] = jyy[i] + w_sharp * v_f[i];
    }
    gaussian_blur_f32(u_f, jxx, tmp, acc_row, Wt, Ht, st * 0.85f);
    gaussian_blur_f32(v_f, jyy, tmp, acc_row, Wt, Ht, st * 0.85f);

    /* Resolve coherence blend + singularity perturbation into unit double-angle (jxx, jyy) on (Wt, Ht) */
    for (int i = 0; i < Nt; i++) {
        float u = jxx[i], v = jyy[i];
        float len = sqrtf(u * u + v * v);
        float uf = cb2, vf = sb2;
        if (len > 1e-7f) { uf = u / len; vf = v / len; }
        float t_coh = bv_clampf((sm_coh[i] - 0.04f) / 0.22f, 0.0f, 1.0f);
        float blend = fs * t_coh * t_coh * (3.0f - 2.0f * t_coh);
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
            jxx[i] = u_mix / mlen;
            jyy[i] = v_mix / mlen;
        } else {
            jxx[i] = cb2;
            jyy[i] = sb2;
        }
    }
}

static inline void double_angle_to_tangent(
    float u, float v, float c_base, float s_base, float *tx_dst, float *ty_dst
) {
    float mlen = sqrtf(u * u + v * v);
    if (mlen > 1e-7f) {
        float un = bv_clampf(u / mlen, -1.0f, 1.0f);
        float tx = sqrtf(bv_clampf(0.5f * (1.0f + un), 0.0f, 1.0f));
        float ty = sqrtf(bv_clampf(0.5f * (1.0f - un), 0.0f, 1.0f));
        if (v < 0.0f) ty = -ty;
        *tx_dst = tx;
        *ty_dst = ty;
    } else {
        *tx_dst = c_base;
        *ty_dst = s_base;
    }
}

/* Compute smoothed darkness tone map + double-angle harmonic structure-tensor ETF field. */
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
    double *acc_row = (double *)malloc((size_t)W * sizeof(double));
    if (!lum || !sm || !tmp || !acc_row) {
        memset(tx_out, 0, (size_t)N * sizeof(float));
        memset(ty_out, 0, (size_t)N * sizeof(float));
        memset(coh_out, 0, (size_t)N * sizeof(float));
        memset(tone_out, 0, (size_t)N * sizeof(float));
        free(lum); free(sm); free(tmp); free(acc_row);
        return;
    }

    const float inv255 = 1.0f / 255.0f;
    int i_l = 0;
#ifdef __wasm_simd128__
    v128_t v_inv255 = wasm_f32x4_splat(inv255);
    for (; i_l + 4 <= N; i_l += 4) {
        v128_t vi = wasm_i32x4_make((int32_t)gray[i_l], (int32_t)gray[i_l + 1], (int32_t)gray[i_l + 2], (int32_t)gray[i_l + 3]);
        wasm_v128_store(lum + i_l, wasm_f32x4_mul(wasm_f32x4_convert_i32x4(vi), v_inv255));
    }
#endif
    for (; i_l < N; i_l++) lum[i_l] = (float)gray[i_l] * inv255;

    float sg_eff = sigma_grad > 0.3f ? sigma_grad : 1.2f;
    gaussian_blur_f32(lum, sm, tmp, acc_row, W, H, sg_eff);

    float st = sigma_tensor > 0.5f ? sigma_tensor : 3.2f;
    float base_rad = base_angle_deg * (BV_PI / 180.0f);
    float sb2, cb2, s_base, c_base;
    bv_sincosf(2.0f * base_rad, &sb2, &cb2);
    bv_sincosf(base_rad, &s_base, &c_base);
    float fs = bv_clampf(flow_strength, 0.0f, 1.0f);
    float base_w = (1.0f - fs) * 0.45f + 0.012f;

    int use_half = (W >= 64 && H >= 64 && st >= 2.0f);
    int Wt = use_half ? ((W + 1) >> 1) : W;
    int Ht = use_half ? ((H + 1) >> 1) : H;
    int Nt = Wt * Ht;
    float *jxx = (float *)malloc((size_t)Nt * sizeof(float));
    float *jxy = (float *)malloc((size_t)Nt * sizeof(float));
    float *jyy = (float *)malloc((size_t)Nt * sizeof(float));
    float *u_f = (float *)malloc((size_t)Nt * sizeof(float));
    float *v_f = (float *)malloc((size_t)Nt * sizeof(float));
    float *coh_t = (float *)malloc((size_t)Nt * sizeof(float));
    float *smc_t = (float *)malloc((size_t)Nt * sizeof(float));
    float *mg_t = (float *)malloc((size_t)Nt * sizeof(float));
    if (!jxx || !jxy || !jyy || !u_f || !v_f || !coh_t || !smc_t || !mg_t) {
        memset(tx_out, 0, (size_t)N * sizeof(float));
        memset(ty_out, 0, (size_t)N * sizeof(float));
        memset(coh_out, 0, (size_t)N * sizeof(float));
        memset(tone_out, 0, (size_t)N * sizeof(float));
        free(jxx); free(jxy); free(jyy); free(u_f); free(v_f); free(coh_t); free(smc_t); free(mg_t);
        free(lum); free(sm); free(tmp); free(acc_row);
        return;
    }

    if (edge_boost > 0.001f) {
        float dog_wide = sg_eff > 2.4f ? (sg_eff * 1.5f) : 3.2f;
        if (use_half) {
            for (int y2 = 0; y2 < Ht; y2++) {
                int y0 = y2 * 2, y1 = y0 + 1 < H ? y0 + 1 : H - 1;
                const float *r0 = lum + (size_t)y0 * W;
                const float *r1 = lum + (size_t)y1 * W;
                float *dst2 = u_f + (size_t)y2 * Wt;
                for (int x2 = 0; x2 < Wt; x2++) {
                    int x0 = x2 * 2, x1 = x0 + 1 < W ? x0 + 1 : W - 1;
                    dst2[x2] = 0.25f * (r0[x0] + r0[x1] + r1[x0] + r1[x1]);
                }
            }
            gaussian_blur_f32(u_f, v_f, tmp, acc_row, Wt, Ht, dog_wide * 0.5f);
            upsample_half_1ch(v_f, Wt, Ht, tmp, W, H);
            for (int i = 0; i < N; i++) {
                tone_out[i] = bv_clampf(1.0f - (lum[i] + edge_boost * (sm[i] - tmp[i])), 0.0f, 1.0f);
            }
        } else {
            gaussian_blur_f32(lum, jxx, tmp, acc_row, W, H, dog_wide);
            for (int i = 0; i < N; i++) {
                tone_out[i] = bv_clampf(1.0f - (lum[i] + edge_boost * (sm[i] - jxx[i])), 0.0f, 1.0f);
            }
        }
    } else {
        for (int i = 0; i < N; i++) tone_out[i] = bv_clampf(1.0f - lum[i], 0.0f, 1.0f);
    }

    const float inv32 = 1.0f / 32.0f;
    if (use_half) {
        for (int y2 = 0; y2 < Ht; y2++) {
            int ya = y2 * 2, yb = ya + 1 < H ? ya + 1 : H - 1;
            int ys[2] = { ya, yb };
            int row2 = y2 * Wt;
            int ok_y = (ya > 0 && yb < H - 1);
            const float *rm0 = ok_y ? (sm + (size_t)(ya - 1) * W) : NULL;
            const float *r00 = ok_y ? (sm + (size_t)ya * W) : NULL;
            const float *rp0 = ok_y ? (sm + (size_t)(ya + 1) * W) : NULL;
            const float *rp1 = ok_y ? (sm + (size_t)(yb + 1) * W) : NULL;
            for (int x2 = 0; x2 < Wt; x2++) {
                int xa = x2 * 2, xb = xa + 1 < W ? xa + 1 : W - 1;
                if (ok_y && xa > 0 && xb < W - 1) {
                    float gx0 = (3.0f * (rm0[xa + 1] - rm0[xa - 1]) + 10.0f * (r00[xa + 1] - r00[xa - 1]) + 3.0f * (rp0[xa + 1] - rp0[xa - 1])) * inv32;
                    float gy0 = (3.0f * (rp0[xa - 1] - rm0[xa - 1]) + 10.0f * (rp0[xa] - rm0[xa]) + 3.0f * (rp0[xa + 1] - rm0[xa + 1])) * inv32;
                    float gx1 = (3.0f * (rm0[xb + 1] - rm0[xb - 1]) + 10.0f * (r00[xb + 1] - r00[xb - 1]) + 3.0f * (rp0[xb + 1] - rp0[xb - 1])) * inv32;
                    float gy1 = (3.0f * (rp0[xb - 1] - rm0[xb - 1]) + 10.0f * (rp0[xb] - rm0[xb]) + 3.0f * (rp0[xb + 1] - rm0[xb + 1])) * inv32;
                    float gx2 = (3.0f * (r00[xa + 1] - r00[xa - 1]) + 10.0f * (rp0[xa + 1] - rp0[xa - 1]) + 3.0f * (rp1[xa + 1] - rp1[xa - 1])) * inv32;
                    float gy2 = (3.0f * (rp1[xa - 1] - r00[xa - 1]) + 10.0f * (rp1[xa] - r00[xa]) + 3.0f * (rp1[xa + 1] - r00[xa + 1])) * inv32;
                    float gx3 = (3.0f * (r00[xb + 1] - r00[xb - 1]) + 10.0f * (rp0[xb + 1] - rp0[xb - 1]) + 3.0f * (rp1[xb + 1] - rp1[xb - 1])) * inv32;
                    float gy3 = (3.0f * (rp1[xb - 1] - r00[xb - 1]) + 10.0f * (rp1[xb] - r00[xb]) + 3.0f * (rp1[xb + 1] - r00[xb + 1])) * inv32;
                    jxx[row2 + x2] = 0.25f * (((gx0 * gx0 + gx1 * gx1) + gx2 * gx2) + gx3 * gx3);
                    jxy[row2 + x2] = 0.25f * (((gx0 * gy0 + gx1 * gy1) + gx2 * gy2) + gx3 * gy3);
                    jyy[row2 + x2] = 0.25f * (((gy0 * gy0 + gy1 * gy1) + gy2 * gy2) + gy3 * gy3);
                    continue;
                }
                int xs[2] = { xa, xb };
                float sxx = 0.0f, sxy = 0.0f, syy = 0.0f;
                for (int dy = 0; dy < 2; dy++) {
                    int y = ys[dy], ym = y > 0 ? y - 1 : 0, yp = y < H - 1 ? y + 1 : H - 1;
                    const float *rm = sm + (size_t)ym * W, *r0 = sm + (size_t)y * W, *rp = sm + (size_t)yp * W;
                    for (int dx = 0; dx < 2; dx++) {
                        int x = xs[dx], xm = x > 0 ? x - 1 : 0, xp = x < W - 1 ? x + 1 : W - 1;
                        float gx = (3.0f * (rm[xp] - rm[xm]) + 10.0f * (r0[xp] - r0[xm]) + 3.0f * (rp[xp] - rp[xm])) * inv32;
                        float gy = (3.0f * (rp[xm] - rm[xm]) + 10.0f * (rp[x] - rm[x]) + 3.0f * (rp[xp] - rm[xp])) * inv32;
                        sxx += gx * gx; sxy += gx * gy; syy += gy * gy;
                    }
                }
                jxx[row2 + x2] = 0.25f * sxx; jxy[row2 + x2] = 0.25f * sxy; jyy[row2 + x2] = 0.25f * syy;
            }
        }
    } else {
        for (int y = 0; y < H; y++) {
            int ym = y > 0 ? y - 1 : 0, yp = y < H - 1 ? y + 1 : H - 1;
            const float *rm = sm + (size_t)ym * W, *r0 = sm + (size_t)y * W, *rp = sm + (size_t)yp * W;
            for (int x = 0; x < W; x++) {
                int xm = x > 0 ? x - 1 : 0, xp = x < W - 1 ? x + 1 : W - 1;
                float gx = (3.0f * (rm[xp] - rm[xm]) + 10.0f * (r0[xp] - r0[xm]) + 3.0f * (rp[xp] - rp[xm])) * inv32;
                float gy = (3.0f * (rp[xm] - rm[xm]) + 10.0f * (rp[x] - rm[x]) + 3.0f * (rp[xp] - rm[xp])) * inv32;
                int idx = y * W + x;
                jxx[idx] = gx * gx; jxy[idx] = gx * gy; jyy[idx] = gy * gy;
            }
        }
    }

    /* 0.46x half-res sigma compensates the 2x2 box downsample variance so sharp corners stay crisp. */
    solve_tensor_etf(jxx, jxy, jyy, u_f, v_f, coh_t, smc_t, mg_t, tmp, acc_row, Wt, Ht, use_half ? (st * 0.46f) : st, use_half, fs, base_w, cb2, sb2);

    if (use_half) {
        upsample_half_1ch(coh_t, Wt, Ht, coh_out, W, H);
        upsample_half_1ch(jxx, Wt, Ht, tx_out, W, H);   /* temp: upsampled unit u_mix */
        upsample_half_1ch(jyy, Wt, Ht, ty_out, W, H);   /* temp: upsampled unit v_mix */
        if (edge_boost > 0.001f) {
            upsample_half_1ch(mg_t, Wt, Ht, tmp, W, H);
            float eb135 = edge_boost * 1.35f;
            for (int i = 0; i < N; i++) {
                float mg_v = tmp[i];
                if (mg_v > 0.001f) {
                    float fine = bv_clampf(lum[i] - sm[i], -0.22f, 0.22f);
                    tone_out[i] = bv_clampf(tone_out[i] - (eb135 * mg_v) * fine, 0.0f, 1.0f);
                }
            }
        }
        int i = 0;
#ifdef __wasm_simd128__
        v128_t v_zero = wasm_f32x4_splat(0.0f);
        v128_t v_one = wasm_f32x4_splat(1.0f);
        v128_t v_neg1 = wasm_f32x4_splat(-1.0f);
        v128_t v_half = wasm_f32x4_splat(0.5f);
        v128_t v_eps = wasm_f32x4_splat(1e-7f);
        v128_t v_cb = wasm_f32x4_splat(c_base);
        v128_t v_sb = wasm_f32x4_splat(s_base);
        for (; i + 4 <= N; i += 4) {
            v128_t vc = wasm_v128_load(coh_out + i);
            wasm_v128_store(coh_out + i, wasm_f32x4_pmin(v_one, wasm_f32x4_pmax(v_zero, vc)));
            v128_t vu = wasm_v128_load(tx_out + i);
            v128_t vv = wasm_v128_load(ty_out + i);
            v128_t mlen = wasm_f32x4_sqrt(wasm_f32x4_add(wasm_f32x4_mul(vu, vu), wasm_f32x4_mul(vv, vv)));
            v128_t ok = wasm_f32x4_gt(mlen, v_eps);
            v128_t un = wasm_f32x4_pmin(v_one, wasm_f32x4_pmax(v_neg1, wasm_f32x4_div(vu, wasm_v128_bitselect(mlen, v_one, ok))));
            v128_t tx = wasm_f32x4_sqrt(wasm_f32x4_pmin(v_one, wasm_f32x4_pmax(v_zero, wasm_f32x4_mul(v_half, wasm_f32x4_add(v_one, un)))));
            v128_t ty = wasm_f32x4_sqrt(wasm_f32x4_pmin(v_one, wasm_f32x4_pmax(v_zero, wasm_f32x4_mul(v_half, wasm_f32x4_sub(v_one, un)))));
            ty = wasm_v128_bitselect(wasm_f32x4_neg(ty), ty, wasm_f32x4_lt(vv, v_zero));
            wasm_v128_store(tx_out + i, wasm_v128_bitselect(tx, v_cb, ok));
            wasm_v128_store(ty_out + i, wasm_v128_bitselect(ty, v_sb, ok));
        }
#endif
        for (; i < N; i++) {
            coh_out[i] = bv_clampf(coh_out[i], 0.0f, 1.0f);
            double_angle_to_tangent(tx_out[i], ty_out[i], c_base, s_base, &tx_out[i], &ty_out[i]);
        }
    } else {
        float eb135 = edge_boost * 1.35f;
        for (int i = 0; i < N; i++) {
            coh_out[i] = coh_t[i];
            if (edge_boost > 0.001f && mg_t[i] > 0.001f) {
                float fine = bv_clampf(lum[i] - sm[i], -0.22f, 0.22f);
                tone_out[i] = bv_clampf(tone_out[i] - (eb135 * mg_t[i]) * fine, 0.0f, 1.0f);
            }
            double_angle_to_tangent(jxx[i], jyy[i], c_base, s_base, &tx_out[i], &ty_out[i]);
        }
    }

    free(jxx); free(jxy); free(jyy); free(u_f); free(v_f); free(coh_t); free(smc_t); free(mg_t);
    free(lum); free(sm); free(tmp); free(acc_row);
}

/* Apply user-drawn directional flow-guide segments in double-angle space. */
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
        if (max_x + rad < 0.0f || min_x - rad > (float)(W - 1) || max_y + rad < 0.0f || min_y - rad > (float)(H - 1)) continue;

        float dx = bx - ax, dy = by - ay;
        if (!bv_isfinitef(dx) || !bv_isfinitef(dy)) continue;
        float abs_dx = fabsf(dx), abs_dy = fabsf(dy);
        float m_d = abs_dx > abs_dy ? abs_dx : abs_dy;
        if (m_d < 1e-2f) continue;
        float sdx = dx / m_d, sdy = dy / m_d;
        float slen2 = sdx * sdx + sdy * sdy;
        float slen = sqrtf(slen2);
        float gx = sdx / slen, gy = sdy / slen;
        float ug = gx * gx - gy * gy, vg = 2.0f * gx * gy;

        int x0 = (int)bv_clampf(floorf(min_x - rad) - 1.0f, 0.0f, (float)(W - 1));
        int x1 = (int)bv_clampf(floorf(max_x + rad) + 1.0f, 0.0f, (float)(W - 1));
        int y0 = (int)bv_clampf(floorf(min_y - rad) - 1.0f, 0.0f, (float)(H - 1));
        int y1 = (int)bv_clampf(floorf(max_y + rad) + 1.0f, 0.0f, (float)(H - 1));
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
        float ug = gu[i] / g_len, vg = gv[i] / g_len;

        float tx0 = tx_io[i], ty0 = ty_io[i];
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

/* Compute adaptive micro-detail saliency map in [0, 1] using half-res Shi-Tomasi minor eigenvalue + full-res brushes. */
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
        int use_half = (W >= 64 && H >= 64);
        int Wt = use_half ? ((W + 1) >> 1) : W;
        int Ht = use_half ? ((H + 1) >> 1) : H;
        int Nt = Wt * Ht;
        float *lum = (float *)malloc((size_t)Nt * sizeof(float));
        float *sm = (float *)malloc((size_t)Nt * sizeof(float));
        float *tmp = (float *)malloc((size_t)Nt * sizeof(float));
        float *jxx = (float *)malloc((size_t)Nt * sizeof(float));
        float *jxy = (float *)malloc((size_t)Nt * sizeof(float));
        float *jyy = (float *)malloc((size_t)Nt * sizeof(float));
        double *acc = (double *)malloc((size_t)Wt * sizeof(double));
        if (lum && sm && tmp && jxx && jxy && jyy && acc) {
            if (use_half) {
                const float inv1020 = 1.0f / 1020.0f;
                for (int y2 = 0; y2 < Ht; y2++) {
                    int y0 = y2 * 2, y1 = y0 + 1 < H ? y0 + 1 : H - 1;
                    const uint8_t *r0 = gray + (size_t)y0 * W, *r1 = gray + (size_t)y1 * W;
                    float *dst = lum + (size_t)y2 * Wt;
                    for (int x2 = 0; x2 < Wt; x2++) {
                        int x0 = x2 * 2, x1 = x0 + 1 < W ? x0 + 1 : W - 1;
                        dst[x2] = (float)((int)r0[x0] + (int)r0[x1] + (int)r1[x0] + (int)r1[x1]) * inv1020;
                    }
                }
            } else {
                const float inv255 = 1.0f / 255.0f;
                for (int i = 0; i < Nt; i++) lum[i] = (float)gray[i] * inv255;
            }
            gaussian_blur_f32(lum, sm, tmp, acc, Wt, Ht, use_half ? 0.5f : 1.0f);
            float g_scale = use_half ? (1.0f / 64.0f) : (1.0f / 32.0f);
            for (int y = 0; y < Ht; y++) {
                int ym = y > 0 ? y - 1 : 0, yp = y < Ht - 1 ? y + 1 : Ht - 1;
                const float *rm = sm + (size_t)ym * Wt, *r0 = sm + (size_t)y * Wt, *rp = sm + (size_t)yp * Wt;
                int row = y * Wt;
                for (int x = 0; x < Wt; x++) {
                    int xm = x > 0 ? x - 1 : 0, xp = x < Wt - 1 ? x + 1 : Wt - 1;
                    float gx = (3.0f * (rm[xp] - rm[xm]) + 10.0f * (r0[xp] - r0[xm]) + 3.0f * (rp[xp] - rp[xm])) * g_scale;
                    float gy = (3.0f * (rp[xm] - rm[xm]) + 10.0f * (rp[x] - rm[x]) + 3.0f * (rp[xp] - rm[xp])) * g_scale;
                    jxx[row + x] = gx * gx; jxy[row + x] = gx * gy; jyy[row + x] = gy * gy;
                }
            }
            float b1 = use_half ? 1.2f : 2.4f;
            gaussian_blur_f32(jxx, lum, tmp, acc, Wt, Ht, b1); memcpy(jxx, lum, (size_t)Nt * sizeof(float));
            gaussian_blur_f32(jxy, lum, tmp, acc, Wt, Ht, b1); memcpy(jxy, lum, (size_t)Nt * sizeof(float));
            gaussian_blur_f32(jyy, lum, tmp, acc, Wt, Ht, b1); memcpy(jyy, lum, (size_t)Nt * sizeof(float));
            for (int i = 0; i < Nt; i++) {
                float a = jxx[i] > 0.0f ? jxx[i] : 0.0f, b = jxy[i], c = jyy[i] > 0.0f ? jyy[i] : 0.0f;
                float diff = a - c, disc = sqrtf(diff * diff + 4.0f * b * b);
                float lam2 = 0.5f * ((a + c) - disc);
                lum[i] = lam2 > 0.0f ? sqrtf(lam2) : 0.0f;
            }
            gaussian_blur_f32(lum, sm, tmp, acc, Wt, Ht, use_half ? 2.25f : 4.5f);
            float scale_a = auto_strength * 0.62f;
            for (int i = 0; i < Nt; i++) {
                float t = bv_clampf((sm[i] - 0.0085f) / 0.0235f, 0.0f, 1.0f);
                lum[i] = t * t * (3.0f - 2.0f * t) * scale_a;
            }
            if (use_half) {
                upsample_half_1ch(lum, Wt, Ht, detail_out, W, H);
            } else {
                memcpy(detail_out, lum, (size_t)N * sizeof(float));
            }
        }
        free(lum); free(sm); free(tmp); free(jxx); free(jxy); free(jyy); free(acc);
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
            if (max_x + rad < 0.0f || min_x - rad > (float)(W - 1) || max_y + rad < 0.0f || min_y - rad > (float)(H - 1)) continue;

            float dx = bx - ax, dy = by - ay;
            if (!bv_isfinitef(dx) || !bv_isfinitef(dy)) continue;
            float abs_dx = fabsf(dx), abs_dy = fabsf(dy);
            float m_d = abs_dx > abs_dy ? abs_dx : abs_dy;
            float sdx = m_d > 1e-3f ? (dx / m_d) : 0.0f;
            float sdy = m_d > 1e-3f ? (dy / m_d) : 0.0f;
            float slen2 = sdx * sdx + sdy * sdy;
            float inv_m_slen2 = m_d > 1e-3f ? (1.0f / (m_d * slen2)) : 0.0f;

            int x0 = (int)bv_clampf(floorf(min_x - rad) - 1.0f, 0.0f, (float)(W - 1));
            int x1 = (int)bv_clampf(floorf(max_x + rad) + 1.0f, 0.0f, (float)(W - 1));
            int y0 = (int)bv_clampf(floorf(min_y - rad) - 1.0f, 0.0f, (float)(H - 1));
            int y1 = (int)bv_clampf(floorf(max_y + rad) + 1.0f, 0.0f, (float)(H - 1));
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

/* Fast interior bilinear sample of headless tangent field rotated by (cos_off, sin_off) aligned to (rx, ry). */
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
    int is_rot,
    float *dx_out,
    float *dy_out
) {
    int ix, iy, ix1, iy1;
    float fx, fy;
    if (x >= 0.0f && y >= 0.0f && x < (float)(W - 1) && y < (float)(H - 1)) {
        ix = (int)x;
        iy = (int)y;
        ix1 = ix + 1;
        iy1 = iy + 1;
        fx = x - (float)ix;
        fy = y - (float)iy;
    } else {
        float max_x = W > 1 ? ((float)(W - 1) - 1e-3f) : 0.0f;
        float max_y = H > 1 ? ((float)(H - 1) - 1e-3f) : 0.0f;
        float cx = bv_clampf(x, 0.0f, max_x);
        float cy = bv_clampf(y, 0.0f, max_y);
        ix = (int)cx;
        iy = (int)cy;
        ix1 = ix + 1 < W ? ix + 1 : W - 1;
        iy1 = iy + 1 < H ? iy + 1 : H - 1;
        fx = cx - (float)ix;
        fy = cy - (float)iy;
    }
    int r0 = iy * W, r1 = iy1 * W;
    int i00 = r0 + ix, i10 = r0 + ix1, i01 = r1 + ix, i11 = r1 + ix1;
    float mfx = 1.0f - fx, mfy = 1.0f - fy;
    float w0 = mfx * mfy, w1 = fx * mfy, w2 = mfx * fy, w3 = fx * fy;
    float ax = 0.0f, ay = 0.0f;
    if (!is_rot) {
        float vx, vy;
        vx = tx_f[i00]; vy = ty_f[i00]; if (vx * rx + vy * ry < 0.0f) { vx = -vx; vy = -vy; } ax += w0 * vx; ay += w0 * vy;
        vx = tx_f[i10]; vy = ty_f[i10]; if (vx * rx + vy * ry < 0.0f) { vx = -vx; vy = -vy; } ax += w1 * vx; ay += w1 * vy;
        vx = tx_f[i01]; vy = ty_f[i01]; if (vx * rx + vy * ry < 0.0f) { vx = -vx; vy = -vy; } ax += w2 * vx; ay += w2 * vy;
        vx = tx_f[i11]; vy = ty_f[i11]; if (vx * rx + vy * ry < 0.0f) { vx = -vx; vy = -vy; } ax += w3 * vx; ay += w3 * vy;
    } else {
        int idxs[4] = { i00, i10, i01, i11 };
        float ws[4] = { w0, w1, w2, w3 };
        for (int k = 0; k < 4; k++) {
            float vx0 = tx_f[idxs[k]], vy0 = ty_f[idxs[k]];
            float vx = vx0 * cos_off - vy0 * sin_off;
            float vy = vx0 * sin_off + vy0 * cos_off;
            if (vx * rx + vy * ry < 0.0f) { vx = -vx; vy = -vy; }
            ax += ws[k] * vx; ay += ws[k] * vy;
        }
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
    if (x >= 0.0f && y >= 0.0f && x < (float)(W - 1) && y < (float)(H - 1)) {
        int ix = (int)x;
        int iy = (int)y;
        float fx = x - (float)ix;
        float fy = y - (float)iy;
        int idx = iy * W + ix;
        float top = arr[idx] + fx * (arr[idx + 1] - arr[idx]);
        float bot = arr[idx + W] + fx * (arr[idx + W + 1] - arr[idx + W]);
        return top + fy * (bot - top);
    }
    int ix = (int)bv_clampf(floorf(x + 0.5f), 0.0f, (float)(W - 1));
    int iy = (int)bv_clampf(floorf(y + 0.5f), 0.0f, (float)(H - 1));
    return arr[iy * W + ix];
}

/* Compact spatial grid node for O(1) neighbor + O(1) self-collision queries. */
typedef struct {
    float x;
    float y;
    int32_t next;
    int32_t sid;
    int32_t step_id;
} BvTraceNode;

static inline int grid_has_neighbor_o1(
    float x,
    float y,
    float min_d2,
    float inv_cell,
    int gw,
    int gh,
    const int32_t *head,
    const BvTraceNode *nodes,
    int32_t cur_sid,
    int32_t cur_step_id,
    int32_t self_ignore_steps
) {
    int gx = (int)(x * inv_cell);
    int gy = (int)(y * inv_cell);
    int y0 = gy > 0 ? gy - 1 : 0;
    int y1 = gy + 1 < gh ? gy + 1 : gh - 1;
    int x0 = gx > 0 ? gx - 1 : 0;
    int x1 = gx + 1 < gw ? gx + 1 : gw - 1;
    for (int ny = y0; ny <= y1; ny++) {
        int row = ny * gw;
        for (int nx = x0; nx <= x1; nx++) {
            int32_t idx = head[row + nx];
            while (idx >= 0) {
                const BvTraceNode *nd = &nodes[idx];
                if (nd->sid == cur_sid) {
                    int32_t ds = cur_step_id - nd->step_id;
                    if (ds < 0) ds = -ds;
                    if (ds < self_ignore_steps) {
                        idx = nd->next;
                        continue;
                    }
                }
                float ddx = nd->x - x;
                float ddy = nd->y - y;
                if (ddx * ddx + ddy * ddy < min_d2) return 1;
                idx = nd->next;
            }
        }
    }
    return 0;
}

/* Jobard-Lefer evenly-spaced RK2 streamline generator with O(1) self-collision & rollback. */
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
    int is_rot = (fabsf(angle_offset_deg) > 1e-4f);
    float inv_cell = 1.0f / d_sep;
    int gw = (int)floorf((float)W * inv_cell) + 2;
    int gh = (int)floorf((float)H * inv_cell) + 2;
    if (gw <= 0 || gh <= 0 || ((int64_t)gw * (int64_t)gh) > BV_MAX_PIXELS) return 0;
    int gN = gw * gh;

    int node_cap = max_pts + 4100;
    int32_t *head = (int32_t *)malloc((size_t)gN * sizeof(int32_t));
    BvTraceNode *nodes = (BvTraceNode *)malloc((size_t)node_cap * sizeof(BvTraceNode));
    int32_t *cand_cells = (int32_t *)malloc(4100 * sizeof(int32_t));
    float *tmp_fwd = (float *)malloc(2048 * 2 * sizeof(float));
    float *tmp_bwd = (float *)malloc(2048 * 2 * sizeof(float));
    int seed_cap = max_pts < 262144 ? max_pts : 262144;
    float *grid_xy = (float *)malloc((size_t)seed_cap * 2 * sizeof(float));
    float *side_xy = (float *)malloc((size_t)seed_cap * 2 * sizeof(float));
    if (!head || !nodes || !cand_cells || !tmp_fwd || !tmp_bwd || !grid_xy || !side_xy) {
        free(head); free(nodes); free(cand_cells); free(tmp_fwd); free(tmp_bwd); free(grid_xy); free(side_xy);
        return 0;
    }
    for (int i = 0; i < gN; i++) head[i] = -1;

    int sqh = 0, sqt = 0, sq_cnt = 0;
    int gqh = 0, gqt = 0;
    float seed_step = detail_f ? (d_sep * 0.88f) : (d_sep * 1.15f);
    int nx_s = (int)floorf((float)W / seed_step);
    int ny_s = (int)floorf((float)H / seed_step);
    if (nx_s < 1) nx_s = 1;
    if (ny_s < 1) ny_s = 1;
    if (sq_cnt < seed_cap) {
        side_xy[2 * sqt] = 0.5f * (float)W;
        side_xy[2 * sqt + 1] = 0.5f * (float)H;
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
    int n_nodes = 0;
    int n_strokes = 0;
    out_offsets[0] = 0;
    int self_ignore_steps = (int)floorf((3.2f * d_sep) / step_px) + 2;
    int max_bright_steps = (int)floorf((1.5f * d_sep) / step_px) + 2;
    int min_pts = (int)floorf(min_len_px / step_px) + 1;
    if (min_pts < 3) min_pts = 3;
    int seed_stride = (int)floorf((d_sep * 0.95f) / step_px);
    if (seed_stride < 2) seed_stride = 2;
    float bound_x = (float)(W - 1) - 0.5f;
    float bound_y = (float)(H - 1) - 0.5f;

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

        if (!(sx >= 1.0f && sy >= 1.0f && sx < (float)(W - 1) && sy < (float)(H - 1))) continue;
        float det_s = detail_f ? bv_clampf(sample_scalar_bilinear(detail_f, W, H, sx, sy), 0.0f, 1.0f) : 0.0f;
        float loc_sep_s = d_sep / (1.0f + 0.58f * det_s);
        if (dark_gate > 0.0f) {
            float eff_gate = bv_clampf(dark_gate - (det_s > 0.65f ? ((det_s - 0.65f) / 0.35f) * 0.14f : 0.0f), 0.08f, 0.96f);
            if (sample_scalar_bilinear(tone_f, W, H, sx, sy) < eff_gate) continue;
        }
        if (grid_has_neighbor_o1(sx, sy, loc_sep_s * loc_sep_s * 0.88f, inv_cell, gw, gh, head, nodes, -1, 0, self_ignore_steps)) {
            continue;
        }

        int ix0 = (int)sx;
        int iy0 = (int)sy;
        float tx0 = tx_f[iy0 * W + ix0];
        float ty0 = ty_f[iy0 * W + ix0];
        float init_dx = is_rot ? (tx0 * cos_off - ty0 * sin_off) : tx0;
        float init_dy = is_rot ? (tx0 * sin_off + ty0 * cos_off) : ty0;

        int32_t sid = n_strokes;
        int saved_nodes = n_nodes;
        int cand_cnt = 0;

        {
            int gx = (int)(sx * inv_cell);
            int gy = (int)(sy * inv_cell);
            if (gx >= 0 && gx < gw && gy >= 0 && gy < gh && n_nodes < node_cap) {
                int cell = gy * gw + gx;
                nodes[n_nodes].x = sx;
                nodes[n_nodes].y = sy;
                nodes[n_nodes].next = head[cell];
                nodes[n_nodes].sid = sid;
                nodes[n_nodes].step_id = 0;
                head[cell] = n_nodes;
                cand_cells[cand_cnt++] = cell;
                n_nodes++;
            }
        }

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
                float d1x, d1y;
                sample_aligned_dir(tx_f, ty_f, W, H, px, py, rx, ry, cos_off, sin_off, is_rot, &d1x, &d1y);
                float mx = px + 0.5f * step_px * d1x;
                float my = py + 0.5f * step_px * d1y;
                if (!(mx >= 0.5f && my >= 0.5f && mx < bound_x && my < bound_y)) break;

                float d2x, d2y;
                sample_aligned_dir(tx_f, ty_f, W, H, mx, my, d1x, d1y, cos_off, sin_off, is_rot, &d2x, &d2y);
                if (!(d2x * rx + d2y * ry >= 0.65f)) break;

                float nx = px + step_px * d2x;
                float ny = py + step_px * d2y;
                if (!(nx >= 0.5f && ny >= 0.5f && nx < bound_x && ny < bound_y)) break;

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

                int32_t step_id = (dir == 0) ? (cnt + 1) : -(cnt + 1);
                if (grid_has_neighbor_o1(nx, ny, loc_test2, inv_cell, gw, gh, head, nodes, sid, step_id, self_ignore_steps)) {
                    break;
                }

                buf[2 * cnt] = nx;
                buf[2 * cnt + 1] = ny;
                cnt++;
                int gx = (int)(nx * inv_cell);
                int gy = (int)(ny * inv_cell);
                if (gx >= 0 && gx < gw && gy >= 0 && gy < gh && n_nodes < node_cap && cand_cnt < 4100) {
                    int cell = gy * gw + gx;
                    nodes[n_nodes].x = nx;
                    nodes[n_nodes].y = ny;
                    nodes[n_nodes].next = head[cell];
                    nodes[n_nodes].sid = sid;
                    nodes[n_nodes].step_id = step_id;
                    head[cell] = n_nodes;
                    cand_cells[cand_cnt++] = cell;
                    n_nodes++;
                }
                px = nx; py = ny;
                rx = d2x; ry = d2y;
            }
            if (dir == 0) n_f = cnt;
            else n_b = cnt;
        }

        int total = n_b + 1 + n_f;
        if (total < min_pts || n_pts_used + total > max_pts) {
            for (int k = cand_cnt - 1; k >= 0; k--) {
                int idx = saved_nodes + k;
                head[cand_cells[k]] = nodes[idx].next;
            }
            n_nodes = saved_nodes;
            continue;
        }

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

        for (int idx = start_idx + seed_stride; idx + 1 < n_pts_used && sq_cnt + 2 <= seed_cap; idx += seed_stride) {
            float px = out_xy[2 * idx];
            float py = out_xy[2 * idx + 1];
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

        n_strokes++;
        out_offsets[n_strokes] = n_pts_used;
    }

    free(head); free(nodes); free(cand_cells); free(tmp_fwd); free(tmp_bwd); free(grid_xy); free(side_xy);
    return n_strokes;
}

/* Fast freestanding C99 Schneider least-squares cubic Bézier + width-profile fitter. */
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

/* Cache-contiguous stride-2 CSR spatial grid for fast Voronoi & crosshatch presence queries. */
typedef struct {
    int gw;
    int gh;
    float inv_cell;
    int32_t *off;
    float *vx;
    float *vy;
    int32_t *vsid;
} BvCsrGrid;

static int build_csr_grid(
    const float *raw_xy,
    const int32_t *raw_offsets,
    int n_raw,
    int W,
    int H,
    float cell_sz,
    BvCsrGrid *g
) {
    g->off = NULL; g->vx = NULL; g->vy = NULL; g->vsid = NULL;
    g->gw = 0; g->gh = 0; g->inv_cell = 0.0f;
    if (!raw_xy || !raw_offsets || n_raw <= 0) return 0;
    if (cell_sz < 1.5f) cell_sz = 1.5f;
    float inv_c = 1.0f / cell_sz;
    int gw = (int)floorf((float)W * inv_c) + 2;
    int gh = (int)floorf((float)H * inv_c) + 2;
    if (gw <= 0 || gh <= 0 || ((int64_t)gw * (int64_t)gh) > BV_MAX_PIXELS) return 0;
    int gN = gw * gh;

    int32_t *off = (int32_t *)calloc((size_t)(gN + 1), sizeof(int32_t));
    if (!off) return 0;
    int total_sub = 0;
    for (int li = 0; li < n_raw; li++) {
        int p0 = raw_offsets[li], p1 = raw_offsets[li + 1];
        for (int idx = p0; idx < p1; idx += 2) {
            float px = raw_xy[2 * idx], py = raw_xy[2 * idx + 1];
            if (!(px >= 0.0f && py >= 0.0f && px < (float)W && py < (float)H)) continue;
            int gx = (int)floorf(px * inv_c), gy = (int)floorf(py * inv_c);
            if (gx >= 0 && gx < gw && gy >= 0 && gy < gh) {
                off[gy * gw + gx + 1]++;
                total_sub++;
            }
        }
    }
    if (total_sub <= 0) { free(off); return 0; }
    for (int i = 0; i < gN; i++) off[i + 1] += off[i];

    float *vx = (float *)malloc((size_t)total_sub * sizeof(float));
    float *vy = (float *)malloc((size_t)total_sub * sizeof(float));
    int32_t *vsid = (int32_t *)malloc((size_t)total_sub * sizeof(int32_t));
    int32_t *cur = (int32_t *)malloc((size_t)gN * sizeof(int32_t));
    if (!vx || !vy || !vsid || !cur) {
        free(off); free(vx); free(vy); free(vsid); free(cur);
        return 0;
    }
    memcpy(cur, off, (size_t)gN * sizeof(int32_t));
    for (int li = 0; li < n_raw; li++) {
        int p0 = raw_offsets[li], p1 = raw_offsets[li + 1];
        for (int idx = p0; idx < p1; idx += 2) {
            float px = raw_xy[2 * idx], py = raw_xy[2 * idx + 1];
            if (!(px >= 0.0f && py >= 0.0f && px < (float)W && py < (float)H)) continue;
            int gx = (int)floorf(px * inv_c), gy = (int)floorf(py * inv_c);
            if (gx >= 0 && gx < gw && gy >= 0 && gy < gh) {
                int pos = cur[gy * gw + gx]++;
                vx[pos] = px; vy[pos] = py; vsid[pos] = li;
            }
        }
    }
    free(cur);
    g->gw = gw; g->gh = gh; g->inv_cell = inv_c;
    g->off = off; g->vx = vx; g->vy = vy; g->vsid = vsid;
    return 1;
}

static void free_csr_grid(BvCsrGrid *g) {
    free(g->off); free(g->vx); free(g->vy); free(g->vsid);
    g->off = NULL; g->vx = NULL; g->vy = NULL; g->vsid = NULL;
}

/* Perpendicular-cone Voronoi equilibration + crosshatch-aware widths + duty-cycle stipple + batched cubics. */
int bv_modulate_and_fit(
    const float *raw_xy,
    const int32_t *raw_offsets,
    int n_raw,
    const float *cr_xy,
    const int32_t *cr_offsets,
    int n_cr,
    float cr_pitch_px,
    const float *tone,
    const float *detail,
    int W,
    int H,
    float pitch_px,
    float primary_pitch_px,
    int layer_is_cross,
    int cross_enabled,
    float cross_thresh,
    float cross_strength,
    float gamma,
    float stipple_strength,
    float highlight_toe,
    float min_r_cut,
    float min_len_px,
    float curve_tol,
    float width_tol,
    int max_out_pts,
    int max_out_cubics,
    int max_out_strokes,
    float *out_pts_xy,
    float *out_rads,
    int32_t *out_pt_off,
    float *out_cubics,
    int32_t *out_cub_off
) {
    if (!raw_xy || !raw_offsets || n_raw <= 0 || n_raw > 4194304 || !tone || !bv_dims_valid(W, H)) return 0;
    if (!out_pts_xy || !out_rads || !out_pt_off || !out_cubics || !out_cub_off) return 0;
    if (max_out_pts < 16 || max_out_pts > 16777216 || max_out_cubics < 8 || max_out_cubics > 4194304 || max_out_strokes < 1 || max_out_strokes > 4194304) return 0;

    pitch_px = bv_cleanf(pitch_px, 6.0f, 1.5f, 128.0f);
    primary_pitch_px = bv_cleanf(primary_pitch_px, 6.0f, 1.5f, 128.0f);
    cr_pitch_px = bv_cleanf(cr_pitch_px, pitch_px * 1.22f, 1.5f, 128.0f);
    cross_thresh = bv_cleanf(cross_thresh, 0.50f, 0.05f, 0.98f);
    cross_strength = bv_cleanf(cross_strength, 0.72f, 0.0f, 1.0f);
    gamma = bv_cleanf(gamma, 1.0f, 0.2f, 4.0f);
    stipple_strength = bv_cleanf(stipple_strength, 0.0f, 0.0f, 1.0f);
    highlight_toe = bv_cleanf(highlight_toe, 0.025f, 0.0f, 0.5f);
    min_r_cut = bv_cleanf(min_r_cut, 0.10f, 0.01f, 32.0f);
    min_len_px = bv_cleanf(min_len_px, 4.0f, 0.5f, 4096.0f);
    curve_tol = bv_cleanf(curve_tol, 0.65f, 1e-4f, 100.0f);
    width_tol = bv_cleanf(width_tol, 0.20f, 1e-4f, 100.0f);

    if (raw_offsets[0] < 0) return 0;
    int total_raw_pts = raw_offsets[n_raw];
    if (total_raw_pts < 3 || total_raw_pts > 16777216) return 0;

    int max_line_m = 0;
    for (int li = 0; li < n_raw; li++) {
        int p0 = raw_offsets[li], p1 = raw_offsets[li + 1];
        if (p0 < 0 || p1 < p0 || p1 > total_raw_pts) return 0;
        int m = p1 - p0;
        if (m > max_line_m) max_line_m = m;
    }
    if (max_line_m < 3) return 0;

    BvCsrGrid self_g;
    if (!build_csr_grid(raw_xy, raw_offsets, n_raw, W, H, pitch_px * 1.45f, &self_g)) return 0;

    BvCsrGrid cr_g;
    int has_cr_grid = 0;
    if (!layer_is_cross && cross_enabled && cr_xy && cr_offsets && n_cr > 0 && n_cr <= 4194304) {
        if (cr_offsets[0] >= 0 && cr_offsets[n_cr] <= 16777216) {
            int cr_ok = 1;
            int tot_cr = cr_offsets[n_cr];
            for (int ci = 0; ci < n_cr; ci++) {
                if (cr_offsets[ci] < 0 || cr_offsets[ci + 1] < cr_offsets[ci] || cr_offsets[ci + 1] > tot_cr) { cr_ok = 0; break; }
            }
            if (cr_ok) has_cr_grid = build_csr_grid(cr_xy, cr_offsets, n_cr, W, H, cr_pitch_px * 1.45f, &cr_g);
        }
    }

    float *sp = (float *)malloc((size_t)max_line_m * sizeof(float));
    float *cr_pres = (float *)malloc((size_t)max_line_m * sizeof(float));
    float *radii = (float *)malloc((size_t)max_line_m * sizeof(float));
    float *sm_buf = (float *)malloc((size_t)max_line_m * sizeof(float));
    float *d_raw_arr = (float *)malloc((size_t)max_line_m * sizeof(float));
    float *d_arr = (float *)malloc((size_t)max_line_m * sizeof(float));
    float *det_arr = (float *)malloc((size_t)max_line_m * sizeof(float));
    float *max_r_arr = (float *)malloc((size_t)max_line_m * sizeof(float));
    float *t_buf = (float *)malloc((size_t)max_line_m * sizeof(float));
    if (!sp || !cr_pres || !radii || !sm_buf || !d_raw_arr || !d_arr || !det_arr || !max_r_arr || !t_buf) {
        free_csr_grid(&self_g);
        if (has_cr_grid) free_csr_grid(&cr_g);
        free(sp); free(cr_pres); free(radii); free(sm_buf); free(d_raw_arr); free(d_arr); free(det_arr); free(max_r_arr); free(t_buf);
        return 0;
    }

    float max_r_ratio = layer_is_cross ? 0.47f : 0.55f;
    float hard_cap_r = 0.575f * primary_pitch_px;
    float toe_lo = highlight_toe;
    float toe_hi = highlight_toe + 0.045f;
    float inv_toe = 1.0f / (toe_hi - toe_lo > 1e-4f ? (toe_hi - toe_lo) : 1e-4f);
    float stip_period = pitch_px * 1.85f;
    if (stip_period < 5.2f) stip_period = 5.2f;
    float two_pi = 2.0f * BV_PI;
    float inv_stip_omega = two_pi / stip_period;
    float max_x = W > 1 ? ((float)(W - 1) - 1e-3f) : 0.0f;
    float max_y = H > 1 ? ((float)(H - 1) - 1e-3f) : 0.0f;
    float cr_chk_r = cr_pitch_px * 0.92f;
    float cr_chk_r2 = cr_chk_r * cr_chk_r;
    float cr_gate_lo = cross_thresh - 0.16f;
    if (cr_gate_lo < 0.04f) cr_gate_lo = 0.04f;

    int out_strokes = 0;
    int out_pts = 0;
    int out_cubs = 0;
    out_pt_off[0] = 0;
    out_cub_off[0] = 0;

    for (int li = 0; li < n_raw; li++) {
        int p_start = raw_offsets[li], p_end = raw_offsets[li + 1];
        int m = p_end - p_start;
        if (m < 3) continue;
        const float *pts = raw_xy + (size_t)p_start * 2;

        for (int i = 0; i < m; i++) {
            float px = bv_clampf(pts[2 * i], 0.0f, max_x);
            float py = bv_clampf(pts[2 * i + 1], 0.0f, max_y);
            d_raw_arr[i] = bv_clampf(sample_scalar_bilinear(tone, W, H, px, py), 0.0f, 1.0f);
            det_arr[i] = detail ? bv_clampf(sample_scalar_bilinear(detail, W, H, px, py), 0.0f, 1.0f) : 0.0f;
        }

        /* Perpendicular-cone Voronoi lane width at even vertices + linear odd interpolation */
        for (int i = 0; i < m; i += 2) {
            float px = bv_clampf(pts[2 * i], 0.0f, max_x);
            float py = bv_clampf(pts[2 * i + 1], 0.0f, max_y);
            float lp = pitch_px / (1.0f + 0.58f * det_arr[i]);
            int i0 = i > 0 ? i - 1 : 0;
            int i1 = i + 1 < m ? i + 1 : m - 1;
            float ttx = pts[2 * i1] - pts[2 * i0];
            float tty = pts[2 * i1 + 1] - pts[2 * i0 + 1];
            float ln = sqrtf(ttx * ttx + tty * tty);
            float tx = (!bv_isfinitef(ln) || ln < 1e-6f) ? 1.0f : (ttx / ln);
            float ty = (!bv_isfinitef(ln) || ln < 1e-6f) ? 0.0f : (tty / ln);
            float nx = -ty, ny = tx;

            int gx = (int)(px * self_g.inv_cell);
            int gy = (int)(py * self_g.inv_cell);
            if (gx < 0) gx = 0; else if (gx >= self_g.gw) gx = self_g.gw - 1;
            if (gy < 0) gy = 0; else if (gy >= self_g.gh) gy = self_g.gh - 1;
            int y0 = gy > 0 ? gy - 1 : 0, y1 = gy + 1 < self_g.gh ? gy + 1 : self_g.gh - 1;
            int x0 = gx > 0 ? gx - 1 : 0, x1 = gx + 1 < self_g.gw ? gx + 1 : self_g.gw - 1;

            float max_d = lp * 1.65f;
            float max_d2 = max_d * max_d;
            float bl = max_d, br = max_d;
            for (int ny_c = y0; ny_c <= y1; ny_c++) {
                int row = ny_c * self_g.gw;
                int s_start = self_g.off[row + x0];
                int s_end = self_g.off[row + x1 + 1];
                for (int j = s_start; j < s_end; j++) {
                    if (self_g.vsid[j] == li) continue;
                    float vx = self_g.vx[j] - px;
                    float vy = self_g.vy[j] - py;
                    float d2 = vx * vx + vy * vy;
                    if (d2 >= max_d2) continue;
                    float dn = vx * nx + vy * ny;
                    float adn = dn < 0.0f ? -dn : dn;
                    float dt = vx * tx + vy * ty;
                    if (dt < 0.0f) dt = -dt;
                    if (dt > adn * 1.15f) continue;
                    if (dn >= 0.0f) {
                        if (adn < bl) bl = adn;
                    } else {
                        if (adn < br) br = adn;
                    }
                }
            }
            float w_loc = 0.5f * ((bl < max_d ? bl : lp) + (br < max_d ? br : lp));
            sp[i] = bv_clampf(w_loc, 0.48f * lp, 1.55f * lp);
        }
        for (int i = 1; i < m; i += 2) {
            sp[i] = (i + 1 < m) ? (0.5f * (sp[i - 1] + sp[i + 1])) : sp[i - 1];
        }
        if (m >= 5) {
            sm_buf[0] = sp[0]; sm_buf[1] = sp[1];
            sm_buf[m - 2] = sp[m - 2]; sm_buf[m - 1] = sp[m - 1];
            for (int i = 2; i < m - 2; i++) {
                sm_buf[i] = 0.10f * sp[i - 2] + 0.20f * sp[i - 1] + 0.40f * sp[i] + 0.20f * sp[i + 1] + 0.10f * sp[i + 2];
            }
            memcpy(sp, sm_buf, (size_t)m * sizeof(float));
        }

        /* Crosshatch local presence factor for primary layer (widens primary cleanly in narrow dark pockets) */
        if (!layer_is_cross && cross_enabled) {
            if (has_cr_grid) {
                for (int i = 0; i < m; i += 2) {
                    if (d_raw_arr[i] <= cr_gate_lo) {
                        cr_pres[i] = 0.0f;
                        continue;
                    }
                    float px = bv_clampf(pts[2 * i], 0.0f, max_x);
                    float py = bv_clampf(pts[2 * i + 1], 0.0f, max_y);
                    int gx = (int)(px * cr_g.inv_cell), gy = (int)(py * cr_g.inv_cell);
                    if (gx < 0) gx = 0; else if (gx >= cr_g.gw) gx = cr_g.gw - 1;
                    if (gy < 0) gy = 0; else if (gy >= cr_g.gh) gy = cr_g.gh - 1;
                    int y0 = gy > 0 ? gy - 1 : 0, y1 = gy + 1 < cr_g.gh ? gy + 1 : cr_g.gh - 1;
                    int x0 = gx > 0 ? gx - 1 : 0, x1 = gx + 1 < cr_g.gw ? gx + 1 : cr_g.gw - 1;
                    int found = 0;
                    for (int ny_c = y0; ny_c <= y1 && !found; ny_c++) {
                        int row = ny_c * cr_g.gw;
                        int s_start = cr_g.off[row + x0];
                        int s_end = cr_g.off[row + x1 + 1];
                        for (int j = s_start; j < s_end; j++) {
                            float vx = cr_g.vx[j] - px;
                            float vy = cr_g.vy[j] - py;
                            if (vx * vx + vy * vy < cr_chk_r2) { found = 1; break; }
                        }
                    }
                    cr_pres[i] = found ? 1.0f : 0.0f;
                }
                for (int i = 1; i < m; i += 2) {
                    cr_pres[i] = (i + 1 < m) ? (0.5f * (cr_pres[i - 1] + cr_pres[i + 1])) : cr_pres[i - 1];
                }
                if (m >= 5) {
                    sm_buf[0] = cr_pres[0]; sm_buf[1] = cr_pres[1];
                    sm_buf[m - 2] = cr_pres[m - 2]; sm_buf[m - 1] = cr_pres[m - 1];
                    for (int i = 2; i < m - 2; i++) {
                        sm_buf[i] = 0.10f * cr_pres[i - 2] + 0.20f * cr_pres[i - 1] + 0.40f * cr_pres[i] + 0.20f * cr_pres[i + 1] + 0.10f * cr_pres[i + 2];
                    }
                    memcpy(cr_pres, sm_buf, (size_t)m * sizeof(float));
                }
            } else {
                for (int i = 0; i < m; i++) cr_pres[i] = 0.0f;
            }
        }

        /* Exact area-preserving photometric burin width modulation */
        for (int i = 0; i < m; i++) {
            float dr = d_raw_arr[i];
            float dv = det_arr[i];
            float d_clean = dr;
            if (toe_lo > 0.0f) {
                if (dr <= toe_lo) {
                    d_clean = 0.0f;
                } else {
                    float t_toe = bv_clampf((dr - toe_lo) * inv_toe, 0.0f, 1.0f);
                    d_clean = dr * (t_toe * t_toe * (3.0f - 2.0f * t_toe));
                }
            }
            float d = (gamma != 1.0f) ? bv_powf(d_clean, gamma) : d_clean;
            d_arr[i] = d;
            float d_eff = bv_clampf(d + bv_clampf((d - 0.78f) / 0.22f, 0.0f, 1.0f) * 0.04f, 0.0f, 1.05f);

            float f;
            if (cross_enabled) {
                float eff_ct = bv_clampf(cross_thresh - (dv > 0.65f ? ((dv - 0.65f) / 0.35f) * 0.14f : 0.0f), 0.08f, 0.96f);
                float den_ct = 1.0f - eff_ct;
                if (den_ct < 1e-4f) den_ct = 1e-4f;
                float u = bv_clampf((d - eff_ct) / den_ct, 0.0f, 1.0f);
                float u125 = u * sqrtf(sqrtf(u));
                float f2 = bv_clampf(cross_strength * u125 * d, 0.0f, 0.85f);
                if (layer_is_cross) {
                    f = f2;
                } else {
                    float f2_eff = f2 * cr_pres[i];
                    float den_f = 1.0f - f2_eff;
                    if (den_f < 0.15f) den_f = 0.15f;
                    f = bv_clampf((d_eff - f2_eff) / den_f, 0.0f, 1.08f);
                }
            } else {
                f = bv_clampf(d_eff, 0.0f, 1.08f);
            }

            float max_r = max_r_ratio * sp[i];
            if (max_r > hard_cap_r) max_r = hard_cap_r;
            max_r_arr[i] = max_r;
            radii[i] = bv_clampf(0.5f * sp[i] * 1.08f * f, 0.0f, max_r);
        }

        /* 5-tap Gaussian width smoothing */
        if (m >= 5) {
            sm_buf[0] = radii[0];
            sm_buf[1] = 0.25f * radii[0] + 0.50f * radii[1] + 0.25f * radii[2];
            sm_buf[m - 2] = 0.25f * radii[m - 3] + 0.50f * radii[m - 2] + 0.25f * radii[m - 1];
            sm_buf[m - 1] = radii[m - 1];
            for (int i = 2; i < m - 2; i++) {
                sm_buf[i] = 0.06f * radii[i - 2] + 0.24f * radii[i - 1] + 0.40f * radii[i] + 0.24f * radii[i + 1] + 0.06f * radii[i + 2];
            }
            memcpy(radii, sm_buf, (size_t)m * sizeof(float));
        }

        /* Duty-cycle-compensated Treasury broken-dash stipple in light midtones */
        if (!layer_is_cross && stipple_strength > 0.02f) {
            float s_arc = 0.0f;
            uint32_t h_phi = ((uint32_t)li * 2654435761u) & 0xFFFFu;
            float phi = ((float)h_phi / 65536.0f) * two_pi;
            for (int i = 0; i < m; i++) {
                if (i > 0) {
                    float dx = pts[2 * i] - pts[2 * (i - 1)];
                    float dy = pts[2 * i + 1] - pts[2 * (i - 1) + 1];
                    s_arc += sqrtf(dx * dx + dy * dy);
                }
                float u_st = bv_clampf((0.25f - d_arr[i]) / 0.20f, 0.0f, 1.0f) * stipple_strength * bv_clampf(1.0f - det_arr[i] * 0.9f, 0.0f, 1.0f);
                if (u_st > 0.03f && radii[i] >= min_r_cut) {
                    float s_w, c_w;
                    bv_sincosf(inv_stip_omega * s_arc + phi, &s_w, &c_w);
                    (void)s_w;
                    float wave = 0.5f + 0.5f * c_w;
                    float tau = u_st * 0.65f;
                    if (wave < tau) {
                        radii[i] = 0.0f;
                    } else {
                        float duty = bv_acos_over_pi(bv_clampf(2.0f * tau - 1.0f, -0.98f, 1.0f));
                        if (duty < 0.35f) duty = 0.35f;
                        float comp = 1.0f / duty;
                        if (comp > 1.85f) comp = 1.85f;
                        float r_new = radii[i] * comp;
                        radii[i] = r_new < max_r_arr[i] ? r_new : max_r_arr[i];
                    }
                }
            }
        }

        /* Split across highlights/stipple lifts and fit Schneider cubics directly into flat outputs */
        int i = 0;
        while (i < m && out_strokes < max_out_strokes) {
            if (!(radii[i] >= min_r_cut)) { i++; continue; }
            int j = i;
            while (j < m && radii[j] >= min_r_cut) j++;
            int a = i > 0 ? i - 1 : 0;
            int b = j + 1 < m ? j + 1 : m;
            int sub_m = b - a;
            if (sub_m >= 3 && out_pts + sub_m <= max_out_pts && out_cubs + 2 <= max_out_cubics) {
                float slen = 0.0f;
                for (int k = 1; k < sub_m; k++) {
                    float dx = pts[2 * (a + k)] - pts[2 * (a + k - 1)];
                    float dy = pts[2 * (a + k) + 1] - pts[2 * (a + k - 1) + 1];
                    slen += sqrtf(dx * dx + dy * dy);
                }
                if (bv_isfinitef(slen) && slen >= min_len_px) {
                    float *dst_p = out_pts_xy + (size_t)out_pts * 2;
                    float *dst_r = out_rads + (size_t)out_pts;
                    for (int k = 0; k < sub_m; k++) {
                        dst_p[2 * k] = pts[2 * (a + k)];
                        dst_p[2 * k + 1] = pts[2 * (a + k) + 1];
                        dst_r[k] = radii[a + k];
                    }
                    dst_r[0] = i > 0 ? 0.08f : dst_r[0] * 0.90f;
                    dst_r[sub_m - 1] = j < m ? 0.08f : dst_r[sub_m - 1] * 0.90f;

                    int max_c_left = max_out_cubics - out_cubs;
                    int n_c = 0;
                    fit_cubic_rec(dst_p, dst_r, 0, sub_m - 1, curve_tol, width_tol, 0, out_cubics + (size_t)out_cubs * 10, &n_c, max_c_left, t_buf);
                    if (n_c > 0) {
                        out_pts += sub_m;
                        out_cubs += n_c;
                        out_strokes++;
                        out_pt_off[out_strokes] = out_pts;
                        out_cub_off[out_strokes] = out_cubs;
                    }
                }
            }
            i = j;
        }
    }

    free_csr_grid(&self_g);
    if (has_cr_grid) free_csr_grid(&cr_g);
    free(sp); free(cr_pres); free(radii); free(sm_buf); free(d_raw_arr); free(d_arr); free(det_arr); free(max_r_arr); free(t_buf);
    return out_strokes;
}

/* Cache-contiguous greedy nearest-neighbor + reversal TSP stroke ordering (0-ULP mirrored in TS). */
void bv_sort_strokes_tsp(
    const float *start_xy,
    const float *end_xy,
    int n,
    int32_t *out_order,
    uint8_t *out_rev
) {
    if (!start_xy || !end_xy || !out_order || !out_rev || n <= 0 || n > 4194304) return;
    if (n <= 2) {
        for (int i = 0; i < n; i++) { out_order[i] = i; out_rev[i] = 0; }
        return;
    }
    int32_t *rem = (int32_t *)malloc((size_t)n * sizeof(int32_t));
    float *rsx = (float *)malloc((size_t)n * sizeof(float));
    float *rsy = (float *)malloc((size_t)n * sizeof(float));
    float *rex = (float *)malloc((size_t)n * sizeof(float));
    float *rey = (float *)malloc((size_t)n * sizeof(float));
    if (!rem || !rsx || !rsy || !rex || !rey) {
        free(rem); free(rsx); free(rsy); free(rex); free(rey);
        for (int i = 0; i < n; i++) { out_order[i] = i; out_rev[i] = 0; }
        return;
    }

    int cur = 0;
    float best_d = 1e38f;
    for (int i = 0; i < n; i++) {
        float sx = start_xy[2 * i], sy = start_xy[2 * i + 1];
        float d = sx * sx + sy * sy;
        if (d < best_d) { best_d = d; cur = i; }
    }
    out_order[0] = cur;
    out_rev[0] = 0;
    float cx = end_xy[2 * cur], cy = end_xy[2 * cur + 1];

    int rem_len = 0;
    for (int i = 0; i < n; i++) {
        if (i != cur) {
            rem[rem_len] = i;
            rsx[rem_len] = start_xy[2 * i];
            rsy[rem_len] = start_xy[2 * i + 1];
            rex[rem_len] = end_xy[2 * i];
            rey[rem_len] = end_xy[2 * i + 1];
            rem_len++;
        }
    }

    for (int step = 1; step < n; step++) {
        int best_pos = 0;
        float best_dist = 1e38f;
        uint8_t rev = 0;
        for (int k = 0; k < rem_len; k++) {
            float dx = rsx[k] - cx, dy = rsy[k] - cy;
            float ds = dx * dx + dy * dy;
            if (ds < best_dist) { best_dist = ds; best_pos = k; rev = 0; }
            float ex = rex[k] - cx, ey = rey[k] - cy;
            float de = ex * ex + ey * ey;
            if (de < best_dist) { best_dist = de; best_pos = k; rev = 1; }
        }
        int nxt = rem[best_pos];
        float nsx = rsx[best_pos], nsy = rsy[best_pos];
        float nex = rex[best_pos], ney = rey[best_pos];
        rem_len--;
        rem[best_pos] = rem[rem_len];
        rsx[best_pos] = rsx[rem_len];
        rsy[best_pos] = rsy[rem_len];
        rex[best_pos] = rex[rem_len];
        rey[best_pos] = rey[rem_len];

        out_order[step] = nxt;
        out_rev[step] = rev;
        if (rev) { cx = nsx; cy = nsy; }
        else { cx = nex; cy = ney; }
    }
    free(rem); free(rsx); free(rsy); free(rex); free(rey);
}
