"""5-stage deterministic anisotropic flow-field copperplate, woodcut & V-carve engraving engine.

Stages:
  1. Multi-scale Gaussian tone map + band-limited 2x2 structure tensor + double-angle harmonic ETF diffusion (C99).
  2. Jobard-Lefer evenly-spaced RK2 streamlines with O(1) self-collision along primary tangent field + shadow cross-hatch (C99).
  3. Exact Voronoi local-spacing photometric equilibration + duty-cycle stipple + batched Schneider cubic Bézier fitting (C99).
  4. Fast greedy nearest-neighbor + reversal TSP stroke ordering minimizing rapid pen-up / CNC rapid travel (C99).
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
_MAX_PTS_CAP = 16_777_216
_MAX_STROKES_CAP = 4_194_304
_MAX_CUBICS_CAP = 4_194_304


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
    lib.bv_modulate_and_fit.argtypes = [
        f32p, i32p, ctypes.c_int,
        f32p, i32p, ctypes.c_int, ctypes.c_float,
        f32p, f32p, ctypes.c_int, ctypes.c_int,
        ctypes.c_float, ctypes.c_float, ctypes.c_int, ctypes.c_int,
        ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
        ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
        ctypes.c_int, ctypes.c_int, ctypes.c_int,
        f32p, f32p, i32p, f32p, i32p,
    ]
    lib.bv_modulate_and_fit.restype = ctypes.c_int
    lib.bv_sort_strokes_tsp.argtypes = [
        f32p, f32p, ctypes.c_int, i32p, u8p,
    ]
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


def _reverse_stroke(st: EngravingStroke) -> EngravingStroke:
    pts = st.points[::-1].copy()
    rads = st.radii[::-1].copy()
    cubs = [
        CubicSegment(c.p3, c.p2, c.p1, c.p0, c.r3, c.r0)
        for c in reversed(st.cubics)
    ]
    return EngravingStroke(layer=st.layer, points=pts, radii=rads, cubics=cubs)


def _sort_strokes_tsp(strokes: list[EngravingStroke]) -> list[EngravingStroke]:
    """Greedy nearest-neighbor + reversal path sort per layer via C99 bv_sort_strokes_tsp."""
    if len(strokes) <= 2:
        return list(strokes)
    lib = _load_accel()
    u8p = ctypes.POINTER(ctypes.c_uint8)
    i32p = ctypes.POINTER(ctypes.c_int32)
    f32p = ctypes.POINTER(ctypes.c_float)
    ordered_all: list[EngravingStroke] = []
    for layer_name in ("primary", "crosshatch"):
        sub = [s for s in strokes if s.layer == layer_name]
        n = len(sub)
        if n <= 2:
            ordered_all.extend(sub)
            continue
        starts = np.ascontiguousarray([s.points[0] for s in sub], dtype=np.float32)
        ends = np.ascontiguousarray([s.points[-1] for s in sub], dtype=np.float32)
        order = np.empty(n, dtype=np.int32)
        rev = np.empty(n, dtype=np.uint8)
        lib.bv_sort_strokes_tsp(
            starts.ctypes.data_as(f32p),
            ends.ctypes.data_as(f32p),
            n,
            order.ctypes.data_as(i32p),
            rev.ctypes.data_as(u8p),
        )
        for idx, is_rev in zip(order.tolist(), rev.tolist()):
            ordered_all.append(_reverse_stroke(sub[idx]) if is_rev else sub[idx])
    return ordered_all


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


def _pen_up_travel(strokes: list[EngravingStroke]) -> float:
    if len(strokes) < 2:
        return 0.0
    tot = 0.0
    for a, b in zip(strokes[:-1], strokes[1:]):
        p_end = a.points[-1]
        p_start = b.points[0]
        tot += math.hypot(float(p_start[0] - p_end[0]), float(p_start[1] - p_end[1]))
    return tot


def _run_modulate_fit_sort(
    lib: ctypes.CDLL,
    raw_xy: np.ndarray,
    raw_off: np.ndarray,
    n_raw: int,
    tone: np.ndarray,
    detail_ptr: ctypes.POINTER(ctypes.c_float),
    W: int,
    H: int,
    *,
    cr_xy: np.ndarray | None = None,
    cr_off: np.ndarray | None = None,
    n_cr: int = 0,
    cr_pitch_px: float = 0.0,
    layer: str,
    pitch_px: float,
    primary_pitch_px: float,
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
) -> tuple[list[EngravingStroke], float, tuple[float, float] | None, tuple[float, float] | None]:
    if n_raw <= 0:
        return [], 0.0, None, None
    total_raw = int(raw_off[n_raw])
    if total_raw < 3:
        return [], 0.0, None, None

    u8p = ctypes.POINTER(ctypes.c_uint8)
    i32p = ctypes.POINTER(ctypes.c_int32)
    f32p = ctypes.POINTER(ctypes.c_float)

    max_out_pts = min(_MAX_PTS_CAP, max(1024, total_raw * 2 + n_raw * 4 + 1024))
    max_out_cubs = min(_MAX_CUBICS_CAP, max(1024, total_raw + n_raw * 2 + 1024))
    max_out_strokes = min(_MAX_STROKES_CAP, max(256, (total_raw // 2) + n_raw + 256))

    out_pts = np.empty((max_out_pts, 2), dtype=np.float32)
    out_rads = np.empty(max_out_pts, dtype=np.float32)
    out_pt_off = np.empty(max_out_strokes + 1, dtype=np.int32)
    out_cubs = np.empty((max_out_cubs, 10), dtype=np.float32)
    out_cub_off = np.empty(max_out_strokes + 1, dtype=np.int32)

    cr_xy_ptr = cr_xy.ctypes.data_as(f32p) if (cr_xy is not None and n_cr > 0) else f32p()
    cr_off_ptr = cr_off.ctypes.data_as(i32p) if (cr_off is not None and n_cr > 0) else i32p()

    n_out = lib.bv_modulate_and_fit(
        raw_xy.ctypes.data_as(f32p),
        raw_off.ctypes.data_as(i32p),
        n_raw,
        cr_xy_ptr,
        cr_off_ptr,
        n_cr if (cr_xy is not None and cr_off is not None and n_cr > 0) else 0,
        ctypes.c_float(cr_pitch_px),
        tone.ctypes.data_as(f32p),
        detail_ptr,
        W, H,
        ctypes.c_float(pitch_px),
        ctypes.c_float(primary_pitch_px),
        1 if layer == "crosshatch" else 0,
        1 if cross_enabled else 0,
        ctypes.c_float(cross_thresh),
        ctypes.c_float(cross_strength),
        ctypes.c_float(gamma),
        ctypes.c_float(stipple_strength),
        ctypes.c_float(highlight_toe),
        ctypes.c_float(min_r_cut),
        ctypes.c_float(min_len_px),
        ctypes.c_float(curve_tol),
        ctypes.c_float(width_tol),
        max_out_pts,
        max_out_cubs,
        max_out_strokes,
        out_pts.ctypes.data_as(f32p),
        out_rads.ctypes.data_as(f32p),
        out_pt_off.ctypes.data_as(i32p),
        out_cubs.ctypes.data_as(f32p),
        out_cub_off.ctypes.data_as(i32p),
    )
    if n_out <= 0:
        return [], 0.0, None, None

    pt_off = out_pt_off[: n_out + 1]
    cub_off = out_cub_off[: n_out + 1]
    starts = np.ascontiguousarray(out_pts[pt_off[:-1]], dtype=np.float32)
    ends = np.ascontiguousarray(out_pts[pt_off[1:] - 1], dtype=np.float32)

    layer_travel = 0.0
    if n_out >= 2:
        diffs = starts[1:].astype(np.float64) - ends[:-1].astype(np.float64)
        layer_travel = float(np.sum(np.hypot(diffs[:, 0], diffs[:, 1])))
    first_start = (float(starts[0, 0]), float(starts[0, 1]))
    last_end = (float(ends[-1, 0]), float(ends[-1, 1]))

    order = np.empty(n_out, dtype=np.int32)
    rev = np.empty(n_out, dtype=np.uint8)
    lib.bv_sort_strokes_tsp(
        starts.ctypes.data_as(f32p),
        ends.ctypes.data_as(f32p),
        n_out,
        order.ctypes.data_as(i32p),
        rev.ctypes.data_as(u8p),
    )

    used_pts = int(pt_off[n_out])
    used_cubs = int(cub_off[n_out])
    pts_f64 = out_pts[:used_pts].astype(np.float64)
    rads_f64 = out_rads[:used_pts].astype(np.float64)
    cub_list = out_cubs[:used_cubs].tolist()
    pt_off_l = pt_off.tolist()
    cub_off_l = cub_off.tolist()
    order_l = order.tolist()
    rev_l = rev.tolist()

    strokes: list[EngravingStroke] = []
    for idx, is_rev in zip(order_l, rev_l):
        p0, p1 = pt_off_l[idx], pt_off_l[idx + 1]
        c0, c1 = cub_off_l[idx], cub_off_l[idx + 1]
        if is_rev:
            sub_p = pts_f64[p0:p1][::-1].copy()
            sub_r = rads_f64[p0:p1][::-1].copy()
            cubs = [
                CubicSegment((c[6], c[7]), (c[4], c[5]), (c[2], c[3]), (c[0], c[1]), c[9], c[8])
                for c in reversed(cub_list[c0:c1])
            ]
        else:
            sub_p = pts_f64[p0:p1].copy()
            sub_r = rads_f64[p0:p1].copy()
            cubs = [
                CubicSegment((c[0], c[1]), (c[2], c[3]), (c[4], c[5]), (c[6], c[7]), c[8], c[9])
                for c in cub_list[c0:c1]
            ]
        strokes.append(EngravingStroke(layer=layer, points=sub_p, radii=sub_r, cubics=cubs))

    return strokes, layer_travel, first_start, last_end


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
    edge_boost = _clean_float(edge_boost, 0.14, 0.0, 2.0)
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

    step_px = max(1.45, min(2.5, pitch * 0.42))
    max_pts = min(1_500_000, max(65536, int((W * H) / max(1.0, pitch * step_px) * 4.5)))
    max_strokes = min(65536, max(2048, int((W * H) / max(1.0, pitch * pitch) * 1.6)))
    out_xy = np.empty((max_pts, 2), dtype=np.float32)
    out_off = np.empty(max_strokes + 1, dtype=np.int32)

    cross_enabled = bool(cross_hatch and cross_strength > 0.02)
    cross_pitch = min(128.0, pitch * max(0.85, float(cross_pitch_ratio)))
    min_r_cut = max(0.10, pitch * 0.024)
    min_len_pri = max(2.4, pitch * 0.62) if stipple_strength > 0.05 else max(6.0, pitch * 1.65)
    min_len_cr = max(5.5, pitch * 1.45)
    toe = 0.135 if invert_tone else 0.025

    cr_xy: np.ndarray | None = None
    cr_off: np.ndarray | None = None
    n_cr = 0
    raw_pt_cnt = 0
    if cross_enabled:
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
        if n_cr > 0:
            tot_cr = int(out_off[n_cr])
            raw_pt_cnt += tot_cr
            if tot_cr >= 3:
                cr_xy = np.array(out_xy[:tot_cr], dtype=np.float32, copy=True, order="C")
                cr_off = np.array(out_off[: n_cr + 1], dtype=np.int32, copy=True, order="C")
            else:
                n_cr = 0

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
    raw_pt_cnt += int(out_off[n_pri]) if n_pri > 0 else 0
    strokes, unsorted_travel, _, prev_end = _run_modulate_fit_sort(
        lib, out_xy, out_off, n_pri, tone, detail_ptr, W, H,
        cr_xy=cr_xy, cr_off=cr_off, n_cr=n_cr, cr_pitch_px=cross_pitch,
        layer="primary", pitch_px=pitch, primary_pitch_px=pitch,
        cross_enabled=cross_enabled, cross_thresh=cross_thresh, cross_strength=cross_strength,
        gamma=gamma, stipple_strength=stipple_strength, highlight_toe=toe,
        min_r_cut=min_r_cut, min_len_px=min_len_pri, curve_tol=curve_tol, width_tol=width_tol_f,
    )

    if cr_xy is not None and cr_off is not None and n_cr > 0:
        cr_strokes, cr_travel, cr_start, _ = _run_modulate_fit_sort(
            lib, cr_xy, cr_off, n_cr, tone, detail_ptr, W, H,
            cr_pitch_px=cross_pitch,
            layer="crosshatch", pitch_px=cross_pitch, primary_pitch_px=pitch,
            cross_enabled=True, cross_thresh=cross_thresh, cross_strength=cross_strength,
            gamma=gamma, stipple_strength=0.0, highlight_toe=toe,
            min_r_cut=min_r_cut, min_len_px=min_len_cr, curve_tol=curve_tol, width_tol=width_tol_f,
        )
        if prev_end is not None and cr_start is not None:
            unsorted_travel += math.hypot(cr_start[0] - prev_end[0], cr_start[1] - prev_end[1])
        unsorted_travel += cr_travel
        strokes.extend(cr_strokes)

    sorted_travel = _pen_up_travel(strokes)

    return EngravingResult(
        width=W,
        height=H,
        pitch_px=pitch,
        strokes=strokes,
        raw_point_count=raw_pt_cnt,
        unsorted_travel_px=unsorted_travel,
        sorted_travel_px=sorted_travel,
        tx=tx if return_fields else None,
        ty=ty if return_fields else None,
        coh=coh if return_fields else None,
        tone=tone if return_fields else None,
        detail=detail if return_fields else None,
    )
