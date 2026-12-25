"""Hardened exact-parity exporters for burin-vec:
  1. Compact Copperplate Variable-Width Ribbon + Inkscape PowerStroke SVG (adaptive RDP)
  2. Multi-Layer TSP-Sorted Plotter / Laser SVG
  3. Workshop-Safe 3D CNC V-Carve G-Code (.nc, GRBL-compliant, 3D RDP simplification,
     multi-pass stepdown, metric G21 / imperial G20, near-touch path merging, cut-time stats)
  4. Stroke & Depth JSON (burin-vec/v1)
"""
from __future__ import annotations

import json
import math
from typing import TYPE_CHECKING
from xml.sax.saxutils import escape as _xml_escape

if TYPE_CHECKING:
    from .core import EngravingResult, EngravingStroke


def _esc_attr(val: str) -> str:
    return _xml_escape(str(val), {'"': "&quot;", "'": "&apos;"})


def _clean_pos(val: float, default: float) -> float:
    return float(val) if (math.isfinite(val) and val > 0.0) else default


def _clean_nonneg(val: float, default: float) -> float:
    return float(val) if (math.isfinite(val) and val >= 0.0) else default


def _round2_json(v: float) -> int | float:
    if not math.isfinite(v):
        return 0
    scaled = math.floor(abs(v) * 100.0 + 0.5)
    if scaled == 0:
        return 0
    signed = -scaled if v < 0.0 else scaled
    if signed % 100 == 0:
        return signed // 100
    return signed / 100.0


def _fmt(v: float) -> str:
    if not math.isfinite(v):
        return "0"
    scaled = math.floor(abs(v) * 100.0 + 0.5)
    if scaled == 0:
        return "0"
    sign = "-" if v < 0.0 else ""
    whole, frac = divmod(scaled, 100)
    if frac == 0:
        return f"{sign}{whole}"
    if frac % 10 == 0:
        return f"{sign}{whole}.{frac // 10}"
    return f"{sign}{whole}.{frac:02d}"


def _q10_int(v: float) -> int:
    if not math.isfinite(v):
        return 0
    s = math.floor(abs(v) * 10.0 + 0.5)
    return -s if v < 0.0 else s


def _fmt1_int(iv: int) -> str:
    if iv == 0:
        return "0"
    sign = "-" if iv < 0 else ""
    whole, frac = divmod(abs(iv), 10)
    return f"{sign}{whole}" if frac == 0 else f"{sign}{whole}.{frac}"


def _fmt1(v: float) -> str:
    return _fmt1_int(_q10_int(v))


def _fmt_fixed(v: float, decimals: int) -> str:
    if not math.isfinite(v):
        v = 0.0
    scale = 10 ** decimals
    scaled = math.floor(abs(v) * scale + 0.5)
    if scaled == 0:
        return "0" if decimals == 0 else f"0.{'0' * decimals}"
    sign = "-" if v < 0.0 else ""
    if decimals == 0:
        return f"{sign}{scaled}"
    whole, frac = divmod(scaled, scale)
    return f"{sign}{whole}.{frac:0{decimals}d}"


def _point_seg_dist2_2d(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx = bx - ax
    dy = by - ay
    l2 = dx * dx + dy * dy
    if l2 <= 1e-12:
        ex, ey = px - ax, py - ay
        return ex * ex + ey * ey
    t = ((px - ax) * dx + (py - ay) * dy) / l2
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    ex = px - (ax + t * dx)
    ey = py - (ay + t * dy)
    return ex * ex + ey * ey


def _q100(v: float) -> float:
    if not math.isfinite(v):
        return 0.0
    s = math.floor(abs(v) * 100.0 + 0.5)
    return (-s if v < 0.0 else s) / 100.0


def _rdp_2d(pts: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    n = len(pts)
    if n <= 2 or tol <= 0.0:
        return pts
    qpts = [(_q100(x), _q100(y)) for (x, y) in pts]
    tol2 = tol * tol
    keep = bytearray(n)
    keep[0] = 1
    keep[n - 1] = 1
    stack = [(0, n - 1)]
    while stack:
        lo, hi = stack.pop()
        if hi - lo <= 1:
            continue
        ax, ay = qpts[lo]
        bx, by = qpts[hi]
        best_i = -1
        best_d2 = tol2
        for i in range(lo + 1, hi):
            px, py = qpts[i]
            d2 = _point_seg_dist2_2d(px, py, ax, ay, bx, by)
            if d2 > best_d2 + 1e-6:
                best_d2 = d2
                best_i = i
        if best_i > 0:
            keep[best_i] = 1
            stack.append((lo, best_i))
            stack.append((best_i, hi))
    return [pts[i] for i in range(n) if keep[i]]


def _rdp_3d(pts: list[tuple[float, float, float]], tol_mm: float, z_weight: float = 2.0) -> list[tuple[float, float, float]]:
    n = len(pts)
    if n <= 2 or tol_mm <= 0.0:
        return pts
    qpts = [(_q100(x), _q100(y), _q100(z)) for (x, y, z) in pts]
    tol2 = tol_mm * tol_mm
    keep = bytearray(n)
    keep[0] = 1
    keep[n - 1] = 1
    stack = [(0, n - 1)]
    while stack:
        lo, hi = stack.pop()
        if hi - lo <= 1:
            continue
        ax, ay, az = qpts[lo]
        bx, by, bz = qpts[hi]
        azw = az * z_weight
        bzw = bz * z_weight
        dx = bx - ax
        dy = by - ay
        dz = bzw - azw
        l2 = dx * dx + dy * dy + dz * dz
        best_i = -1
        best_d2 = tol2
        for i in range(lo + 1, hi):
            px, py, pz = qpts[i]
            pzw = pz * z_weight
            if l2 <= 1e-12:
                ex, ey, ez = px - ax, py - ay, pzw - azw
                d2 = ex * ex + ey * ey + ez * ez
            else:
                t = ((px - ax) * dx + (py - ay) * dy + (pzw - azw) * dz) / l2
                if t < 0.0:
                    t = 0.0
                elif t > 1.0:
                    t = 1.0
                ex = px - (ax + t * dx)
                ey = py - (ay + t * dy)
                ez = pzw - (azw + t * dz)
                d2 = ex * ex + ey * ey + ez * ez
            if d2 > best_d2 + 1e-6:
                best_d2 = d2
                best_i = i
        if best_i > 0:
            keep[best_i] = 1
            stack.append((lo, best_i))
            stack.append((best_i, hi))
    return [pts[i] for i in range(n) if keep[i]]


def _join_svg_nums(vals: list[int]) -> str:
    """Compact SVG 1.1 number sequence: omit leading 0 on (-1,1) and space before '-' or adjacent '.'."""
    parts: list[str] = []
    prev_has_dot = False
    for k, iv in enumerate(vals):
        if iv == 0:
            s = "0"
            has_dot = False
        else:
            a = abs(iv)
            whole, frac = divmod(a, 10)
            sign = "-" if iv < 0 else ""
            if frac == 0:
                s = f"{sign}{whole}"
                has_dot = False
            elif whole == 0:
                s = f"{sign}.{frac}"
                has_dot = True
            else:
                s = f"{sign}{whole}.{frac}"
                has_dot = True
        if k > 0 and iv >= 0 and not (prev_has_dot and s.startswith(".")):
            parts.append(" " + s)
        else:
            parts.append(s)
        prev_has_dot = has_dot
    return "".join(parts)


def _stroke_centerline_d(st: EngravingStroke) -> str:
    if not st.cubics:
        pts = st.points
        if len(pts) < 2:
            return ""
        cx = _q10_int(float(pts[0, 0]))
        cy = _q10_int(float(pts[0, 1]))
        x0s, y0s = _fmt1_int(cx), _fmt1_int(cy)
        nums: list[int] = []
        for i in range(1, len(pts)):
            nx = _q10_int(float(pts[i, 0]))
            ny = _q10_int(float(pts[i, 1]))
            nums.append(nx - cx)
            nums.append(ny - cy)
            cx, cy = nx, ny
        return f"M{x0s} {y0s}l{_join_svg_nums(nums)}"
    c0 = st.cubics[0]
    cx = _q10_int(c0.p0[0])
    cy = _q10_int(c0.p0[1])
    x0s, y0s = _fmt1_int(cx), _fmt1_int(cy)
    nums = []
    for c in st.cubics:
        x1, y1 = _q10_int(c.p1[0]), _q10_int(c.p1[1])
        x2, y2 = _q10_int(c.p2[0]), _q10_int(c.p2[1])
        x3, y3 = _q10_int(c.p3[0]), _q10_int(c.p3[1])
        nums.extend((x1 - cx, y1 - cy, x2 - cx, y2 - cy, x3 - cx, y3 - cy))
        cx, cy = x3, y3
    return f"M{x0s} {y0s}c{_join_svg_nums(nums)}"


def _safe_rad(v: float) -> float:
    return float(v) if math.isfinite(v) else 0.0


def _clean_rpm(val: object, default: int = 0) -> int:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return default
    if not math.isfinite(val) or val < 0:
        return default
    return min(60000, int(val))


def _compact_offset_points(st: EngravingStroke, ws: float, tol: float = 0.16) -> str:
    """Emit sparse Inkscape PowerStroke offset_points preserving fine hairlines and endpoints."""
    n = len(st.cubics)
    vals = [max(0.05, _safe_rad(c.r0) * ws) for c in st.cubics]
    vals.append(max(0.05, _safe_rad(st.cubics[-1].r3) * ws))
    qvals = [_q10_int(v) / 10.0 for v in vals]
    keep = bytearray(n + 1)
    keep[0] = 1
    keep[n] = 1
    stack = [(0, n)]
    while stack:
        lo, hi = stack.pop()
        if hi - lo <= 1:
            continue
        v0, v1 = qvals[lo], qvals[hi]
        span = float(hi - lo)
        best_i = -1
        best_ratio = 1.0
        for i in range(lo + 1, hi):
            interp = v0 + (v1 - v0) * ((i - lo) / span)
            err = abs(qvals[i] - interp)
            eff_tol = min(tol, max(0.05, interp * 0.25))
            ratio = err / max(1e-6, eff_tol)
            if ratio > best_ratio + 1e-6:
                best_ratio = ratio
                best_i = i
        if best_i > 0:
            keep[best_i] = 1
            stack.append((lo, best_i))
            stack.append((best_i, hi))
    return "|".join(f"{i},{_fmt1(vals[i])}" for i in range(n + 1) if keep[i])


def _sample_stroke_ribbon(st: EngravingStroke, width_scale: float = 1.0, simplify_tol_px: float = 0.28) -> str:
    ws = _clean_pos(width_scale, 1.0)
    tol = _clean_nonneg(simplify_tol_px, 0.28)
    pts_list: list[tuple[float, float]] = []
    rad_list: list[float] = []
    if st.cubics:
        for si, c in enumerate(st.cubics):
            r0 = _safe_rad(c.r0)
            r3 = _safe_rad(c.r3)
            approx = (
                math.hypot(c.p1[0] - c.p0[0], c.p1[1] - c.p0[1])
                + math.hypot(c.p2[0] - c.p1[0], c.p2[1] - c.p1[1])
                + math.hypot(c.p3[0] - c.p2[0], c.p3[1] - c.p2[1])
            )
            d1 = _point_seg_dist2_2d(c.p1[0], c.p1[1], c.p0[0], c.p0[1], c.p3[0], c.p3[1])
            d2 = _point_seg_dist2_2d(c.p2[0], c.p2[1], c.p0[0], c.p0[1], c.p3[0], c.p3[1])
            dev = math.sqrt(d1 if d1 >= d2 else d2)
            dr = abs(r3 - r0) * ws
            if dev < 0.08 and dr < 0.12:
                n = 1
            else:
                n = max(2, min(16, int(math.ceil(max(approx / 4.5, dev * 2.5)))))
            for k in range(0 if si == 0 else 1, n + 1):
                t = k / n
                mt = 1.0 - t
                x = mt**3 * c.p0[0] + 3 * mt**2 * t * c.p1[0] + 3 * mt * t**2 * c.p2[0] + t**3 * c.p3[0]
                y = mt**3 * c.p0[1] + 3 * mt**2 * t * c.p1[1] + 3 * mt * t**2 * c.p2[1] + t**3 * c.p3[1]
                r = max(0.05, (mt * r0 + t * r3) * ws)
                pts_list.append((x, y))
                rad_list.append(r)
    else:
        for i in range(len(st.points)):
            pts_list.append((float(st.points[i, 0]), float(st.points[i, 1])))
            rad_list.append(max(0.05, _safe_rad(float(st.radii[i])) * ws))

    m = len(pts_list)
    if m < 2:
        return ""
    left: list[tuple[float, float]] = []
    right: list[tuple[float, float]] = []
    for i in range(m):
        a = pts_list[max(0, i - 1)]
        b = pts_list[min(m - 1, i + 1)]
        dx = b[0] - a[0]
        dy = b[1] - a[1]
        ln = math.hypot(dx, dy)
        nx, ny = (0.0, 1.0) if ln < 1e-6 else (-dy / ln, dx / ln)
        r = rad_list[i]
        x, y = pts_list[i]
        left.append((x + nx * r, y + ny * r))
        right.append((x - nx * r, y - ny * r))

    if tol > 0.0:
        left = _rdp_2d(left, tol)
        right = _rdp_2d(right, tol)

    poly = left + list(reversed(right))
    if len(poly) < 3:
        return ""
    cx = _q10_int(poly[0][0])
    cy = _q10_int(poly[0][1])
    x0s, y0s = _fmt1_int(cx), _fmt1_int(cy)
    nums: list[int] = []
    for x, y in poly[1:]:
        nx, ny = _q10_int(x), _q10_int(y)
        if nx == cx and ny == cy:
            continue
        nums.append(nx - cx)
        nums.append(ny - cy)
        cx, cy = nx, ny
    if len(nums) < 4:
        return ""
    return f"M{x0s} {y0s}l{_join_svg_nums(nums)}Z"


def export_ribbon_svg(
    res: EngravingResult,
    *,
    ink_color: str = "#111319",
    paper_color: str = "#fbf8f1",
    include_paper_bg: bool = True,
    include_inkscape_powerstroke: bool = True,
    width_scale: float = 1.0,
    simplify_tol_px: float = 0.28,
) -> str:
    """Export compact Copperplate Variable-Width Ribbon + Inkscape PowerStroke SVG."""
    ws = _clean_pos(width_scale, 1.0)
    tol = _clean_nonneg(simplify_tol_px, 0.28)
    safe_ink = _esc_attr(ink_color)
    safe_paper = _esc_attr(paper_color)
    defs_lines: list[str] = []
    layers: dict[str, list[str]] = {"primary": [], "crosshatch": []}

    for idx, st in enumerate(res.strokes):
        d_rib = _sample_stroke_ribbon(st, width_scale=ws, simplify_tol_px=tol)
        if not d_rib:
            continue
        bucket = layers.setdefault(st.layer, [])
        is_tiny_dot = (
            len(st.cubics) == 1
            and math.hypot(st.cubics[0].p3[0] - st.cubics[0].p0[0], st.cubics[0].p3[1] - st.cubics[0].p0[1]) < 14.0
        )
        if include_inkscape_powerstroke and st.cubics and not is_tiny_dot:
            orig_d = _stroke_centerline_d(st)
            op_str = _compact_offset_points(st, ws, 0.16)
            pe_id = f"p{idx}"
            defs_lines.append(
                f'<inkscape:path-effect id="{pe_id}" effect="powerstroke" is_visible="true" '
                f'lpeversion="1.3" offset_points="{op_str}" start_linecap_type="zerowidth" '
                f'end_linecap_type="zerowidth" linejoin_type="round" interpolator_type="CubicBezierJohan"/>'
            )
            bucket.append(
                f'<path d="{d_rib}" inkscape:path-effect="#{pe_id}" inkscape:original-d="{orig_d}"/>'
            )
        else:
            bucket.append(f'<path d="{d_rib}"/>')

    ns = (
        'xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"'
        if include_inkscape_powerstroke
        else 'xmlns="http://www.w3.org/2000/svg"'
    )
    out = [f'<svg {ns} viewBox="0 0 {res.width} {res.height}" width="{res.width}" height="{res.height}">']
    if defs_lines:
        out.append("  <defs>")
        out.extend(defs_lines)
        out.append("  </defs>")
    if include_paper_bg:
        out.append(f'  <rect width="100%" height="100%" fill="{safe_paper}" />')
    ordered_layers = ["primary", "crosshatch"] + [k for k in layers if k not in ("primary", "crosshatch")]
    for lname in ordered_layers:
        if layers.get(lname):
            out.append(f'  <g id="{_esc_attr(lname)}" fill="{safe_ink}" fill-rule="nonzero" stroke="none">')
            out.extend(layers[lname])
            out.append("  </g>")
    out.append("</svg>")
    return "\n".join(out) + "\n"


def export_plotter_svg(
    res: EngravingResult,
    *,
    primary_color: str = "#111319",
    cross_color: str = "#1d4ed8",
    pen_width_px: float = 1.0,
) -> str:
    """Export TSP-sorted multi-layer single-stroke cubic Bézier SVG for AxiDraw/vpype/LightBurn."""
    pw = _clean_pos(pen_width_px, 1.0)
    col_map = {"primary": _esc_attr(primary_color), "crosshatch": _esc_attr(cross_color)}
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {res.width} {res.height}" width="{res.width}" height="{res.height}">'
    ]
    extra_layers: list[str] = []
    for s in res.strokes:
        if s.layer not in ("primary", "crosshatch") and s.layer not in extra_layers:
            extra_layers.append(s.layer)
    for lname in ["primary", "crosshatch"] + extra_layers:
        sub = [s for s in res.strokes if s.layer == lname]
        if not sub:
            continue
        stroke_col = col_map.get(lname, col_map["primary"])
        out.append(
            f'  <g id="{_esc_attr(lname)}" fill="none" stroke="{stroke_col}" stroke-width="{_fmt(pw)}" '
            'stroke-linecap="round" stroke-linejoin="round">'
        )
        for st in sub:
            d = _stroke_centerline_d(st)
            if d:
                out.append(f'    <path d="{d}" />')
        out.append("  </g>")
    out.append("</svg>")
    return "\n".join(out) + "\n"


def _stroke_points_finite(st: EngravingStroke) -> bool:
    if st.cubics:
        for c in st.cubics:
            if not (
                math.isfinite(c.p0[0]) and math.isfinite(c.p0[1])
                and math.isfinite(c.p1[0]) and math.isfinite(c.p1[1])
                and math.isfinite(c.p2[0]) and math.isfinite(c.p2[1])
                and math.isfinite(c.p3[0]) and math.isfinite(c.p3[1])
            ):
                return False
        return True
    if len(st.points) < 2:
        return False
    for pt in st.points:
        if not (math.isfinite(float(pt[0])) and math.isfinite(float(pt[1]))):
            return False
    return True


def _build_vcarve_passes(
    res: EngravingResult,
    *,
    width_mm: float,
    vbit_angle_deg: float,
    max_depth_mm: float,
    stepdown_mm: float,
    width_scale: float,
    simplify_tol_mm: float,
    merge_gap_mm: float,
) -> tuple[float, float, list[list[tuple[float, float, float]]], float]:
    px_to_mm = width_mm / max(1.0, float(res.width))
    h_mm = float(res.height) * px_to_mm
    tan_half = math.tan(math.radians(vbit_angle_deg * 0.5))
    ws = _clean_pos(width_scale, 1.0)
    eff_step = max(0.05, stepdown_mm) if stepdown_mm > 0.0 else 0.0

    simplified: list[list[tuple[float, float, float]]] = []
    for st in res.strokes:
        if not _stroke_points_finite(st):
            continue
        raw_pts: list[tuple[float, float, float]] = []
        if st.cubics:
            for si, c in enumerate(st.cubics):
                r0 = _safe_rad(c.r0)
                r3 = _safe_rad(c.r3)
                approx = (
                    math.hypot(c.p1[0] - c.p0[0], c.p1[1] - c.p0[1])
                    + math.hypot(c.p2[0] - c.p1[0], c.p2[1] - c.p1[1])
                    + math.hypot(c.p3[0] - c.p2[0], c.p3[1] - c.p2[1])
                )
                d1 = _point_seg_dist2_2d(c.p1[0], c.p1[1], c.p0[0], c.p0[1], c.p3[0], c.p3[1])
                d2 = _point_seg_dist2_2d(c.p2[0], c.p2[1], c.p0[0], c.p0[1], c.p3[0], c.p3[1])
                dev = math.sqrt(d1 if d1 >= d2 else d2)
                if dev < 0.08:
                    n = 1
                else:
                    n = max(2, min(16, int(math.ceil(max(approx / 4.5, dev * 2.5)))))
                ts: list[float] = [k / n for k in range(0 if si == 0 else 1, n + 1)]
                if n == 1:
                    d0_raw = (max(0.0, r0 * ws) * px_to_mm) / tan_half
                    d3_raw = (max(0.0, r3 * ws) * px_to_mm) / tan_half
                    if (d0_raw > max_depth_mm) != (d3_raw > max_depth_mm) and abs(d3_raw - d0_raw) > 1e-9:
                        t_c = (max_depth_mm - d0_raw) / (d3_raw - d0_raw)
                        if 1e-4 < t_c < 1.0 - 1e-4:
                            ts.insert(-1, t_c)
                for t in ts:
                    mt = 1.0 - t
                    x_px = mt**3 * c.p0[0] + 3 * mt**2 * t * c.p1[0] + 3 * mt * t**2 * c.p2[0] + t**3 * c.p3[0]
                    y_px = mt**3 * c.p0[1] + 3 * mt**2 * t * c.p1[1] + 3 * mt * t**2 * c.p2[1] + t**3 * c.p3[1]
                    r_px = max(0.0, (mt * r0 + t * r3) * ws)
                    x = x_px * px_to_mm
                    y = h_mm - y_px * px_to_mm
                    d = min(max_depth_mm, (r_px * px_to_mm) / tan_half)
                    raw_pts.append((x, y, -d))
        else:
            m = len(st.points)
            if m < 2:
                continue
            for i in range(m):
                x = float(st.points[i, 0]) * px_to_mm
                y = h_mm - float(st.points[i, 1]) * px_to_mm
                d = min(max_depth_mm, (max(0.0, _safe_rad(float(st.radii[i]))) * ws * px_to_mm) / tan_half)
                raw_pts.append((x, y, -d))
        if len(raw_pts) < 2:
            continue
        simp = _rdp_3d(raw_pts, simplify_tol_mm, 2.0) if simplify_tol_mm > 0.0 else raw_pts
        if len(simp) >= 2:
            simplified.append(simp)

    # Expand multi-pass stepdown (bounded <= 64 passes, stepdown >= 0.05 mm to prevent DoS/OOM)
    passes: list[list[tuple[float, float, float]]] = []
    for seg in simplified:
        seg_max_d = max(-pt[2] for pt in seg)
        if eff_step > 0.0 and seg_max_d > eff_step + 1e-6:
            n_pass = min(64, max(1, int(math.ceil((seg_max_d - 1e-6) / eff_step))))
            for p_idx in range(1, n_pass + 1):
                cap = min(max_depth_mm, p_idx * eff_step) if p_idx < n_pass else max_depth_mm
                passes.append([(x, y, z if z >= -cap else -cap) for (x, y, z) in seg])
        else:
            passes.append(seg)

    # Workshop-safe pass merge: only join passes that virtually touch (<= 0.01 mm) OR stay at surface (z >= -0.05 mm)
    if merge_gap_mm > 0.0 and len(passes) >= 2:
        mg2 = merge_gap_mm * merge_gap_mm
        merged: list[list[tuple[float, float, float]]] = [list(passes[0])]
        for seg in passes[1:]:
            prev = merged[-1]
            dx = seg[0][0] - prev[-1][0]
            dy = seg[0][1] - prev[-1][1]
            dz = abs(seg[0][2] - prev[-1][2])
            d2 = dx * dx + dy * dy
            surface_safe = (prev[-1][2] >= -0.05 and seg[0][2] >= -0.05)
            if dz <= 0.02 and (d2 <= 1e-4 or (surface_safe and d2 <= mg2)):
                prev.extend(seg[1:] if d2 <= 1e-8 else seg)
            else:
                merged.append(list(seg))
        passes = merged

    max_actual_depth = 0.0
    for seg in passes:
        for _, _, z in seg:
            if -z > max_actual_depth:
                max_actual_depth = -z

    return width_mm, h_mm, passes, max_actual_depth


def estimate_vcarve_stats(
    res: EngravingResult,
    *,
    width_mm: float = 150.0,
    vbit_angle_deg: float = 60.0,
    max_depth_mm: float = 2.0,
    stepdown_mm: float = 0.0,
    safe_z_mm: float = 5.0,
    feed_mm_min: float = 900.0,
    plunge_mm_min: float = 300.0,
    width_scale: float = 1.0,
    simplify_tol_mm: float = 0.03,
    merge_gap_mm: float = 0.15,
    rapid_mm_min: float = 3000.0,
) -> dict[str, float | int | str]:
    """Compute physical plate dimensions, deepest cut, pass count, travel distances, and machining time."""
    w_mm = _clean_pos(width_mm, 150.0)
    ang_deg = max(15.0, min(150.0, _clean_pos(vbit_angle_deg, 60.0)))
    max_d = _clean_pos(max_depth_mm, 2.0)
    stepdown = _clean_nonneg(stepdown_mm, 0.0)
    safe_z = _clean_pos(safe_z_mm, 5.0)
    feed = max(1.0, _clean_pos(feed_mm_min, 900.0))
    plunge = max(1.0, _clean_pos(plunge_mm_min, 300.0))
    ws = _clean_pos(width_scale, 1.0)
    tol = _clean_nonneg(simplify_tol_mm, 0.03)
    mgap = _clean_nonneg(merge_gap_mm, 0.15)
    rapid = _clean_pos(rapid_mm_min, 3000.0)

    w_out, h_out, passes, max_actual = _build_vcarve_passes(
        res,
        width_mm=w_mm,
        vbit_angle_deg=ang_deg,
        max_depth_mm=max_d,
        stepdown_mm=stepdown,
        width_scale=ws,
        simplify_tol_mm=tol,
        merge_gap_mm=mgap,
    )

    cut_dist = 0.0
    plunge_dist = 0.0
    rapid_dist = 0.0
    simp_pts = 0
    cx, cy = 0.0, 0.0

    for seg in passes:
        simp_pts += len(seg)
        x0, y0, z0 = seg[0]
        rapid_dist += math.hypot(x0 - cx, y0 - cy)
        plunge_dist += abs(safe_z - z0)
        px, py, pz = x0, y0, z0
        for x, y, z in seg[1:]:
            cut_dist += math.sqrt((x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2)
            px, py, pz = x, y, z
        rapid_dist += abs(safe_z - pz)
        cx, cy = px, py
    if passes:
        rapid_dist += math.hypot(cx, cy)

    est_min = (cut_dist / feed) + (plunge_dist / plunge) + (rapid_dist / rapid)
    pitch_mm = (res.pitch_px / max(1.0, float(res.width))) * w_mm
    tan_half = math.tan(math.radians(ang_deg * 0.5))
    max_groove_w = 2.0 * max_actual * tan_half
    min_ridge = max(0.0, pitch_mm - max_groove_w)
    if not passes:
        tearout_risk = "none"
    elif min_ridge < 0.35:
        tearout_risk = "high"
    elif min_ridge < 0.65:
        tearout_risk = "caution"
    else:
        tearout_risk = "none"

    return {
        "width_mm": round(w_out, 2),
        "height_mm": round(h_out, 2),
        "max_actual_depth_mm": round(max_actual, 3),
        "pitch_mm": round(pitch_mm, 3),
        "max_groove_width_mm": round(max_groove_w, 3),
        "min_ridge_mm": round(min_ridge, 3),
        "tearout_risk": tearout_risk,
        "pass_count": len(passes),
        "stroke_count": len(res.strokes),
        "simplified_points": simp_pts,
        "cut_dist_mm": round(cut_dist, 1),
        "plunge_dist_mm": round(plunge_dist, 1),
        "rapid_dist_mm": round(rapid_dist, 1),
        "est_minutes": round(est_min, 2),
    }


_CONTROLLER_EXTS = {
    "grbl": ".nc",
    "linuxcnc": ".ngc",
    "mach3": ".tap",
    "shopbot": ".sbp",
}


def _normalize_controller(controller: str | None) -> str:
    c = str("grbl" if controller is None else controller).strip().lower()
    if c not in _CONTROLLER_EXTS:
        raise ValueError(f"Unsupported CNC controller {controller!r}; expected one of {tuple(_CONTROLLER_EXTS)}")
    return c


def get_controller_extension(controller: str | None = "grbl") -> str:
    return _CONTROLLER_EXTS[_normalize_controller(controller)]


def export_vcarve_gcode(
    res: EngravingResult,
    *,
    width_mm: float = 150.0,
    vbit_angle_deg: float = 60.0,
    max_depth_mm: float = 2.0,
    stepdown_mm: float = 0.0,
    safe_z_mm: float = 5.0,
    feed_mm_min: float = 900.0,
    plunge_mm_min: float = 300.0,
    spindle_rpm: int = 12000,
    units: str = "mm",
    controller: str = "grbl",
    width_scale: float = 1.0,
    simplify_tol_mm: float = 0.03,
    merge_gap_mm: float = 0.15,
    rapid_mm_min: float = 3000.0,
) -> str:
    """Export workshop-safe 3D CNC V-Bit engraving toolpath (GRBL, LinuxCNC, Mach3/Mach4, ShopBot OpenSBP):
    z(s) = -min(max_depth_mm, r_mm(s) / tan(vbit_angle / 2)), with 3D RDP toolpath simplification,
    multi-pass stepdown, metric (G21) or imperial (G20) units, and modal coordinate compaction.
    """
    u_norm = str(units).strip().lower()
    if u_norm not in ("mm", "in"):
        raise ValueError(f"Unsupported G-Code units {units!r}; expected 'mm' or 'in'")
    ctrl = _normalize_controller(controller)

    w_mm = _clean_pos(width_mm, 150.0)
    ang_deg = max(15.0, min(150.0, _clean_pos(vbit_angle_deg, 60.0)))
    max_d = _clean_pos(max_depth_mm, 2.0)
    stepdown = max(0.05, _clean_nonneg(stepdown_mm, 0.0)) if _clean_nonneg(stepdown_mm, 0.0) > 0.0 else 0.0
    safe_z = _clean_pos(safe_z_mm, 5.0)
    feed = max(1.0, _clean_pos(feed_mm_min, 900.0))
    plunge = max(1.0, _clean_pos(plunge_mm_min, 300.0))
    rapid = max(10.0, _clean_pos(rapid_mm_min, 3000.0))
    rpm = _clean_rpm(spindle_rpm, 0)
    ws = _clean_pos(width_scale, 1.0)
    tol = _clean_nonneg(simplify_tol_mm, 0.03)
    mgap = _clean_nonneg(merge_gap_mm, 0.15)
    use_in = u_norm == "in"
    scale = (1.0 / 25.4) if use_in else 1.0
    dec = 4 if use_in else 2
    u_lbl = "in" if use_in else "mm"
    f_dec = 2 if use_in else 0

    w_out, h_out, passes, max_actual = _build_vcarve_passes(
        res,
        width_mm=w_mm,
        vbit_angle_deg=ang_deg,
        max_depth_mm=max_d,
        stepdown_mm=stepdown,
        width_scale=ws,
        simplify_tol_mm=tol,
        merge_gap_mm=mgap,
    )

    step_lbl = f" | Stepdown: {_fmt_fixed(stepdown * scale, dec)} {u_lbl}" if stepdown > 0.0 else ""
    plate_meta = (
        f"Plate: {_fmt_fixed(w_out * scale, 2)} x {_fmt_fixed(h_out * scale, 2)} {u_lbl} | "
        f"V-bit: {_fmt_fixed(ang_deg, 1)} deg | Max depth: {_fmt_fixed(max_d * scale, dec)} {u_lbl} "
        f"[actual {_fmt_fixed(max_actual * scale, dec)} {u_lbl}]{step_lbl}"
    )
    spin_on = rpm > 0 and len(passes) > 0
    safe_s = _fmt_fixed(safe_z * scale, dec)

    if ctrl == "shopbot":
        if not passes:
            return "\n".join([
                "' burin-vec 3D V-Carve Toolpath (ShopBot OpenSBP)",
                f"' {plate_meta}",
                "' No cuts generated",
                "END",
            ]) + "\n"
        s_dec = 3 if use_in else 2
        xy_sec = max(0.001 if use_in else 0.01, (feed * scale) / 60.0)
        z_sec = max(0.001 if use_in else 0.01, (plunge * scale) / 60.0)
        jog_xy = max(0.01, (rapid * scale) / 60.0)
        jog_z = max(0.01, (rapid * 0.5 * scale) / 60.0)
        unit_guard = "IF %(25)=1 THEN GOTO UNIT_ERR" if use_in else "IF %(25)=0 THEN GOTO UNIT_ERR"
        lines = [
            "' burin-vec 3D V-Carve Toolpath (ShopBot OpenSBP)",
            f"' {plate_meta}",
            f"' Units: {u_lbl} (enforced at runtime via %(25) guard)",
            "' Notice: CSG-simulated toolpath - verify work zero and air-cut or scrap-test first",
            "SA",
            unit_guard,
            f"MS,{_fmt_fixed(xy_sec, s_dec)},{_fmt_fixed(z_sec, s_dec)}",
            f"JS,{_fmt_fixed(jog_xy, s_dec)},{_fmt_fixed(jog_z, s_dec)}",
            f"JZ,{safe_s}",
        ]
        if spin_on:
            lines.extend([
                "' Replace SO,1,1 with C6 if using ShopBot VFD/dust-interlock spindle macro",
                f"TR,{rpm}",
                "SO,1,1",
                "PAUSE 4",
            ])
        for seg in passes:
            x0s = _fmt_fixed(seg[0][0] * scale, dec)
            y0s = _fmt_fixed(seg[0][1] * scale, dec)
            z0s = _fmt_fixed(seg[0][2] * scale, dec)
            lines.append(f"J2,{x0s},{y0s}")
            lines.append(f"MZ,{z0s}")
            lx, ly, lz = x0s, y0s, z0s
            for x, y, z in seg[1:]:
                xs = _fmt_fixed(x * scale, dec)
                ys = _fmt_fixed(y * scale, dec)
                zs = _fmt_fixed(z * scale, dec)
                if xs != lx or ys != ly or zs != lz:
                    lines.append(f"M3,{xs},{ys},{zs}")
                    lx, ly, lz = xs, ys, zs
            lines.append(f"JZ,{safe_s}")
        if spin_on:
            lines.append("SO,1,0")
        lines.extend([
            f"J2,{_fmt_fixed(0.0, dec)},{_fmt_fixed(0.0, dec)}",
            "END",
            "UNIT_ERR:",
            f"' ERROR: ShopBot control units do not match {u_lbl} toolpath. Switch units before running.",
            "PAUSE",
            "END",
        ])
        return "\n".join(lines) + "\n"

    end_code = "M30" if ctrl == "mach3" else "M2"
    if not passes:
        hdr = (
            "(burin-vec 3D V-Carve Engraving G-Code - LinuxCNC)" if ctrl == "linuxcnc"
            else "(burin-vec 3D V-Carve Engraving G-Code - Mach3/Mach4)" if ctrl == "mach3"
            else "(burin-vec 3D V-Carve Engraving G-Code)"
        )
        return "\n".join([
            hdr,
            f"({plate_meta})",
            "(No cuts generated)",
            "G20" if use_in else "G21",
            "G90",
            "G94",
            end_code,
        ]) + "\n"

    if ctrl == "linuxcnc":
        g64_tol = "0.001" if use_in else "0.025"
        lines = [
            "(burin-vec 3D V-Carve Engraving G-Code - LinuxCNC)",
            f"({plate_meta})",
            "(Notice: CSG-simulated toolpath - verify work zero and air-cut or scrap-test first)",
            "G20" if use_in else "G21",
            "G90",
            "G17",
            "G94",
            "G40",
            "G49",
            "G80",
            "G54",
            f"G64 P{g64_tol}",
            f"G0 Z{safe_s}",
        ]
        if spin_on:
            lines.extend([f"M3 S{rpm}", "G4 P2.0"])
    elif ctrl == "mach3":
        lines = [
            "(burin-vec 3D V-Carve Engraving G-Code - Mach3/Mach4)",
            f"({plate_meta})",
            "(Notice: CSG-simulated toolpath - verify work zero and air-cut or scrap-test first)",
            "G20" if use_in else "G21",
            "G90",
            "G17",
            "G94",
            "G40",
            "G49",
            "G80",
            "G54",
            "G64",
            f"G0 Z{safe_s}",
        ]
        if spin_on:
            lines.extend([
                f"M3 S{rpm}",
                "(Spindle spin-up dwell 2s - verify Mach3 G04 Dwell in Seconds mode)",
                "G4 P2.0",
            ])
    else:
        lines = [
            "(burin-vec 3D V-Carve Engraving G-Code)",
            f"({plate_meta})",
            "(Notice: CSG-simulated toolpath - verify work zero and air-cut or scrap-test first)",
            "G20" if use_in else "G21",
            "G90",
            "G17",
            "G94",
            "G54",
            f"G0 Z{safe_s}",
        ]
        if spin_on:
            lines.extend([f"M3 S{rpm}", "G4 P1.0"])

    plunge_s = _fmt_fixed(plunge * scale, f_dec)
    feed_s = _fmt_fixed(feed * scale, f_dec)

    for seg in passes:
        x0s = _fmt_fixed(seg[0][0] * scale, dec)
        y0s = _fmt_fixed(seg[0][1] * scale, dec)
        z0s = _fmt_fixed(seg[0][2] * scale, dec)
        lines.append(f"G0 X{x0s} Y{y0s}")
        lines.append(f"G1 Z{z0s} F{plunge_s}")
        lx, ly, lz = x0s, y0s, z0s
        need_feed = True
        for x, y, z in seg[1:]:
            xs = _fmt_fixed(x * scale, dec)
            ys = _fmt_fixed(y * scale, dec)
            zs = _fmt_fixed(z * scale, dec)
            parts = []
            if xs != lx:
                parts.append(f"X{xs}")
                lx = xs
            if ys != ly:
                parts.append(f"Y{ys}")
                ly = ys
            if zs != lz:
                parts.append(f"Z{zs}")
                lz = zs
            if parts:
                if need_feed:
                    parts.append(f"F{feed_s}")
                    need_feed = False
                lines.append("G1 " + " ".join(parts))
        lines.append(f"G0 Z{safe_s}")

    if spin_on:
        lines.append("M5")
    lines.extend([f"G0 X{_fmt_fixed(0.0, dec)} Y{_fmt_fixed(0.0, dec)}", end_code])
    return "\n".join(lines) + "\n"


def export_stroke_json(res: EngravingResult, *, width_scale: float = 1.0) -> str:
    ws = _clean_pos(width_scale, 1.0)
    payload = {
        "schema": "burin-vec/v1",
        "width": res.width,
        "height": res.height,
        "pitch_px": _round2_json(res.pitch_px),
        "stroke_count": len(res.strokes),
        "strokes": [
            {
                "id": idx,
                "layer": st.layer,
                "cubics": [
                    {
                        "p0": [_round2_json(c.p0[0]), _round2_json(c.p0[1])],
                        "p1": [_round2_json(c.p1[0]), _round2_json(c.p1[1])],
                        "p2": [_round2_json(c.p2[0]), _round2_json(c.p2[1])],
                        "p3": [_round2_json(c.p3[0]), _round2_json(c.p3[1])],
                        "w0": _round2_json(max(0.05, _safe_rad(c.r0) * ws) * 2.0),
                        "w3": _round2_json(max(0.05, _safe_rad(c.r3) * ws) * 2.0),
                    }
                    for c in st.cubics
                ],
            }
            for idx, st in enumerate(res.strokes)
        ],
    }
    return json.dumps(payload, indent=2) + "\n"
