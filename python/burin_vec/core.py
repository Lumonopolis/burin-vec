"""5-stage deterministic anisotropic flow-field copperplate, woodcut & V-carve engraving engine.

Stages:
  1. Multi-scale Gaussian tone map + 2x2 structure tensor + double-angle harmonic ETF diffusion (C99).
  2. Jobard-Lefer evenly-spaced RK2 streamlines along primary tangent field + shadow orthogonal cross-hatch (C99).
  3. Exact analytical area-preserving photometric burin width modulation (f_total = 1 - (1 - f1)(1 - f2))
     with specular highlight splitting and tapered burin entry/exit flicks.
  4. Schneider least-squares cubic Bézier + width-profile fitting.
  5. Greedy nearest-neighbor + reversal path sorting minimizing rapid pen-up / CNC rapid travel.
"""
from __future__ import annotations

import ctypes
import hashlib
import math
import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Sequence

import numpy as np

_LIB: ctypes.CDLL | None = None
_MAX_PIXELS = 33_554_432


def _find_c_compiler() -> str:
    env_cc = os.environ.get("CC")
    for cand in ([env_cc] if env_cc else []) + ["clang", "cc", "gcc"]:
        if cand and shutil.which(cand):
            return cand
    raise RuntimeError("No C compiler (CC/clang/cc/gcc) found to build burin_vec._accel")


def _secure_cache_dir() -> Path:
    xdg = os.environ.get("XDG_CACHE_HOME")
    base = Path(xdg) if xdg else (Path.home() / ".cache")
    cache_dir = base / "burin_vec"
    try:
        cache_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        st = cache_dir.stat()
        if hasattr(os, "getuid") and (st.st_uid != os.getuid() or (st.st_mode & 0o022) != 0):
            raise PermissionError("Unsafe cache dir permissions")
        return cache_dir
    except OSError:
        return Path(tempfile.mkdtemp(prefix="burin_vec_"))


def _clean_float(val: float, default: float, lo: float, hi: float) -> float:
    try:
        v = float(val)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(v):
        return default
    return lo if v < lo else (hi if v > hi else v)


def _load_accel() -> ctypes.CDLL:
    global _LIB
    if _LIB is not None:
        return _LIB
    here = Path(__file__).resolve().parent
    src = here / "_accel.c"
    so = here / "_accel.so"
    if not so.exists() or so.stat().st_mtime < src.stat().st_mtime:
        cc = _find_c_compiler()
        target = so
        if not os.access(here, os.W_OK):
            digest = hashlib.sha256(src.read_bytes()).hexdigest()[:16]
            cache_dir = _secure_cache_dir()
            target = cache_dir / f"_accel_{digest}.so"
        if not target.exists() or target.stat().st_mtime < src.stat().st_mtime:
            tmp_out = target.with_suffix(f".{os.getpid()}.tmp.so")
            subprocess.check_call(
                [cc, "-O3", "-ffp-contract=off", "-shared", "-fPIC", "-std=c99", str(src), "-lm", "-o", str(tmp_out)]
            )
            os.replace(tmp_out, target)
        so = target
    lib = ctypes.CDLL(str(so))
    u8p = ctypes.POINTER(ctypes.c_uint8)
    i32p = ctypes.POINTER(ctypes.c_int32)
    f32p = ctypes.POINTER(ctypes.c_float)

    lib.bv_compute_etf.argtypes = [
        u8p, ctypes.c_int, ctypes.c_int,
        ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
        f32p, f32p, f32p, f32p,
    ]
    lib.bv_apply_flow_guides.argtypes = [
        f32p, f32p, f32p, ctypes.c_int, ctypes.c_int, f32p, ctypes.c_int,
    ]
    lib.bv_compute_detail_map.argtypes = [
        u8p, ctypes.c_int, ctypes.c_int, ctypes.c_float, f32p, ctypes.c_int, f32p,
    ]
    lib.bv_trace_streamlines.argtypes = [
        f32p, f32p, f32p, f32p, ctypes.c_int, ctypes.c_int,
        ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
        ctypes.c_float, ctypes.c_int, ctypes.c_int, f32p, i32p,
    ]
    lib.bv_trace_streamlines.restype = ctypes.c_int
    lib.bv_fit_cubics.argtypes = [
        f32p, f32p, ctypes.c_int, ctypes.c_float, ctypes.c_float, f32p, ctypes.c_int
    ]
    lib.bv_fit_cubics.restype = ctypes.c_int
    _LIB = lib
    return lib


@dataclass
class FlowGuide:
    points: list[tuple[float, float]]
    radius_px: float = 48.0
    strength: float = 0.92


@dataclass
class DetailBrush:
    points: list[tuple[float, float]]
    radius_px: float = 42.0
    strength: float = 1.0


@dataclass
class CubicSegment:
    p0: tuple[float, float]
    p1: tuple[float, float]
    p2: tuple[float, float]
    p3: tuple[float, float]
    r0: float
    r3: float


@dataclass
class EngravingStroke:
    layer: str                         # "primary" | "crosshatch"
    points: np.ndarray                 # (M, 2) float64
    radii: np.ndarray                  # (M,) float64 half-width in pixels
    cubics: list[CubicSegment] = field(default_factory=list)


@dataclass
class EngravingResult:
    width: int
    height: int
    pitch_px: float
    strokes: list[EngravingStroke]
    raw_point_count: int = 0
    unsorted_travel_px: float = 0.0
    sorted_travel_px: float = 0.0
    tx: np.ndarray | None = None
    ty: np.ndarray | None = None
    coh: np.ndarray | None = None
    tone: np.ndarray | None = None
    detail: np.ndarray | None = None


def _sample_bilinear_arr(arr: np.ndarray, pts: np.ndarray) -> np.ndarray:
    H, W = arr.shape
    xs = np.clip(pts[:, 0], 0.0, max(0.0, float(W) - 1.001))
    ys = np.clip(pts[:, 1], 0.0, max(0.0, float(H) - 1.001))
    ix = np.floor(xs).astype(np.int32)
    iy = np.floor(ys).astype(np.int32)
    ix1 = np.minimum(W - 1, ix + 1)
    iy1 = np.minimum(H - 1, iy + 1)
    fx = xs - ix
    fy = ys - iy
    v00 = arr[iy, ix]
    v10 = arr[iy, ix1]
    v01 = arr[iy1, ix]
    v11 = arr[iy1, ix1]
    return (v00 + fx * (v10 - v00)) * (1.0 - fy) + (v01 + fx * (v11 - v01)) * fy


def _fit_cubic_chain(
    pts: np.ndarray,
    rads: np.ndarray,
    curve_tol: float = 0.40,
    width_tol: float = 0.25,
) -> list[CubicSegment]:
    m = len(pts)
    if m < 2:
        return []
    lib = _load_accel()
    f32p = ctypes.POINTER(ctypes.c_float)
    pts_f = np.ascontiguousarray(pts, dtype=np.float32)
    rad_f = np.ascontiguousarray(rads, dtype=np.float32)
    max_c = max(16, m)
    out_c = np.empty((max_c, 10), dtype=np.float32)
    n_c = lib.bv_fit_cubics(
        pts_f.ctypes.data_as(f32p),
        rad_f.ctypes.data_as(f32p),
        m,
        ctypes.c_float(curve_tol),
        ctypes.c_float(width_tol),
        out_c.ctypes.data_as(f32p),
        max_c,
    )
    arr = out_c[:n_c].tolist()
    return [
        CubicSegment((c[0], c[1]), (c[2], c[3]), (c[4], c[5]), (c[6], c[7]), c[8], c[9])
        for c in arr
    ]


def _modulate_and_split(
    raw_lines: list[np.ndarray],
    tone: np.ndarray,
    detail: np.ndarray | None,
    *,
    layer: str,
    pitch_px: float,
    cross_enabled: bool,
    cross_thresh: float,
    cross_strength: float,
    gamma: float,
    stipple_strength: float,
    highlight_toe: float,
    min_r_cut: float,
    min_len_px: float,
    curve_tol: float,
    width_tol: float,
) -> list[EngravingStroke]:
    """Apply exact analytical photometric burin modulation with adaptive micro-detail local pitch,
    spotless highlight/slate toe, Treasury broken-dash stipple transitions, and compact cubic fitting.
    """
    out: list[EngravingStroke] = []
    max_r_ratio = 0.47 if layer == "crosshatch" else 0.575
    pitch_comp = 1.08
    toe_lo = highlight_toe
    toe_hi = highlight_toe + 0.050
    inv_toe = 1.0 / max(1e-4, toe_hi - toe_lo)
    stip_period = max(5.2, pitch_px * 1.85)
    two_pi = 2.0 * math.pi

    for li, pts in enumerate(raw_lines):
        if len(pts) < 3:
            continue
        m = len(pts)
        d_raw = np.clip(_sample_bilinear_arr(tone, pts), 0.0, 1.0)
        det = np.clip(_sample_bilinear_arr(detail, pts), 0.0, 1.0) if detail is not None else np.zeros(m, dtype=np.float64)
        local_pitch = pitch_px / (1.0 + 0.58 * det)
        max_r = max_r_ratio * local_pitch

        # Spotless highlight / dark-slate black-floor toe
        if toe_lo > 0.0:
            t_toe = np.clip((d_raw - toe_lo) * inv_toe, 0.0, 1.0)
            toe_gate = t_toe * t_toe * (3.0 - 2.0 * t_toe)
            d_clean = np.where(d_raw <= toe_lo, 0.0, d_raw * toe_gate)
        else:
            d_clean = d_raw

        d = np.power(d_clean, gamma) if gamma != 1.0 else d_clean
        # Shadow-density lift above 0.78 + Jobard-Lefer spacing compensation for rich velvet blacks
        d_eff = d + np.clip((d - 0.78) / 0.22, 0.0, 1.0) * 0.09

        if cross_enabled:
            eff_ct = np.clip(cross_thresh - np.where(det > 0.65, ((det - 0.65) / 0.35) * 0.14, 0.0), 0.08, 0.96)
            u = np.clip((d - eff_ct) / np.maximum(1e-4, 1.0 - eff_ct), 0.0, 1.0)
            f2 = np.clip(cross_strength * (u ** 1.15) * d, 0.0, 0.88)
            if layer == "crosshatch":
                f = f2
            else:
                f = np.clip((d_eff - f2) / np.maximum(0.12, 1.0 - f2), 0.0, 1.12)
        else:
            f = np.clip(d_eff, 0.0, 1.12)

        radii = np.clip(0.5 * local_pitch * pitch_comp * f, 0.0, max_r)

        # Light 5-tap Gaussian width smoothing for silky burin swells
        if m >= 5:
            sm = radii.copy()
            sm[1] = 0.25 * radii[0] + 0.50 * radii[1] + 0.25 * radii[2]
            sm[-2] = 0.25 * radii[-3] + 0.50 * radii[-2] + 0.25 * radii[-1]
            sm[2:-2] = (
                0.06 * radii[:-4] + 0.24 * radii[1:-3] + 0.40 * radii[2:-2]
                + 0.24 * radii[3:-1] + 0.06 * radii[4:]
            )
            radii = sm

        # Treasury broken-dash / rhythmic stipple transition in light midtones (d in [toe_lo, 0.25])
        if layer == "primary" and stipple_strength > 0.02:
            s_arc = np.zeros(m, dtype=np.float64)
            seg_d = np.hypot(np.diff(pts[:, 0]), np.diff(pts[:, 1]))
            s_arc[1:] = np.cumsum(seg_d)
            phi = (((li * 2654435761) & 0xFFFF) / 65536.0) * two_pi
            u_st = np.clip((0.25 - d) / 0.20, 0.0, 1.0) * stipple_strength
            # Do not chop high-detail eye/lip focal features into dots
            u_st = u_st * np.clip(1.0 - det * 0.9, 0.0, 1.0)
            wave = 0.5 + 0.5 * np.cos((two_pi / stip_period) * s_arc + phi)
            in_band = (u_st > 0.03) & (radii >= min_r_cut)
            cut_off = in_band & (wave < u_st * 0.68)
            boost_on = in_band & (~cut_off)
            radii = np.where(cut_off, 0.0, radii)
            radii = np.where(boost_on, np.minimum(max_r, radii * (1.0 + 0.26 * u_st)), radii)

        # Split across bright highlights & stipple lifts (r < min_r_cut) into crisp individual burin cuts
        active = radii >= min_r_cut
        i = 0
        while i < m:
            if not active[i]:
                i += 1
                continue
            j = i
            while j < m and active[j]:
                j += 1
            a = max(0, i - 1)
            b = min(m, j + 1)
            sub_p = pts[a:b].astype(np.float64, copy=True)
            sub_r = radii[a:b].astype(np.float64, copy=True)
            if len(sub_p) >= 3:
                diffs = np.diff(sub_p, axis=0)
                slen = float(np.sum(np.hypot(diffs[:, 0], diffs[:, 1])))
                if slen >= min_len_px:
                    if i > 0:
                        sub_r[0] = 0.08
                    else:
                        sub_r[0] *= 0.90
                    if j < m:
                        sub_r[-1] = 0.08
                    else:
                        sub_r[-1] *= 0.90
                    cubics = _fit_cubic_chain(sub_p, sub_r, curve_tol=curve_tol, width_tol=width_tol)
                    if cubics:
                        out.append(EngravingStroke(layer=layer, points=sub_p, radii=sub_r, cubics=cubics))
            i = j
    return out


def _pen_up_travel(strokes: list[EngravingStroke]) -> float:
    if len(strokes) < 2:
        return 0.0
    tot = 0.0
    for a, b in zip(strokes[:-1], strokes[1:]):
        p_end = a.points[-1]
        p_start = b.points[0]
        tot += math.hypot(float(p_start[0] - p_end[0]), float(p_start[1] - p_end[1]))
    return tot


def _reverse_stroke(st: EngravingStroke) -> EngravingStroke:
    pts = st.points[::-1].copy()
    rads = st.radii[::-1].copy()
    cubs = [
        CubicSegment(c.p3, c.p2, c.p1, c.p0, c.r3, c.r0)
        for c in reversed(st.cubics)
    ]
    return EngravingStroke(layer=st.layer, points=pts, radii=rads, cubics=cubs)


def _sort_strokes_tsp(strokes: list[EngravingStroke]) -> list[EngravingStroke]:
    """Greedy nearest-neighbor + reversal path sort per layer minimizing pen-up travel."""
    if len(strokes) <= 2:
        return list(strokes)

    ordered_all: list[EngravingStroke] = []
    for layer_name in ("primary", "crosshatch"):
        sub = [s for s in strokes if s.layer == layer_name]
        n = len(sub)
        if n <= 2:
            ordered_all.extend(sub)
            continue

        starts = np.array([s.points[0] for s in sub], dtype=np.float64)
        ends = np.array([s.points[-1] for s in sub], dtype=np.float64)
        cur = int(np.argmin(starts[:, 0] ** 2 + starts[:, 1] ** 2))
        res = [sub[cur]]
        cur_pt = ends[cur]
        rem_idx = set(range(n))
        rem_idx.remove(cur)

        for _ in range(n - 1):
            rem = np.fromiter(rem_idx, dtype=np.int32, count=len(rem_idx))
            ds = (starts[rem, 0] - cur_pt[0]) ** 2 + (starts[rem, 1] - cur_pt[1]) ** 2
            de = (ends[rem, 0] - cur_pt[0]) ** 2 + (ends[rem, 1] - cur_pt[1]) ** 2
            bs = int(np.argmin(ds))
            be = int(np.argmin(de))
            if ds[bs] <= de[be]:
                nxt = int(rem[bs])
                st_out = sub[nxt]
                cur_pt = ends[nxt]
            else:
                nxt = int(rem[be])
                st_out = _reverse_stroke(sub[nxt])
                cur_pt = starts[nxt]
            rem_idx.remove(nxt)
            res.append(st_out)
        ordered_all.extend(res)
    return ordered_all


def _pack_brush_segments(
    brushes: Sequence[FlowGuide | DetailBrush | dict] | None,
    *,
    default_rad: float = 48.0,
    default_str: float = 0.92,
    allow_single_point: bool = False,
) -> np.ndarray:
    if not brushes:
        return np.empty((0, 6), dtype=np.float32)
    segs: list[tuple[float, float, float, float, float, float]] = []
    for g in brushes:
        if isinstance(g, (FlowGuide, DetailBrush)):
            pts = g.points
            rad = _clean_float(g.radius_px, default_rad, 4.0, 512.0)
            strength = _clean_float(g.strength, default_str, 0.0, 1.0)
        elif isinstance(g, dict):
            pts = g.get("points") or []
            rad = _clean_float(g.get("radius_px", g.get("radiusPx", default_rad)), default_rad, 4.0, 512.0)
            strength = _clean_float(g.get("strength", default_str), default_str, 0.0, 1.0)
        else:
            continue
        if len(pts) == 0 or strength <= 0.0:
            continue
        if len(pts) == 1:
            if allow_single_point:
                ax, ay = float(pts[0][0]), float(pts[0][1])
                if math.isfinite(ax) and math.isfinite(ay):
                    segs.append((ax, ay, ax, ay, rad, strength))
            continue
        for i in range(len(pts) - 1):
            ax, ay = float(pts[i][0]), float(pts[i][1])
            bx, by = float(pts[i + 1][0]), float(pts[i + 1][1])
            if not (math.isfinite(ax) and math.isfinite(ay) and math.isfinite(bx) and math.isfinite(by)):
                continue
            if not allow_single_point and (bx - ax) * (bx - ax) + (by - ay) * (by - ay) < 0.25:
                continue
            segs.append((ax, ay, bx, by, rad, strength))
            if len(segs) >= 16384:
                return np.asarray(segs, dtype=np.float32)
    if not segs:
        return np.empty((0, 6), dtype=np.float32)
    return np.ascontiguousarray(np.asarray(segs, dtype=np.float32))


def engrave_image(
    gray_img: np.ndarray,
    *,
    pitch_px: float = 6.0,
    flow_strength: float = 0.88,
    base_angle_deg: float = -22.0,
    sigma_grad: float = 1.4,
    sigma_tensor: float = 3.2,
    edge_boost: float = 0.14,
    cross_hatch: bool = True,
    cross_thresh: float = 0.50,
    cross_strength: float = 0.72,
    cross_pitch_ratio: float = 1.22,
    cross_angle_deg: float = 62.0,
    auto_detail: float = 0.55,
    stipple_strength: float = 0.0,
    gamma: float = 1.0,
    invert_tone: bool = False,
    flow_guides: Sequence[FlowGuide | dict] | None = None,
    detail_brushes: Sequence[DetailBrush | dict] | None = None,
    curve_tol: float = 0.65,
    width_tol: float | None = None,
    return_fields: bool = False,
) -> EngravingResult:
    """Synthesize variable-width anisotropic flow-field copperplate/woodcut/V-carve engraving vectors."""
    gray = np.ascontiguousarray(gray_img, dtype=np.uint8)
    if gray.ndim != 2:
        raise ValueError(f"Expected 2D grayscale array (H, W), got shape {gray.shape}")
    H, W = int(gray.shape[0]), int(gray.shape[1])
    if H <= 0 or W <= 0:
        return EngravingResult(width=max(0, W), height=max(0, H), pitch_px=pitch_px, strokes=[])
    if H * W > _MAX_PIXELS:
        raise ValueError(f"Image size {W}x{H} exceeds maximum {_MAX_PIXELS} pixels")
    if H < 8 or W < 8:
        return EngravingResult(width=W, height=H, pitch_px=pitch_px, strokes=[])

    pitch = _clean_float(pitch_px, 6.0, 2.0, 40.0)
    flow_strength = _clean_float(flow_strength, 0.88, 0.0, 1.0)
    base_angle_deg = _clean_float(base_angle_deg, -22.0, -3600.0, 3600.0)
    sigma_grad = _clean_float(sigma_grad, 1.4, 0.3, 24.0)
    sigma_tensor = _clean_float(sigma_tensor, 3.2, 0.5, 32.0)
    edge_boost = _clean_float(edge_boost, 0.12, 0.0, 2.0)
    cross_thresh = _clean_float(cross_thresh, 0.50, 0.05, 0.98)
    cross_strength = _clean_float(cross_strength, 0.72, 0.0, 1.0)
    cross_pitch_ratio = _clean_float(cross_pitch_ratio, 1.22, 0.85, 4.0)
    cross_angle_deg = _clean_float(cross_angle_deg, 62.0, 25.0, 155.0)
    auto_detail = _clean_float(auto_detail, 0.55, 0.0, 1.0)
    stipple_strength = _clean_float(stipple_strength, 0.0, 0.0, 1.0)
    gamma = _clean_float(gamma, 1.0, 0.2, 4.0)
    curve_tol = _clean_float(curve_tol, 0.65, 0.05, 10.0)
    def_wtol = min(0.26, max(0.15, pitch * 0.050))
    width_tol_f = _clean_float(width_tol, def_wtol, 0.02, 10.0) if width_tol is not None else def_wtol
    lib = _load_accel()
    u8p = ctypes.POINTER(ctypes.c_uint8)
    i32p = ctypes.POINTER(ctypes.c_int32)
    f32p = ctypes.POINTER(ctypes.c_float)

    tx = np.empty((H, W), dtype=np.float32)
    ty = np.empty((H, W), dtype=np.float32)
    coh = np.empty((H, W), dtype=np.float32)
    tone = np.empty((H, W), dtype=np.float32)

    # Stage 1: Structure tensor + double-angle harmonic ETF + micro-detail tone map
    lib.bv_compute_etf(
        gray.ctypes.data_as(u8p),
        W, H,
        ctypes.c_float(sigma_grad),
        ctypes.c_float(sigma_tensor),
        ctypes.c_float(flow_strength),
        ctypes.c_float(base_angle_deg),
        ctypes.c_float(edge_boost),
        tx.ctypes.data_as(f32p),
        ty.ctypes.data_as(f32p),
        coh.ctypes.data_as(f32p),
        tone.ctypes.data_as(f32p),
    )

    guide_segs = _pack_brush_segments(flow_guides, default_rad=48.0, default_str=0.92, allow_single_point=False)
    if len(guide_segs) > 0:
        lib.bv_apply_flow_guides(
            tx.ctypes.data_as(f32p),
            ty.ctypes.data_as(f32p),
            coh.ctypes.data_as(f32p),
            W, H,
            guide_segs.ctypes.data_as(f32p),
            len(guide_segs),
        )

    detail_segs = _pack_brush_segments(detail_brushes, default_rad=42.0, default_str=1.0, allow_single_point=True)
    use_detail = auto_detail > 0.001 or len(detail_segs) > 0
    detail: np.ndarray | None = None
    detail_ptr = f32p()
    if use_detail:
        detail = np.empty((H, W), dtype=np.float32)
        dseg_ptr = detail_segs.ctypes.data_as(f32p) if len(detail_segs) > 0 else f32p()
        lib.bv_compute_detail_map(
            gray.ctypes.data_as(u8p),
            W, H,
            ctypes.c_float(auto_detail),
            dseg_ptr,
            len(detail_segs),
            detail.ctypes.data_as(f32p),
        )
        detail_ptr = detail.ctypes.data_as(f32p)

    if invert_tone:
        np.subtract(np.float32(1.0), tone, out=tone)

    # Stage 2: Adaptive Jobard-Lefer evenly-spaced RK2 streamlines + oblique diamond cross-hatch
    step_px = max(1.0, min(2.0, pitch * 0.28))
    max_pts = min(1_500_000, max(65536, int((W * H) / max(1.0, pitch * step_px) * 4.5)))
    max_strokes = min(65536, max(2048, int((W * H) / max(1.0, pitch * pitch) * 1.6)))
    out_xy = np.empty((max_pts, 2), dtype=np.float32)
    out_off = np.empty(max_strokes + 1, dtype=np.int32)

    n_pri = lib.bv_trace_streamlines(
        tx.ctypes.data_as(f32p), ty.ctypes.data_as(f32p), tone.ctypes.data_as(f32p), detail_ptr,
        W, H,
        ctypes.c_float(pitch),
        ctypes.c_float(0.60),
        ctypes.c_float(step_px),
        ctypes.c_float(max(4.0, pitch * 1.1)),
        ctypes.c_float(0.0),
        ctypes.c_float(0.0),
        max_pts, max_strokes,
        out_xy.ctypes.data_as(f32p),
        out_off.ctypes.data_as(i32p),
    )
    pri_lines = [out_xy[out_off[k]:out_off[k + 1]].copy() for k in range(n_pri)]
    raw_pt_cnt = int(out_off[n_pri]) if n_pri > 0 else 0

    cross_lines: list[np.ndarray] = []
    cross_pitch = min(128.0, pitch * max(0.85, float(cross_pitch_ratio)))
    if cross_hatch and cross_strength > 0.02:
        n_cr = lib.bv_trace_streamlines(
            tx.ctypes.data_as(f32p), ty.ctypes.data_as(f32p), tone.ctypes.data_as(f32p), detail_ptr,
            W, H,
            ctypes.c_float(cross_pitch),
            ctypes.c_float(0.60),
            ctypes.c_float(step_px),
            ctypes.c_float(max(4.0, cross_pitch * 1.0)),
            ctypes.c_float(cross_thresh),
            ctypes.c_float(cross_angle_deg),
            max_pts, max_strokes,
            out_xy.ctypes.data_as(f32p),
            out_off.ctypes.data_as(i32p),
        )
        cross_lines = [out_xy[out_off[k]:out_off[k + 1]].copy() for k in range(n_cr)]
        raw_pt_cnt += int(out_off[n_cr]) if n_cr > 0 else 0

    # Stage 3 & 4: Photometric adaptive burin modulation + stipple transitions + cubic Bézier fitting
    min_r_cut = max(0.10, pitch * 0.024)
    min_len_pri = max(2.4, pitch * 0.62) if stipple_strength > 0.05 else max(6.0, pitch * 1.65)
    min_len_cr = max(5.5, pitch * 1.45)
    toe = 0.135 if invert_tone else 0.045
    strokes = _modulate_and_split(
        pri_lines, tone, detail, layer="primary", pitch_px=pitch,
        cross_enabled=bool(cross_hatch and cross_strength > 0.02),
        cross_thresh=cross_thresh, cross_strength=cross_strength, gamma=gamma,
        stipple_strength=stipple_strength, highlight_toe=toe,
        min_r_cut=min_r_cut, min_len_px=min_len_pri, curve_tol=curve_tol, width_tol=width_tol_f,
    )
    if cross_lines:
        strokes.extend(
            _modulate_and_split(
                cross_lines, tone, detail, layer="crosshatch", pitch_px=cross_pitch,
                cross_enabled=True, cross_thresh=cross_thresh, cross_strength=cross_strength, gamma=gamma,
                stipple_strength=0.0, highlight_toe=toe,
                min_r_cut=min_r_cut, min_len_px=min_len_cr, curve_tol=curve_tol, width_tol=width_tol_f,
            )
        )

    # Stage 5: TSP nearest-neighbor + reversal sorting
    unsorted_travel = _pen_up_travel(strokes)
    sorted_strokes = _sort_strokes_tsp(strokes)
    sorted_travel = _pen_up_travel(sorted_strokes)

    return EngravingResult(
        width=W,
        height=H,
        pitch_px=pitch,
        strokes=sorted_strokes,
        raw_point_count=raw_pt_cnt,
        unsorted_travel_px=unsorted_travel,
        sorted_travel_px=sorted_travel,
        tx=tx if return_fields else None,
        ty=ty if return_fields else None,
        coh=coh if return_fields else None,
        tone=tone if return_fields else None,
        detail=detail if return_fields else None,
    )
