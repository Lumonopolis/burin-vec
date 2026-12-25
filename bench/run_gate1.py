"""Gate 1 benchmark harness for burin-vec:
  - Evaluates burin-vec vs 3 baselines (Horizontal, Concentric, UniformFlow) across 8 analytical
    photometric & orientation cases (including 1920x1080 stress).
  - Measures multi-scale blurred Tone RMSE & SSIM, edge-zone orientation coherence |cos(dtheta)|,
    streamline pitch CV, zero ribbon-collapse check, cubic compactness, TSP pen-up savings, and
    GRBL V-carve G-code validity.
  - Evaluates Tier-B real Public-Domain portraits/sculptures and saves visual contact sheets!
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(ROOT))

from bench.baselines import baseline_concentric, baseline_horizontal, baseline_uniform_flow
from bench.generator import EngravingCase, build_benchmark_suite
from burin_vec.core import EngravingResult, engrave_image
from burin_vec.exporters import export_vcarve_gcode


def rasterize_engraving(res: EngravingResult, supersample: int = 2) -> np.ndarray:
    """Anti-aliased supersampled rasterizer of fitted cubic variable-width burin ribbons -> float32 [0, 1] lum."""
    ss = supersample
    W, H = res.width, res.height
    im = Image.new("L", (W * ss, H * ss), 255)
    dr = ImageDraw.Draw(im)

    for st in res.strokes:
        pts_l: list[tuple[float, float]] = []
        rad_l: list[float] = []
        if st.cubics:
            for si, c in enumerate(st.cubics):
                approx = (
                    math.hypot(c.p1[0] - c.p0[0], c.p1[1] - c.p0[1])
                    + math.hypot(c.p2[0] - c.p1[0], c.p2[1] - c.p1[1])
                    + math.hypot(c.p3[0] - c.p2[0], c.p3[1] - c.p2[1])
                )
                n = max(4, int(math.ceil(approx / 2.5)))
                for k in range(0 if si == 0 else 1, n + 1):
                    t = k / n
                    mt = 1.0 - t
                    x = mt**3 * c.p0[0] + 3 * mt**2 * t * c.p1[0] + 3 * mt * t**2 * c.p2[0] + t**3 * c.p3[0]
                    y = mt**3 * c.p0[1] + 3 * mt**2 * t * c.p1[1] + 3 * mt * t**2 * c.p2[1] + t**3 * c.p3[1]
                    r = max(0.08, mt * c.r0 + t * c.r3)
                    pts_l.append((x * ss, y * ss))
                    rad_l.append(r * ss)
        if len(pts_l) < 2:
            continue
        m = len(pts_l)
        left = []
        right = []
        for i in range(m):
            a = pts_l[max(0, i - 1)]
            b = pts_l[min(m - 1, i + 1)]
            dx, dy = b[0] - a[0], b[1] - a[1]
            ln = math.hypot(dx, dy)
            nx, ny = (0.0, 1.0) if ln < 1e-6 else (-dy / ln, dx / ln)
            r = rad_l[i]
            left.append((pts_l[i][0] + nx * r, pts_l[i][1] + ny * r))
            right.append((pts_l[i][0] - nx * r, pts_l[i][1] - ny * r))
        poly = left + list(reversed(right))
        dr.polygon(poly, fill=0)

    if ss > 1:
        im = im.resize((W, H), Image.Resampling.BOX)
    return np.asarray(im, dtype=np.float32) / 255.0


def _blur_lum(lum: np.ndarray, sigma: float) -> np.ndarray:
    """Exact separable floating-point Gaussian blur (zero uint8 quantization bias, isotropic for all angles)."""
    rad = max(1, int(math.ceil(sigma * 3.0)))
    xs = np.arange(-rad, rad + 1, dtype=np.float64)
    ker = np.exp(-0.5 * (xs / max(0.1, sigma)) ** 2)
    ker /= np.sum(ker)
    arr = np.asarray(lum, dtype=np.float64)
    # Horizontal pass with edge padding
    pad_h = np.pad(arr, ((0, 0), (rad, rad)), mode="edge")
    tmp = np.zeros_like(arr)
    for k, w in enumerate(ker):
        tmp += w * pad_h[:, k:k + arr.shape[1]]
    pad_v = np.pad(tmp, ((rad, rad), (0, 0)), mode="edge")
    out = np.zeros_like(arr)
    for k, w in enumerate(ker):
        out += w * pad_v[k:k + arr.shape[0], :]
    return out


def _ssim_scalar(a: np.ndarray, b: np.ndarray) -> float:
    """Standard floating-point Wang et al. (2004) SSIM on [0, 1] luminance."""
    c1, c2 = 0.01**2, 0.03**2
    ma, mb = _blur_lum(a, 3.0), _blur_lum(b, 3.0)
    va = np.maximum(0.0, _blur_lum(a * a, 3.0) - ma * ma)
    vb = np.maximum(0.0, _blur_lum(b * b, 3.0) - mb * mb)
    cab = _blur_lum(a * b, 3.0) - ma * mb
    num = (2.0 * ma * mb + c1) * (2.0 * cab + c2)
    den = (ma * ma + mb * mb + c1) * (va + vb + c2)
    return float(np.mean(num / np.maximum(1e-12, den)))


def _eval_orientation_alignment(case: EngravingCase, res: EngravingResult) -> float:
    """Measure mean |cos(dtheta)| between primary engraving stroke tangents and analytical GT contour tangents."""
    dots: list[float] = []
    H, W = case.height, case.width
    for st in res.strokes:
        if st.layer != "primary" or len(st.points) < 3:
            continue
        pts = st.points
        diffs = pts[2:] - pts[:-2]
        lens = np.hypot(diffs[:, 0], diffs[:, 1])
        valid = lens > 1e-4
        if not np.any(valid):
            continue
        mids = pts[1:-1][valid]
        txs = diffs[valid, 0] / lens[valid]
        tys = diffs[valid, 1] / lens[valid]
        ix = np.clip(np.round(mids[:, 0]).astype(np.int32), 0, W - 1)
        iy = np.clip(np.round(mids[:, 1]).astype(np.int32), 0, H - 1)
        on_edge = case.edge_mask[iy, ix]
        if not np.any(on_edge):
            continue
        gt_x = case.gt_tx[iy[on_edge], ix[on_edge]]
        gt_y = case.gt_ty[iy[on_edge], ix[on_edge]]
        al = np.abs(txs[on_edge] * gt_x + tys[on_edge] * gt_y)
        dots.append(float(np.mean(al)))
    return float(np.mean(dots)) if dots else 0.0


def _eval_pitch_cv(res: EngravingResult) -> float:
    """Measure nearest-neighbor inter-streamline spacing CV on primary layer (lower = more uniform, zero clumping)."""
    pri = [s for s in res.strokes if s.layer == "primary" and len(s.points) >= 4]
    if len(pri) < 3:
        return 0.0
    # Subsample primary points with stroke IDs
    pts_list = []
    sid_list = []
    for sid, st in enumerate(pri):
        sub = st.points[::2]
        pts_list.append(sub)
        sid_list.append(np.full(len(sub), sid, dtype=np.int32))
    all_pts = np.vstack(pts_list)
    all_sid = np.concatenate(sid_list)
    cell = res.pitch_px * 1.5
    gx = np.floor(all_pts[:, 0] / cell).astype(np.int32)
    gy = np.floor(all_pts[:, 1] / cell).astype(np.int32)
    buckets: dict[tuple[int, int], list[int]] = {}
    for idx, (x, y) in enumerate(zip(gx.tolist(), gy.tolist())):
        buckets.setdefault((x, y), []).append(idx)

    # Probe up to 1500 uniformly distributed points
    step = max(1, len(all_pts) // 1500)
    nn_dists = []
    max_search = res.pitch_px * 2.2
    for i in range(0, len(all_pts), step):
        px, py = float(all_pts[i, 0]), float(all_pts[i, 1])
        sid = int(all_sid[i])
        cx, cy = int(gx[i]), int(gy[i])
        best_d2 = max_search * max_search
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for j in buckets.get((cx + dx, cy + dy), ()):
                    if all_sid[j] == sid:
                        continue
                    d2 = (all_pts[j, 0] - px) ** 2 + (all_pts[j, 1] - py) ** 2
                    if d2 < best_d2:
                        best_d2 = d2
        if best_d2 < max_search * max_search:
            nn_dists.append(math.sqrt(best_d2))
    if len(nn_dists) < 10:
        return 0.0
    arr = np.asarray(nn_dists, dtype=np.float64)
    return float(np.std(arr) / max(1e-6, np.mean(arr)))


def _validate_gcode(res: EngravingResult) -> tuple[bool, int]:
    """Verify GRBL V-carve G-code has zero NaN/Inf, zero out-of-bounds Z plunges, and proper retract/spindle hygiene."""
    gc = export_vcarve_gcode(res, width_mm=150.0, vbit_angle_deg=60.0, max_depth_mm=2.0, safe_z_mm=5.0)
    if "nan" in gc.lower() or "inf" in gc.lower():
        return False, 0
    lines = gc.strip().splitlines()
    if "G21" not in lines or "M3 S12000" not in lines or lines[-1] != "M2":
        return False, 0
    g1_cnt = 0
    for ln in lines:
        if ln.startswith("G1 ") and "Z" in ln:
            g1_cnt += 1
            for tok in ln.split():
                if tok.startswith("Z"):
                    z = float(tok[1:])
                    if z > 0.001 or z < -2.001:
                        return False, g1_cnt
    return True, g1_cnt


def evaluate_method(case: EngravingCase, res: EngravingResult, elapsed_ms: float) -> dict:
    gt_lum = case.gray.astype(np.float32) / 255.0
    rend = rasterize_engraving(res, supersample=2 if case.width <= 1024 else 1)

    # Multi-scale perceptual viewing-distance tone RMSE & SSIM (isotropic above diagonal pitch period)
    r1 = max(2.5, case.pitch_px * 1.15)
    r2 = max(4.5, case.pitch_px * 1.75)
    gt_b1, re_b1 = _blur_lum(gt_lum, r1), _blur_lum(rend, r1)
    gt_b2, re_b2 = _blur_lum(gt_lum, r2), _blur_lum(rend, r2)
    # Ignore 1.5*pitch outer frame margin where border streamlines terminate
    m = int(round(case.pitch_px * 1.5))
    sl = (slice(m, -m), slice(m, -m))
    rmse1 = float(np.sqrt(np.mean((gt_b1[sl] - re_b1[sl]) ** 2)))
    rmse2 = float(np.sqrt(np.mean((gt_b2[sl] - re_b2[sl]) ** 2)))
    tone_rmse = 0.5 * (rmse1 + rmse2)
    ssim = _ssim_scalar(gt_b2[sl].astype(np.float32), re_b2[sl].astype(np.float32))

    align = _eval_orientation_alignment(case, res)
    pitch_cv = _eval_pitch_cv(res)
    max_r = max((float(np.max(s.radii)) for s in res.strokes if len(s.radii)), default=0.0)
    collapse = int(max_r > 0.49 * res.pitch_px * 1.2)

    n_cubics = sum(len(s.cubics) for s in res.strokes)
    comp = float(res.raw_point_count) / max(1.0, float(n_cubics))
    tsp_save = 100.0 * (1.0 - res.sorted_travel_px / max(1e-6, res.unsorted_travel_px)) if res.unsorted_travel_px > 1.0 else 0.0
    gc_ok, gc_moves = _validate_gcode(res)

    return {
        "tone_rmse": round(tone_rmse, 4),
        "ssim": round(ssim, 4),
        "align_cos": round(align, 4),
        "pitch_cv": round(pitch_cv, 4),
        "collapse": collapse,
        "n_strokes": len(res.strokes),
        "n_cubics": n_cubics,
        "cubic_compression": round(comp, 2),
        "tsp_savings_pct": round(tsp_save, 1),
        "gcode_ok": gc_ok,
        "gcode_moves": gc_moves,
        "ms": round(elapsed_ms, 1),
    }


def save_sheet(
    out_path: Path,
    title: str,
    subtitle: str,
    gray: np.ndarray,
    r_horiz: EngravingResult,
    r_uni: EngravingResult,
    r_bv: EngravingResult,
) -> None:
    H, W = gray.shape
    tw = 420
    th = int(round(tw * H / W))
    hdr = 26
    sheet = Image.new("RGB", (tw * 4, th + hdr + 22), (20, 22, 28))
    dr = ImageDraw.Draw(sheet)
    dr.text((8, 5), f"{title}  |  {subtitle}", fill=(235, 240, 248))

    def lum_to_rgb(l: np.ndarray, paper=(251, 248, 241), ink=(17, 19, 25)) -> Image.Image:
        rgb = np.empty((*l.shape, 3), dtype=np.uint8)
        for c in range(3):
            rgb[..., c] = np.clip(np.round(ink[c] * (1.0 - l) + paper[c] * l), 0, 255).astype(np.uint8)
        return Image.fromarray(rgb, mode="RGB")

    panels = [
        ("1. Input Continuous Tone", Image.fromarray(np.stack([gray] * 3, axis=-1))),
        ("2. Horizontal Grid (PhotoVCarve)", lum_to_rgb(rasterize_engraving(r_horiz, 2))),
        ("3. Uniform Flow (DrawingBot class)", lum_to_rgb(rasterize_engraving(r_uni, 2))),
        (f"4. burin-vec Copperplate ({len(r_bv.strokes)} strokes)", lum_to_rgb(rasterize_engraving(r_bv, 2))),
    ]
    for ci, (lbl, pim) in enumerate(panels):
        thumb = pim.resize((tw, th), Image.Resampling.LANCZOS)
        sheet.paste(thumb, (ci * tw, hdr + 22))
        dr.rectangle([ci * tw, hdr, (ci + 1) * tw - 1, hdr + 21], fill=(32, 36, 46))
        dr.text((ci * tw + 6, hdr + 4), lbl, fill=(195, 215, 255))
        dr.rectangle([ci * tw, hdr + 22, (ci + 1) * tw - 1, hdr + 22 + th - 1], outline=(58, 64, 78))
    sheet.save(out_path, optimize=True)


def main() -> None:
    out_dir = ROOT / "bench" / "results"
    out_dir.mkdir(parents=True, exist_ok=True)
    cases = build_benchmark_suite()
    print("=== burin-vec GATE 1: 8-CASE PHOTOMETRIC & ORIENTATION BENCHMARK ===")

    rows = []
    agg = {k: [] for k in ("bv_rmse", "h_rmse", "c_rmse", "u_rmse", "bv_ssim", "h_ssim", "c_ssim", "u_ssim",
                           "bv_al", "h_al", "c_al", "bv_cv", "bv_comp", "bv_tsp")}

    for case in cases:
        t0 = time.perf_counter()
        r_h = baseline_horizontal(case.gray, pitch_px=case.pitch_px)
        m_h = evaluate_method(case, r_h, (time.perf_counter() - t0) * 1000)

        t0 = time.perf_counter()
        r_c = baseline_concentric(case.gray, pitch_px=case.pitch_px)
        m_c = evaluate_method(case, r_c, (time.perf_counter() - t0) * 1000)

        t0 = time.perf_counter()
        r_u = baseline_uniform_flow(case.gray, pitch_px=case.pitch_px)
        m_u = evaluate_method(case, r_u, (time.perf_counter() - t0) * 1000)

        t0 = time.perf_counter()
        r_bv = engrave_image(case.gray, pitch_px=case.pitch_px, cross_hatch=True)
        m_bv = evaluate_method(case, r_bv, (time.perf_counter() - t0) * 1000)

        agg["bv_rmse"].append(m_bv["tone_rmse"]); agg["h_rmse"].append(m_h["tone_rmse"])
        agg["c_rmse"].append(m_c["tone_rmse"]); agg["u_rmse"].append(m_u["tone_rmse"])
        agg["bv_ssim"].append(m_bv["ssim"]); agg["h_ssim"].append(m_h["ssim"])
        agg["c_ssim"].append(m_c["ssim"]); agg["u_ssim"].append(m_u["ssim"])
        agg["bv_al"].append(m_bv["align_cos"]); agg["h_al"].append(m_h["align_cos"]); agg["c_al"].append(m_c["align_cos"])
        agg["bv_cv"].append(m_bv["pitch_cv"]); agg["bv_comp"].append(m_bv["cubic_compression"]); agg["bv_tsp"].append(m_bv["tsp_savings_pct"])

        print(
            f"  {case.name:28s} | RMSE: BV={m_bv['tone_rmse']:.4f} U={m_u['tone_rmse']:.4f} H={m_h['tone_rmse']:.4f} C={m_c['tone_rmse']:.4f} "
            f"| SSIM={m_bv['ssim']:.3f} | Align={m_bv['align_cos']:.3f} (H={m_h['align_cos']:.2f}) "
            f"| CV={m_bv['pitch_cv']:.2f} | {m_bv['cubic_compression']:.1f}x | TSP-{m_bv['tsp_savings_pct']:.0f}% | {m_bv['ms']:5.1f}ms"
        )
        if case.name in ("02_lit_sphere_3d", "03_curved_drapery_waves", "04_portrait_bust_relief", "06_architectural_arches"):
            sub = f"RMSE={m_bv['tone_rmse']:.4f} SSIM={m_bv['ssim']:.3f} Align={m_bv['align_cos']:.3f} {m_bv['n_cubics']} cubics"
            save_sheet(out_dir / f"sheet_{case.name}.png", case.name, sub, case.gray, r_h, r_u, r_bv)
        rows.append({"name": case.name, "horiz": m_h, "concentric": m_c, "uniform": m_u, "bv": m_bv})

    mean = {
        "tone_rmse_bv": round(float(np.mean(agg["bv_rmse"])), 4),
        "tone_rmse_uniform": round(float(np.mean(agg["u_rmse"])), 4),
        "tone_rmse_horiz": round(float(np.mean(agg["h_rmse"])), 4),
        "tone_rmse_concentric": round(float(np.mean(agg["c_rmse"])), 4),
        "ssim_bv": round(float(np.mean(agg["bv_ssim"])), 4),
        "ssim_uniform": round(float(np.mean(agg["u_ssim"])), 4),
        "ssim_horiz": round(float(np.mean(agg["h_ssim"])), 4),
        "ssim_concentric": round(float(np.mean(agg["c_ssim"])), 4),
        "align_cos_bv": round(float(np.mean(agg["bv_al"])), 4),
        "align_cos_horiz": round(float(np.mean(agg["h_al"])), 4),
        "align_cos_concentric": round(float(np.mean(agg["c_al"])), 4),
        "pitch_cv_bv": round(float(np.mean(agg["bv_cv"])), 4),
        "cubic_compression_bv": round(float(np.mean(agg["bv_comp"])), 2),
        "tsp_savings_pct_bv": round(float(np.mean(agg["bv_tsp"])), 1),
        "all_gcode_valid": all(r["bv"]["gcode_ok"] for r in rows),
        "total_collapses": sum(r["bv"]["collapse"] for r in rows),
    }
    print("\n==> GATE 1 MEAN (8 CASES):")
    print(f"    Tone RMSE:       BV={mean['tone_rmse_bv']:.4f} vs Uniform={mean['tone_rmse_uniform']:.4f} (-{100*(1-mean['tone_rmse_bv']/mean['tone_rmse_uniform']):.1f}%) vs H={mean['tone_rmse_horiz']:.4f} vs C={mean['tone_rmse_concentric']:.4f}")
    print(f"    SSIM:            BV={mean['ssim_bv']:.4f} vs Uniform={mean['ssim_uniform']:.4f} vs H={mean['ssim_horiz']:.4f} vs C={mean['ssim_concentric']:.4f}")
    print(f"    Flow Alignment:  BV={mean['align_cos_bv']:.4f} vs H={mean['align_cos_horiz']:.4f} vs C={mean['align_cos_concentric']:.4f}")
    print(f"    Pitch CV={mean['pitch_cv_bv']:.3f} | Compactness={mean['cubic_compression_bv']:.2f}x | TSP Savings={mean['tsp_savings_pct_bv']:.1f}% | GCode OK={mean['all_gcode_valid']}")

    # Tier-B Real Public-Domain Plates
    print("\n=== TIER-B REAL PUBLIC-DOMAIN PLATES ===")
    real_rows = []
    real_dir = ROOT / "bench" / "real_plates"
    for p in sorted(real_dir.glob("*.png")):
        gray = np.asarray(Image.open(p).convert("L"), dtype=np.uint8)
        t0 = time.perf_counter()
        r_bv = engrave_image(gray, pitch_px=5.5, flow_strength=0.90, cross_hatch=True)
        ms = (time.perf_counter() - t0) * 1000
        r_h = baseline_horizontal(gray, pitch_px=5.5)
        r_u = baseline_uniform_flow(gray, pitch_px=5.5)

        gt_lum = gray.astype(np.float32) / 255.0
        re_bv = rasterize_engraving(r_bv, 2)
        gt_b, re_b = _blur_lum(gt_lum, 8.5), _blur_lum(re_bv, 8.5)
        rmse = float(np.sqrt(np.mean((gt_b[10:-10, 10:-10] - re_b[10:-10, 10:-10]) ** 2)))
        ssim = _ssim_scalar(gt_b[10:-10, 10:-10].astype(np.float32), re_b[10:-10, 10:-10].astype(np.float32))
        n_cub = sum(len(s.cubics) for s in r_bv.strokes)
        sub = f"RMSE={rmse:.4f} SSIM={ssim:.3f} {len(r_bv.strokes)} strokes ({n_cub} cubics) {ms:.0f}ms"
        save_sheet(out_dir / f"real_{p.stem}.png", p.stem, sub, gray, r_h, r_u, r_bv)
        print(f"  [REAL PD] {p.stem:24s} | {sub}")
        real_rows.append({
            "name": p.stem, "width": int(gray.shape[1]), "height": int(gray.shape[0]),
            "tone_rmse": round(rmse, 4), "ssim": round(ssim, 4),
            "strokes": len(r_bv.strokes), "cubics": n_cub, "ms": round(ms, 1),
        })

    (out_dir / "gate1_summary.json").write_text(json.dumps({"mean": mean, "cases": rows, "real_plates": real_rows}, indent=2) + "\n")
    print(f"\nSaved gate1_summary.json and visual sheets to {out_dir}")


if __name__ == "__main__":
    main()
