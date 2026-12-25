"""3 classical engraving baselines for head-to-head Gate 1 evaluation against burin-vec:
  - Baseline A (Horizontal): Straight horizontal width-modulated scanlines (Engraver III / PhotoVCarve class).
  - Baseline B (Concentric): Fixed radial concentric circle grid (ZebraTrace / HalftonePro class).
  - Baseline C (UniformFlow): Same ETF structure-tensor streamlines with uniform fixed pen width (DrawingBotV3 single-pen class).
"""
from __future__ import annotations

import math

import numpy as np

from burin_vec.core import (
    CubicSegment,
    EngravingResult,
    EngravingStroke,
    _fit_cubic_chain,
    _pen_up_travel,
    _sample_bilinear_arr,
    _sort_strokes_tsp,
    engrave_image,
)


def baseline_horizontal(gray: np.ndarray, pitch_px: float = 6.0) -> EngravingResult:
    """Horizontal width-modulated scanlines (PhotoVCarve / Engraver baseline)."""
    H, W = gray.shape
    tone = 1.0 - gray.astype(np.float64) / 255.0
    strokes: list[EngravingStroke] = []
    step_x = max(2.0, pitch_px * 0.45)
    xs = np.arange(1.0, W - 1.0, step_x, dtype=np.float64)
    raw_pts = 0
    y = pitch_px * 0.5
    while y < H - 1.0:
        pts = np.stack([xs, np.full_like(xs, y)], axis=-1)
        raw_pts += len(pts)
        d = np.clip(_sample_bilinear_arr(tone, pts), 0.0, 1.0)
        rads = np.clip(0.5 * pitch_px * d, 0.0, 0.48 * pitch_px)
        active = rads >= max(0.12, pitch_px * 0.025)
        i = 0
        while i < len(pts):
            if not active[i]:
                i += 1
                continue
            j = i
            while j < len(pts) and active[j]:
                j += 1
            a, b = max(0, i - 1), min(len(pts), j + 1)
            if b - a >= 3:
                cubs = _fit_cubic_chain(pts[a:b], rads[a:b], curve_tol=0.4, width_tol=0.25)
                if cubs:
                    strokes.append(EngravingStroke("primary", pts[a:b], rads[a:b], cubs))
            i = j
        y += pitch_px
    unsorted = _pen_up_travel(strokes)
    s_strokes = _sort_strokes_tsp(strokes)
    return EngravingResult(W, H, pitch_px, s_strokes, raw_pts, unsorted, _pen_up_travel(s_strokes))


def baseline_concentric(gray: np.ndarray, pitch_px: float = 6.0) -> EngravingResult:
    """Fixed concentric circle grid width-modulation (ZebraTrace / HalftonePro baseline)."""
    H, W = gray.shape
    tone = 1.0 - gray.astype(np.float64) / 255.0
    cx, cy = W * 0.5, H * 0.5
    max_r = math.hypot(cx, cy)
    strokes: list[EngravingStroke] = []
    raw_pts = 0
    rad = pitch_px
    while rad < max_r:
        circ = 2.0 * math.pi * rad
        n = max(24, int(math.ceil(circ / max(2.0, pitch_px * 0.45))))
        ang = np.linspace(0.0, 2.0 * math.pi, n + 1)
        xs = cx + rad * np.cos(ang)
        ys = cy + rad * np.sin(ang)
        inb = (xs >= 1.0) & (xs < W - 1.0) & (ys >= 1.0) & (ys < H - 1.0)
        pts = np.stack([xs, ys], axis=-1)
        d = np.where(inb, np.clip(_sample_bilinear_arr(tone, pts), 0.0, 1.0), 0.0)
        rads = np.clip(0.5 * pitch_px * d, 0.0, 0.48 * pitch_px)
        active = inb & (rads >= max(0.12, pitch_px * 0.025))
        raw_pts += int(np.sum(inb))
        i = 0
        while i < len(pts):
            if not active[i]:
                i += 1
                continue
            j = i
            while j < len(pts) and active[j]:
                j += 1
            if j - i >= 3:
                cubs = _fit_cubic_chain(pts[i:j], rads[i:j], curve_tol=0.4, width_tol=0.25)
                if cubs:
                    strokes.append(EngravingStroke("primary", pts[i:j], rads[i:j], cubs))
            i = j
        rad += pitch_px
    unsorted = _pen_up_travel(strokes)
    s_strokes = _sort_strokes_tsp(strokes)
    return EngravingResult(W, H, pitch_px, s_strokes, raw_pts, unsorted, _pen_up_travel(s_strokes))


def baseline_uniform_flow(gray: np.ndarray, pitch_px: float = 6.0) -> EngravingResult:
    """ETF flow streamlines with uniform fixed pen width (DrawingBotV3 single-pen baseline)."""
    res = engrave_image(gray, pitch_px=pitch_px, cross_hatch=True)
    fixed_r = max(0.65, 0.14 * pitch_px)
    uni_strokes: list[EngravingStroke] = []
    for st in res.strokes:
        rads = np.full_like(st.radii, fixed_r)
        cubs = [CubicSegment(c.p0, c.p1, c.p2, c.p3, fixed_r, fixed_r) for c in st.cubics]
        uni_strokes.append(EngravingStroke(st.layer, st.points, rads, cubs))
    return EngravingResult(
        res.width, res.height, res.pitch_px, uni_strokes,
        res.raw_point_count, res.unsorted_travel_px, res.sorted_travel_px,
    )
