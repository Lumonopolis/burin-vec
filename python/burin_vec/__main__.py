"""Command-line interface for burin-vec."""
from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from .core import engrave_image
from .exporters import export_plotter_svg, export_ribbon_svg, export_stroke_json, export_vcarve_gcode

_CLI_MAX_PIXELS = 16_777_216


def _load_gray(path: Path) -> np.ndarray:
    Image.MAX_IMAGE_PIXELS = _CLI_MAX_PIXELS
    with Image.open(path) as im:
        arr = np.asarray(im.convert("RGBA"), dtype=np.float32)
    a = arr[..., 3:4] / 255.0
    rgb = arr[..., :3] * a + 255.0 * (1.0 - a)
    return (0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]).clip(0, 255).astype(np.uint8)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Zero-ML anisotropic flow-field copperplate, woodcut & V-carve vectorizer.")
    ap.add_argument("input", help="Input raster photograph or artwork (PNG/JPG/TIFF/WebP)")
    ap.add_argument("-o", "--out", required=True, help="Output file path (.svg, .nc, or .json)")
    ap.add_argument(
        "--format",
        choices=("ribbon-svg", "plotter-svg", "vcarve-gcode", "json"),
        default="ribbon-svg",
        help="Output format (default: ribbon-svg with Inkscape PowerStroke metadata)",
    )
    ap.add_argument("--pitch", type=float, default=6.0, help="Primary streamline spacing in px 2..40 (default: 6.0)")
    ap.add_argument("--flow", type=float, default=0.88, help="Flow-field adherence 0..1 (default: 0.88)")
    ap.add_argument("--angle", type=float, default=-22.0, help="Base classical engraving angle deg (default: -22)")
    ap.add_argument("--no-crosshatch", action="store_true", help="Disable shadow orthogonal cross-hatching")
    ap.add_argument("--cross-thresh", type=float, default=0.50, help="Shadow darkness threshold 0.1..0.95 (default: 0.50)")
    ap.add_argument("--cross-angle", type=float, default=62.0, help="Cross-hatch lozenge angle deg 25..155 (default: 62)")
    ap.add_argument("--detail", type=float, default=0.55, help="Adaptive micro-detail saliency 0..1 (default: 0.55)")
    ap.add_argument("--stipple", type=float, default=0.0, help="Treasury broken-dash highlight stipple 0..1 (default: 0.0)")
    ap.add_argument("--invert", action="store_true", help="Invert tone for dark slate / anodized laser & rubber stamps")
    ap.add_argument("--width-mm", type=float, default=150.0, help="Physical plate width in mm for vcarve-gcode (default: 150)")
    ap.add_argument("--vbit-deg", type=float, default=60.0, help="V-bit included angle deg 15..150 (default: 60)")
    ap.add_argument("--max-depth-mm", type=float, default=2.0, help="Maximum V-carve cut depth in mm (default: 2.0)")
    ap.add_argument("--stepdown-mm", type=float, default=0.0, help="Multi-pass stepdown in mm; 0 = single pass (default: 0)")
    ap.add_argument("--safe-z-mm", type=float, default=5.0, help="Safe retract Z height in mm (default: 5.0)")
    ap.add_argument("--feed", type=float, default=900.0, help="Cutting feedrate in mm/min (default: 900)")
    ap.add_argument("--plunge", type=float, default=300.0, help="Plunge feedrate in mm/min (default: 300)")
    ap.add_argument("--rpm", type=int, default=12000, help="Spindle RPM; 0 omits M3/M5 (default: 12000)")
    ap.add_argument("--units", choices=("mm", "in"), default="mm", help="G-Code output units: mm (G21) or in (G20)")
    ap.add_argument(
        "--controller",
        choices=("grbl", "linuxcnc", "mach3", "shopbot"),
        default="grbl",
        help="CNC controller dialect: grbl (.nc), linuxcnc (.ngc), mach3 (.tap), shopbot (.sbp)",
    )
    args = ap.parse_args(argv)

    if not (math.isfinite(args.pitch) and 2.0 <= args.pitch <= 40.0):
        ap.error("--pitch must be a finite number in [2, 40]")
    if not (math.isfinite(args.flow) and 0.0 <= args.flow <= 1.0):
        ap.error("--flow must be a finite number in [0, 1]")
    if not (math.isfinite(args.angle) and -3600.0 <= args.angle <= 3600.0):
        ap.error("--angle must be a finite number in [-3600, 3600]")
    if not (math.isfinite(args.cross_thresh) and 0.1 <= args.cross_thresh <= 0.95):
        ap.error("--cross-thresh must be a finite number in [0.1, 0.95]")
    if not (math.isfinite(args.width_mm) and 1.0 <= args.width_mm <= 5000.0):
        ap.error("--width-mm must be a finite number in [1, 5000]")
    if not (math.isfinite(args.vbit_deg) and 15.0 <= args.vbit_deg <= 150.0):
        ap.error("--vbit-deg must be a finite number in [15, 150]")
    if not (math.isfinite(args.max_depth_mm) and 0.05 <= args.max_depth_mm <= 50.0):
        ap.error("--max-depth-mm must be a finite number in [0.05, 50]")
    if not (math.isfinite(args.stepdown_mm) and 0.0 <= args.stepdown_mm <= 50.0):
        ap.error("--stepdown-mm must be a finite number in [0, 50]")
    if not (math.isfinite(args.safe_z_mm) and 0.5 <= args.safe_z_mm <= 100.0):
        ap.error("--safe-z-mm must be a finite number in [0.5, 100]")
    if not (math.isfinite(args.feed) and 10.0 <= args.feed <= 20000.0):
        ap.error("--feed must be a finite number in [10, 20000]")
    if not (math.isfinite(args.plunge) and 5.0 <= args.plunge <= 10000.0):
        ap.error("--plunge must be a finite number in [5, 10000]")
    if not (0 <= args.rpm <= 60000):
        ap.error("--rpm must be in [0, 60000]")
    if args.format == "vcarve-gcode":
        if args.plunge > args.feed:
            print("Warning: --plunge exceeds --feed; verify tool ratings before cutting.", file=sys.stderr)
        if args.stepdown_mm > args.max_depth_mm:
            print("Warning: --stepdown-mm exceeds --max-depth-mm; cutting as single pass.", file=sys.stderr)

    gray = _load_gray(Path(args.input))
    if gray.shape[0] < 8 or gray.shape[1] < 8:
        ap.error(f"Input image {gray.shape[1]}x{gray.shape[0]} is smaller than minimum 8x8 px")
    res = engrave_image(
        gray,
        pitch_px=args.pitch,
        flow_strength=args.flow,
        base_angle_deg=args.angle,
        cross_hatch=not args.no_crosshatch,
        cross_thresh=args.cross_thresh,
        cross_angle_deg=args.cross_angle,
        auto_detail=args.detail,
        stipple_strength=args.stipple,
        invert_tone=args.invert,
    )
    if args.format == "plotter-svg":
        payload = export_plotter_svg(res)
    elif args.format == "vcarve-gcode":
        payload = export_vcarve_gcode(
            res,
            width_mm=args.width_mm,
            vbit_angle_deg=args.vbit_deg,
            max_depth_mm=args.max_depth_mm,
            stepdown_mm=args.stepdown_mm,
            safe_z_mm=args.safe_z_mm,
            feed_mm_min=args.feed,
            plunge_mm_min=args.plunge,
            spindle_rpm=args.rpm,
            units=args.units,
            controller=args.controller,
        )
    elif args.format == "json":
        payload = export_stroke_json(res)
    else:
        payload = export_ribbon_svg(res, include_inkscape_powerstroke=True)

    out_p = Path(args.out)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    out_p.write_text(payload, encoding="utf-8")
    n_cub = sum(len(s.cubics) for s in res.strokes)
    print(f"Wrote {out_p} ({len(res.strokes)} strokes, {n_cub} cubics)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
