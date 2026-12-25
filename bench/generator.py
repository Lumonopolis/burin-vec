"""Programmatic 8-case analytical photometric & orientation ground-truth suite for burin-vec.

Generates continuous-tone images with exact analytical surface luminance L(x, y) and analytical
contour/isophote tangent fields (tx_gt, ty_gt, edge_mask) so orientation coherence |cos(dtheta)|
and photometric tone fidelity (multi-scale blurred RMSE & SSIM) are measured with zero ambiguity!
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass
class EngravingCase:
    name: str
    width: int
    height: int
    gray: np.ndarray               # (H, W) uint8 (0=black, 255=white)
    gt_tx: np.ndarray              # (H, W) float32 analytical unit contour tangent x
    gt_ty: np.ndarray              # (H, W) float32 analytical unit contour tangent y
    edge_mask: np.ndarray          # (H, W) bool where strong analytical contour orientation exists
    pitch_px: float = 6.0


def _grad_tangent(lum: np.ndarray, grad_thr: float = 0.015) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Compute exact analytical isophote tangent perpendicular to finite-diff gradient of noiseless lum."""
    gy, gx = np.gradient(lum.astype(np.float64))
    mag = np.hypot(gx, gy)
    safe = np.where(mag > 1e-8, mag, 1.0)
    tx = (-gy / safe).astype(np.float32)
    ty = (gx / safe).astype(np.float32)
    mask = mag >= grad_thr
    return tx, ty, mask


def _to_u8(lum: np.ndarray) -> np.ndarray:
    return np.clip(np.round(lum * 255.0), 0, 255).astype(np.uint8)


def build_benchmark_suite() -> list[EngravingCase]:
    cases: list[EngravingCase] = []
    W, H = 640, 480
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)

    # 1. Linear tone wedge ramp (tests exact photometric linearity & shadow cross-hatch seam!)
    lum1 = 0.96 - 0.90 * (xx / (W - 1))
    # Subtle curved contour wave so orientation is well-defined vertically
    tx1 = np.zeros((H, W), dtype=np.float32)
    ty1 = np.ones((H, W), dtype=np.float32)
    mask1 = np.ones((H, W), dtype=bool)
    mask1[:, :20] = False
    mask1[:, -20:] = False
    cases.append(EngravingCase("01_linear_wedge_ramp", W, H, _to_u8(lum1), tx1, ty1, mask1, pitch_px=6.0))

    # 2. 3D Lambertian lit sphere + specular highlight + soft cast shadow
    cx, cy, R = W * 0.48, H * 0.46, 175.0
    dx, dy = (xx - cx) / R, (yy - cy) / R
    r2 = dx * dx + dy * dy
    lum2 = np.full((H, W), 0.95, dtype=np.float64)
    # Soft cast shadow ellipse on studio floor
    sh = ((xx - (cx + 85.0)) / 185.0) ** 2 + ((yy - (cy + 145.0)) / 52.0) ** 2
    lum2 = np.minimum(lum2, 0.30 + 0.65 * np.clip((sh - 0.35) / 0.75, 0.0, 1.0))
    inside = r2 < 1.0
    nz = np.sqrt(np.maximum(0.0, 1.0 - r2))
    # Key light from upper-left (-0.52, -0.58, 0.63) + soft rim light
    lx, ly, lz = -0.52, -0.58, 0.627
    ndotl = np.maximum(0.0, dx * lx + dy * ly + nz * lz)
    hx, hy, hz = lx, ly, lz + 1.0
    hn = math.hypot(hx, hy, hz)
    spec = np.maximum(0.0, (dx * hx + dy * hy + nz * hz) / hn) ** 22.0
    rim = np.maximum(0.0, 1.0 - nz) ** 2.4 * np.maximum(0.0, dx * 0.7 + dy * 0.2) * 0.22
    sph = np.clip(0.07 + 0.80 * ndotl + 0.38 * spec + rim, 0.04, 0.99)
    # Soft anti-aliased sphere limb
    edge_alpha = np.clip((1.0 - np.sqrt(r2)) * R / 1.5, 0.0, 1.0)
    lum2 = lum2 * (1.0 - edge_alpha) + sph * edge_alpha
    tx2, ty2, m2 = _grad_tangent(lum2, grad_thr=0.004)
    cases.append(EngravingCase("02_lit_sphere_3d", W, H, _to_u8(lum2), tx2, ty2, m2, pitch_px=6.0))

    # 3. Sinuous shaded drapery waves (tests ETF curvature adherence vs rigid lines!)
    phase = 0.022 * xx + 1.45 * np.sin(0.011 * yy + 0.4) + 0.6 * np.cos(0.006 * xx - 0.008 * yy)
    lum3 = np.clip(0.48 + 0.42 * np.sin(phase) + 0.08 * np.cos(2.0 * phase), 0.05, 0.96)
    tx3, ty3, m3 = _grad_tangent(lum3, grad_thr=0.005)
    cases.append(EngravingCase("03_curved_drapery_waves", W, H, _to_u8(lum3), tx3, ty3, m3, pitch_px=6.0))

    # 4. High-contrast sculptural portrait bust relief (cheeks, brow, nose bridge, eyes, chin)
    lum4 = np.full((H, W), 0.93, dtype=np.float64)
    # Head oval + neck cylinder
    hx0, hy0 = W * 0.5, H * 0.44
    nx_h = (xx - hx0) / 138.0
    ny_h = (yy - hy0) / 172.0
    hr2 = nx_h * nx_h + ny_h * ny_h
    neck_mask = (np.abs(xx - hx0) < 62.0) & (yy > hy0 + 115.0)
    neck_sh = 0.18 + 0.65 * np.clip(0.55 - 0.55 * ((xx - hx0) / 62.0), 0.0, 1.0)
    lum4 = np.where(neck_mask, neck_sh, lum4)
    # Head 3D ellipsoid shading + directional studio light
    hz_h = np.sqrt(np.maximum(0.0, 1.0 - hr2))
    face = 0.10 + 0.78 * np.maximum(0.0, -0.45 * nx_h - 0.35 * ny_h + 0.82 * hz_h)
    # Sculpted nose ridge + eye sockets + brows + lips
    nose = 0.22 * np.exp(-((xx - hx0) / 16.0) ** 2 - ((yy - (hy0 + 8)) / 52.0) ** 2)
    nose_sh = -0.32 * np.exp(-((xx - (hx0 + 20)) / 18.0) ** 2 - ((yy - (hy0 + 18)) / 42.0) ** 2)
    l_eye = -0.58 * np.exp(-((xx - (hx0 - 48)) / 22.0) ** 2 - ((yy - (hy0 - 22)) / 11.0) ** 2)
    r_eye = -0.58 * np.exp(-((xx - (hx0 + 48)) / 22.0) ** 2 - ((yy - (hy0 - 22)) / 11.0) ** 2)
    l_brow = -0.48 * np.exp(-((xx - (hx0 - 50)) / 32.0) ** 2 - ((yy - (hy0 - 46) + 0.01 * (xx - (hx0 - 50)) ** 2) / 6.0) ** 2)
    r_brow = -0.48 * np.exp(-((xx - (hx0 + 50)) / 32.0) ** 2 - ((yy - (hy0 - 46) + 0.01 * (xx - (hx0 + 50)) ** 2) / 6.0) ** 2)
    mouth = -0.45 * np.exp(-((xx - hx0) / 36.0) ** 2 - ((yy - (hy0 + 78)) / 8.0) ** 2)
    face_full = np.clip(face + nose + nose_sh + l_eye + r_eye + l_brow + r_brow + mouth, 0.04, 0.98)
    head_a = np.clip((1.0 - np.sqrt(hr2)) * 90.0, 0.0, 1.0)
    lum4 = lum4 * (1.0 - head_a) + face_full * head_a
    tx4, ty4, m4 = _grad_tangent(lum4, grad_thr=0.005)
    cases.append(EngravingCase("04_portrait_bust_relief", W, H, _to_u8(lum4), tx4, ty4, m4, pitch_px=5.5))

    # 5. Geometric curved ribbons & sharp tonal steps (anti-Moiré & edge crispness)
    r5 = np.hypot(xx - W * 0.5, yy - H * 0.5)
    ang5 = np.arctan2(yy - H * 0.5, xx - W * 0.5)
    lum5 = np.full((H, W), 0.92, dtype=np.float64)
    for r_in, r_out, val in [(45, 95, 0.18), (115, 165, 0.45), (185, 225, 0.25)]:
        band = np.clip((r5 - r_in) * 0.7, 0.0, 1.0) * np.clip((r_out - r5) * 0.7, 0.0, 1.0)
        mod = val + 0.22 * np.sin(ang5 * 2.0 + 0.7)
        lum5 = lum5 * (1.0 - band) + np.clip(mod, 0.08, 0.85) * band
    tx5, ty5, m5 = _grad_tangent(lum5, grad_thr=0.008)
    cases.append(EngravingCase("05_geometric_arcs_checker", W, H, _to_u8(lum5), tx5, ty5, m5, pitch_px=6.0))

    # 6. Classical stone architectural dome & colonnade arches
    lum6 = np.clip(0.88 - 0.18 * (yy / H), 0.5, 0.94)
    # Hemispherical dome at top
    dx6 = (xx - W * 0.5) / 185.0
    dy6 = (yy - 220.0) / 155.0
    dome = (dx6 * dx6 + dy6 * dy6 < 1.0) & (yy <= 220.0)
    dz6 = np.sqrt(np.maximum(0.0, 1.0 - dx6 * dx6 - dy6 * dy6))
    dome_l = np.clip(0.15 + 0.72 * np.maximum(0.0, -0.55 * dx6 - 0.45 * dy6 + 0.70 * dz6), 0.08, 0.95)
    lum6 = np.where(dome, dome_l, lum6)
    # Entablature & shadowed arch openings
    entab = (yy >= 216.0) & (yy <= 252.0) & (np.abs(xx - W * 0.5) < 220.0)
    lum6 = np.where(entab, 0.35 + 0.25 * ((yy - 216.0) / 36.0), lum6)
    wall = (yy > 252.0) & (yy < 455.0) & (np.abs(xx - W * 0.5) < 210.0)
    lum6 = np.where(wall, 0.74 - 0.14 * ((xx - (W * 0.5 - 210.0)) / 420.0), lum6)
    for ax in (W * 0.5 - 125.0, W * 0.5, W * 0.5 + 125.0):
        arch = ((np.abs(xx - ax) < 38.0) & (yy >= 315.0) & (yy < 455.0)) | (
            ((xx - ax) ** 2 + (yy - 315.0) ** 2 < 38.0 ** 2) & (yy <= 315.0)
        )
        lum6 = np.where(arch, 0.12 + 0.08 * ((xx - ax + 38.0) / 76.0), lum6)
    tx6, ty6, m6 = _grad_tangent(lum6, grad_thr=0.008)
    cases.append(EngravingCase("06_architectural_arches", W, H, _to_u8(lum6), tx6, ty6, m6, pitch_px=6.0))

    # 7. Botanical leaf with curved midrib & radiating lateral veins
    lum7 = np.full((H, W), 0.95, dtype=np.float64)
    u7 = (xx - W * 0.5) / 215.0
    v7 = (yy - H * 0.5) / 145.0 - 0.18 * np.sin(u7 * 2.1)
    leaf_w = np.sqrt(np.maximum(0.0, 1.0 - u7 * u7)) * (0.95 - 0.25 * u7)
    inside7 = (np.abs(u7) < 0.98) & (np.abs(v7) < leaf_w)
    side = np.abs(v7) / np.maximum(0.05, leaf_w)
    veins = 0.14 * np.sin((u7 * 14.0 - np.abs(v7) * 9.0) * math.pi * 0.45) ** 2
    leaf_l = np.clip(0.22 + 0.55 * (1.0 - side ** 1.4) + 0.16 * (v7 < 0) - veins, 0.08, 0.92)
    lum7 = np.where(inside7, leaf_l, lum7)
    tx7, ty7, m7 = _grad_tangent(lum7, grad_thr=0.006)
    cases.append(EngravingCase("07_botanical_leaf_veins", W, H, _to_u8(lum7), tx7, ty7, m7, pitch_px=6.0))

    # 8. Full 1920x1080 continuous-tone sculptural plate stress test
    W8, H8 = 1920, 1080
    y8, x8 = np.mgrid[0:H8, 0:W8].astype(np.float64)
    lum8 = np.clip(0.90 - 0.22 * (y8 / H8) - 0.15 * np.sin(x8 * 0.003), 0.15, 0.96)
    for cx8, cy8, R8 in [(580.0, 520.0, 320.0), (1320.0, 560.0, 270.0)]:
        d8x, d8y = (x8 - cx8) / R8, (y8 - cy8) / R8
        rr2 = d8x * d8x + d8y * d8y
        nz8 = np.sqrt(np.maximum(0.0, 1.0 - rr2))
        sp8 = np.clip(0.08 + 0.80 * np.maximum(0.0, -0.5 * d8x - 0.55 * d8y + 0.67 * nz8), 0.05, 0.98)
        al8 = np.clip((1.0 - np.sqrt(rr2)) * R8 / 2.0, 0.0, 1.0)
        lum8 = lum8 * (1.0 - al8) + sp8 * al8
    tx8, ty8, m8 = _grad_tangent(lum8, grad_thr=0.003)
    cases.append(EngravingCase("08_full_1080p_plate_stress", W8, H8, _to_u8(lum8), tx8, ty8, m8, pitch_px=7.5))

    return cases
