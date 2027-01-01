"""Comprehensive unit, CLI, exporter-hygiene, and 3-way parity tests (Python/C99 <-> <=32 KB WASM-SIMD128 <-> Pure TS)."""
from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from burin_vec import (
    DetailBrush,
    FlowGuide,
    engrave_image,
    estimate_vcarve_stats,
    export_plotter_svg,
    export_ribbon_svg,
    export_stroke_json,
    export_vcarve_gcode,
    get_controller_extension,
)


def _make_sphere(W: int = 160, H: int = 120) -> np.ndarray:
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    cx, cy, R = W * 0.5, H * 0.5, min(W, H) * 0.36
    dx, dy = (xx - cx) / R, (yy - cy) / R
    r2 = dx * dx + dy * dy
    lum = np.full((H, W), 0.94, dtype=np.float64)
    inside = r2 < 1.0
    nz = np.sqrt(np.maximum(0.0, 1.0 - r2))
    ndotl = np.maximum(0.0, -0.52 * dx - 0.58 * dy + 0.627 * nz)
    lum = np.where(inside, np.clip(0.08 + 0.85 * ndotl, 0.05, 0.98), lum)
    return np.round(lum * 255.0).astype(np.uint8)


def test_boundary_and_blank_safety() -> None:
    empty = engrave_image(np.zeros((0, 0), dtype=np.uint8))
    assert empty.strokes == []
    tiny = engrave_image(np.full((4, 4), 120, dtype=np.uint8))
    assert tiny.strokes == []
    white = engrave_image(np.full((64, 64), 255, dtype=np.uint8))
    assert white.strokes == []
    black = engrave_image(np.zeros((64, 64), dtype=np.uint8), pitch_px=6.0)
    assert len(black.strokes) > 5


def test_exporters_xss_and_nan_safety() -> None:
    gray = _make_sphere(120, 96)
    res = engrave_image(gray, pitch_px=6.0)
    assert len(res.strokes) > 10

    svg = export_ribbon_svg(
        res,
        ink_color='"><script>alert(1)</script>',
        paper_color="' onclick='evil()",
        width_scale=float("nan"),
    )
    assert "<script>" not in svg
    assert "' onclick='" not in svg
    assert "&apos;" in svg
    assert "nan" not in svg.lower()

    psvg = export_plotter_svg(res, primary_color='"><svg/onload=1>', pen_width_px=-5.0)
    assert "<svg/onload=1>" not in psvg
    assert "&quot;&gt;&lt;svg" in psvg
    assert "nan" not in psvg.lower()

    gcode = export_vcarve_gcode(
        res,
        width_mm=float("nan"),
        vbit_angle_deg=-10.0,
        max_depth_mm=1.8,
        spindle_rpm=float("nan"),  # type: ignore[arg-type]
    )
    assert "nan" not in gcode.lower() and "inf" not in gcode.lower()
    assert "M3" not in gcode and "M5" not in gcode  # fail-safe spindle OFF on invalid RPM
    assert "G54" in gcode and "G21" in gcode and gcode.strip().endswith("M2")

    # Huge upper-bound RPM caps cleanly at 60000
    gc_cap = export_vcarve_gcode(res, spindle_rpm=99999)
    assert "M3 S60000" in gc_cap and "M5" in gc_cap

    # Unknown units or controller must raise ValueError instead of silently falling back
    for bad_kw in [{"units": "cm"}, {"controller": "fanuc"}]:
        raised = False
        try:
            export_vcarve_gcode(res, **bad_kw)  # type: ignore[arg-type]
        except ValueError:
            raised = True
        assert raised, f"Expected ValueError for {bad_kw}"

    # Unbounded tiny stepdown must clamp >= 0.05 mm and cap <= 64 passes without hang/OOM
    st_tiny_step = estimate_vcarve_stats(res, width_mm=150.0, max_depth_mm=2.0, stepdown_mm=0.0001)
    assert st_tiny_step["pass_count"] <= len(res.strokes) * 64

    # Huge finite coordinates in FlowGuide / DetailBrush must never trap, produce NaN, or paint phantom x=0
    extreme_guides = [
        FlowGuide(points=[(1e12, 1e12), (1e12 + 50.0, 1e12)], radius_px=32.0, strength=0.9),
        FlowGuide(points=[(-1e38, 0.0), (1e38, 0.0)], radius_px=32.0, strength=0.9),
    ]
    extreme_detail = [
        DetailBrush(points=[(4294967296.0, 4294967296.0)], radius_px=24.0, strength=1.0),
    ]
    res_clean = engrave_image(gray, pitch_px=6.0, return_fields=True)
    res_ext = engrave_image(gray, pitch_px=6.0, flow_guides=extreme_guides, detail_brushes=extreme_detail, return_fields=True)
    assert np.all(np.isfinite(res_ext.tx)) and np.all(np.isfinite(res_ext.ty))
    assert float(np.max(np.abs(res_ext.tx - res_clean.tx))) == 0.0

    # Large pitch x cross_pitch_ratio > 128 must clamp cross_pitch <= 128 without silently dropping crosshatch
    res_wide = engrave_image(np.zeros((256, 256), dtype=np.uint8), pitch_px=40.0, cross_pitch_ratio=4.0, cross_strength=0.8)
    assert any(st.layer == "crosshatch" for st in res_wide.strokes)

    # Non-finite kernel params sanitize cleanly without RuntimeWarning / crash
    nan_res = engrave_image(
        gray,
        pitch_px=float("nan"),
        base_angle_deg=float("nan"),
        gamma=float("inf"),
        cross_thresh=float("nan"),
    )
    assert len(nan_res.strokes) > 0

    js = json.loads(export_stroke_json(res))
    assert js["schema"] == "burin-vec/v1"
    assert js["stroke_count"] == len(res.strokes)


def test_cli_roundtrip_all_formats(tmp_path: Path) -> None:
    in_png = tmp_path / "sphere.png"
    Image.fromarray(_make_sphere(120, 96), mode="L").save(in_png)

    for fmt_name, ext, needle in [
        ("ribbon-svg", ".svg", "powerstroke"),
        ("plotter-svg", ".svg", 'id="primary"'),
        ("vcarve-gcode", ".nc", "G21"),
        ("json", ".json", "burin-vec/v1"),
    ]:
        out_f = tmp_path / f"out_{fmt_name}{ext}"
        subprocess.check_call(
            [sys.executable, "-m", "burin_vec", str(in_png), "-o", str(out_f), "--format", fmt_name],
            cwd=str(ROOT / "python"),
        )
        txt = out_f.read_text(encoding="utf-8")
        assert needle in txt, f"{fmt_name} missing {needle}"


def test_three_way_parity_python_c99_wasm_ts(tmp_path: Path) -> None:
    """Verify exact 3-way parity between Python/C99, <=32 KB WASM-SIMD128, and Pure-TS core + byte-identical exporters."""
    gray = _make_sphere(160, 120)
    res_py = engrave_image(gray, pitch_px=6.0, return_fields=True)
    raw_bin = tmp_path / "sphere_160x120.raw"
    raw_bin.write_bytes(gray.tobytes())

    py_ribbon = export_ribbon_svg(res_py)
    py_plotter = export_plotter_svg(res_py)
    py_gcode = export_vcarve_gcode(res_py)
    py_json = export_stroke_json(res_py)

    node_script = f"""
    import fs from "node:fs";
    import {{ engraveImage, exportRibbonSvg, exportPlotterSvg, exportVcarveGcode, exportStrokeJson, loadBurinWasm }} from {json.dumps(str(ROOT / "packages/burin-vec-core/dist/index.js"))};
    await loadBurinWasm();
    const gray = new Uint8Array(fs.readFileSync({json.dumps(str(raw_bin))}));
    const rW = engraveImage(gray, 160, 120, {{ pitchPx: 6.0, returnFields: true, backend: "wasm" }});
    const rT = engraveImage(gray, 160, 120, {{ pitchPx: 6.0, returnFields: true, backend: "ts" }});
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_ribbon.svg"))}, exportRibbonSvg(rW));
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_plotter.svg"))}, exportPlotterSvg(rW));
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_vcarve.nc"))}, exportVcarveGcode(rW));
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_strokes.json"))}, exportStrokeJson(rW));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_ribbon.svg"))}, exportRibbonSvg(rT));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_strokes.json"))}, exportStrokeJson(rT));
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_fields.bin"))}, Buffer.concat([
      Buffer.from(rW.tx.buffer), Buffer.from(rW.ty.buffer), Buffer.from(rW.coh.buffer), Buffer.from(rW.tone.buffer)
    ]));
    console.log(JSON.stringify({{
      wasm_strokes: rW.strokes.length,
      ts_strokes: rT.strokes.length,
      wasm_raw_pts: rW.rawPointCount,
      ts_raw_pts: rT.rawPointCount,
    }}));
    """
    out = subprocess.check_output(["node", "--input-type=module", "-e", node_script], text=True)
    meta = json.loads(out.strip())
    assert meta["wasm_strokes"] == len(res_py.strokes), f"WASM {meta['wasm_strokes']} != Py {len(res_py.strokes)}"
    assert meta["ts_strokes"] == len(res_py.strokes), f"TS {meta['ts_strokes']} != Py {len(res_py.strokes)}"
    assert meta["wasm_raw_pts"] == res_py.raw_point_count
    assert meta["ts_raw_pts"] == res_py.raw_point_count

    # Verify exact 0-ULP per-pixel ETF & tone parity C99 <-> WASM across all 19,200 pixels
    buf = (tmp_path / "wasm_fields.bin").read_bytes()
    n = 160 * 120
    arr = np.frombuffer(buf, dtype=np.float32)
    w_tx, w_ty, w_coh, w_tone = arr[:n], arr[n:2*n], arr[2*n:3*n], arr[3*n:4*n]
    assert float(np.max(np.abs(w_tx - res_py.tx.ravel()))) == 0.0
    assert float(np.max(np.abs(w_ty - res_py.ty.ravel()))) == 0.0
    assert float(np.max(np.abs(w_coh - res_py.coh.ravel()))) == 0.0
    assert float(np.max(np.abs(w_tone - res_py.tone.ravel()))) == 0.0

    # Verify 4-for-4 byte-for-byte identical exporter outputs across Python/C99 <-> WASM <-> Pure TS!
    assert (tmp_path / "wasm_ribbon.svg").read_text(encoding="utf-8") == py_ribbon
    assert (tmp_path / "ts_ribbon.svg").read_text(encoding="utf-8") == py_ribbon
    assert (tmp_path / "wasm_plotter.svg").read_text(encoding="utf-8") == py_plotter
    assert (tmp_path / "wasm_vcarve.nc").read_text(encoding="utf-8") == py_gcode
    assert (tmp_path / "wasm_strokes.json").read_text(encoding="utf-8") == py_json
    assert (tmp_path / "ts_strokes.json").read_text(encoding="utf-8") == py_json


def test_cam_multipass_imperial_stats_and_compact_size(tmp_path: Path) -> None:
    """Verify multi-pass stepdown, imperial G20, spindle-off, Python<->TS stats parity, and compact Banknote file sizes."""
    gray = _make_sphere(160, 120)
    res_py = engrave_image(gray, pitch_px=6.0)
    raw_bin = tmp_path / "sphere_cam.raw"
    raw_bin.write_bytes(gray.tobytes())

    py_stats = estimate_vcarve_stats(
        res_py, width_mm=150.0, vbit_angle_deg=60.0, max_depth_mm=2.0, stepdown_mm=0.5,
        safe_z_mm=6.0, feed_mm_min=1100.0, plunge_mm_min=240.0, width_scale=1.15,
    )
    py_multi = export_vcarve_gcode(
        res_py, width_mm=150.0, vbit_angle_deg=60.0, max_depth_mm=2.0, stepdown_mm=0.5,
        safe_z_mm=6.0, feed_mm_min=1100.0, plunge_mm_min=240.0, spindle_rpm=0, units="in", width_scale=1.15,
    )
    assert "G20" in py_multi and "G21" not in py_multi
    assert "M3" not in py_multi and "M5" not in py_multi
    assert py_stats["pass_count"] > py_stats["stroke_count"]

    node_script = f"""
    import fs from "node:fs";
    import {{ engraveImage, estimateVcarveStats, exportVcarveGcode, loadBurinWasm }} from {json.dumps(str(ROOT / "packages/burin-vec-core/dist/index.js"))};
    await loadBurinWasm();
    const gray = new Uint8Array(fs.readFileSync({json.dumps(str(raw_bin))}));
    const rW = engraveImage(gray, 160, 120, {{ pitchPx: 6.0, backend: "wasm" }});
    const opts = {{ widthMm: 150, vbitAngleDeg: 60, maxDepthMm: 2.0, stepdownMm: 0.5, safeZMm: 6.0, feedMmMin: 1100, plungeMmMin: 240, spindleRpm: 0, units: "in", widthScale: 1.15 }};
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_multi_in.nc"))}, exportVcarveGcode(rW, opts));
    console.log(JSON.stringify(estimateVcarveStats(rW, opts)));
    """
    ts_stats = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", node_script], text=True))
    assert (tmp_path / "wasm_multi_in.nc").read_text(encoding="utf-8") == py_multi
    assert ts_stats["passCount"] == py_stats["pass_count"]
    assert abs(ts_stats["maxActualDepthMm"] - py_stats["max_actual_depth_mm"]) <= 0.001
    assert abs(ts_stats["estMinutes"] - py_stats["est_minutes"]) <= 0.01

    # Audit safety regressions: fail-safe spindle OFF on bool/negative RPM, F0 guard, G94+G54, empty zero-motion
    gc_bool = export_vcarve_gcode(res_py, spindle_rpm=True, feed_mm_min=0.4, plunge_mm_min=0.2, units="in")  # type: ignore[arg-type]
    assert "M3" not in gc_bool and "M5" not in gc_bool and "G94" in gc_bool and "G54" in gc_bool
    assert "F0.00" not in gc_bool and "F0 " not in gc_bool
    gc_neg = export_vcarve_gcode(res_py, spindle_rpm=-500)
    assert "M3" not in gc_neg and "M5" not in gc_neg

    # Empty toolpath must emit zero motion commands across all 4 dialects
    empty_res = engrave_image(np.full((64, 64), 255, dtype=np.uint8))
    for ctrl in ("grbl", "linuxcnc", "mach3", "shopbot"):
        gc_empty = export_vcarve_gcode(empty_res, controller=ctrl)
        assert "G0 " not in gc_empty and "JZ," not in gc_empty and "J2," not in gc_empty and "M3 " not in gc_empty

    # Real Lincoln Banknote plate must stay compact (<1.9 MB full PowerStroke SVG, <0.85 MB G-Code)
    lincoln_p = ROOT / "bench" / "real_plates" / "lincoln_1863.png"
    if lincoln_p.exists():
        l_gray = np.asarray(Image.open(lincoln_p).convert("L"), dtype=np.uint8)
        l_res = engrave_image(l_gray, pitch_px=3.6, flow_strength=0.90, sigma_tensor=3.2, cross_thresh=0.46, gamma=1.0)
        l_svg = export_ribbon_svg(l_res, include_inkscape_powerstroke=True)
        l_gc = export_vcarve_gcode(l_res, vbit_angle_deg=60.0)
        assert len(l_svg) < 1_900_000, f"Banknote Ribbon SVG bloated: {len(l_svg) / 1024:.1f} KB"
        assert len(l_gc) < 850_000, f"Banknote G-Code bloated: {len(l_gc) / 1024:.1f} KB"


def test_practitioner_dialects_invert_and_flow_guides_three_way_parity(tmp_path: Path) -> None:
    """Verify multi-controller CNC dialects, tear-out groove warnings, invert-tone, and flow-guide brush
    maintain exact 0-ULP / byte-identical 3-way parity (Python/C99 <-> WASM <-> Pure TS).
    """
    gray = _make_sphere(160, 120)
    raw_bin = tmp_path / "sphere_prac.raw"
    raw_bin.write_bytes(gray.tobytes())

    # 1. Multi-controller CNC dialects (GRBL, LinuxCNC, Mach3/4, ShopBot) byte-identical Py <-> TS
    res_base = engrave_image(gray, pitch_px=5.0)
    assert get_controller_extension("grbl") == ".nc"
    assert get_controller_extension("linuxcnc") == ".ngc"
    assert get_controller_extension("mach3") == ".tap"
    assert get_controller_extension("shopbot") == ".sbp"

    py_dialects = {
        "grbl": export_vcarve_gcode(res_base, width_mm=150.0, controller="grbl", units="mm"),
        "linuxcnc": export_vcarve_gcode(res_base, width_mm=150.0, controller="linuxcnc", units="mm"),
        "mach3": export_vcarve_gcode(res_base, width_mm=150.0, controller="mach3", units="mm"),
        "shopbot_mm": export_vcarve_gcode(res_base, width_mm=150.0, controller="shopbot", units="mm"),
        "shopbot_in": export_vcarve_gcode(res_base, width_mm=152.4, controller="shopbot", units="in", spindle_rpm=16000),
    }
    assert "G54" in py_dialects["grbl"]
    assert "G64 P0.025" in py_dialects["linuxcnc"] and "G80" in py_dialects["linuxcnc"] and "G40" in py_dialects["linuxcnc"] and py_dialects["linuxcnc"].strip().endswith("M2")
    assert "G80" in py_dialects["mach3"] and "G64" in py_dialects["mach3"] and "G4 P2.0" in py_dialects["mach3"] and py_dialects["mach3"].strip().endswith("M30")
    assert "SA\n" in py_dialects["shopbot_mm"] and "IF %(25)=0 THEN GOTO UNIT_ERR" in py_dialects["shopbot_mm"] and "UNIT_ERR:" in py_dialects["shopbot_mm"] and "PAUSE 4" in py_dialects["shopbot_mm"] and "MS,15.00,5.00" in py_dialects["shopbot_mm"] and "M3," in py_dialects["shopbot_mm"] and py_dialects["shopbot_mm"].strip().endswith("END")
    assert "IF %(25)=1 THEN GOTO UNIT_ERR" in py_dialects["shopbot_in"] and "TR,16000" in py_dialects["shopbot_in"] and "SO,1,1" in py_dialects["shopbot_in"] and "SO,1,0" in py_dialects["shopbot_in"]
    for name, txt in py_dialects.items():
        assert "air-cut" in txt.lower(), f"{name} missing CSG air-cut notice"

    # Tear-out warning check: tight pitch vs wide pitch
    st_tight = estimate_vcarve_stats(res_base, width_mm=20.0, vbit_angle_deg=60.0, max_depth_mm=2.0)
    st_safe = estimate_vcarve_stats(res_base, width_mm=300.0, vbit_angle_deg=60.0, max_depth_mm=0.6)
    assert st_tight["tearout_risk"] == "high" and st_tight["pitch_mm"] < 0.85
    assert st_safe["tearout_risk"] == "none" and st_safe["min_ridge_mm"] >= 0.5

    # 2. Invert-tone 3-way 0-ULP parity (bright background becomes densely cut; dark shadow becomes spare)
    res_inv = engrave_image(gray, pitch_px=6.0, invert_tone=True, return_fields=True)
    res_norm = engrave_image(gray, pitch_px=6.0, invert_tone=False, return_fields=True)
    assert float(np.max(np.abs((res_inv.tone + res_norm.tone) - 1.0))) < 1e-6
    py_inv_svg = export_ribbon_svg(res_inv, ink_color="#eef2f8", paper_color="#13171e")

    # 3. Flow-guide brush 3-way 0-ULP parity (steers local ETF near stroke cleanly)
    guides = [
        FlowGuide(points=[(30.0, 60.0), (80.0, 60.0), (130.0, 60.0)], radius_px=34.0, strength=0.95),
        FlowGuide(points=[(80.0, 20.0), (80.0, 100.0)], radius_px=24.0, strength=0.80),
    ]
    res_guided = engrave_image(gray, pitch_px=6.0, flow_guides=guides, return_fields=True)
    # Near (50, 60), guided horizontal stroke must align |tx| close to 1.0
    assert abs(float(res_guided.tx[60, 50])) > 0.96, f"Guide failed to steer ETF horizontally: tx={res_guided.tx[60, 50]}"
    assert float(np.max(np.abs(res_guided.tx - res_norm.tx))) > 0.15
    py_guided_svg = export_ribbon_svg(res_guided)
    py_guided_gc = export_vcarve_gcode(res_guided, controller="linuxcnc")

    node_script = f"""
    import fs from "node:fs";
    import {{ engraveImage, estimateVcarveStats, exportRibbonSvg, exportVcarveGcode, loadBurinWasm }} from {json.dumps(str(ROOT / "packages/burin-vec-core/dist/index.js"))};
    await loadBurinWasm();
    const gray = new Uint8Array(fs.readFileSync({json.dumps(str(raw_bin))}));
    const rBase = engraveImage(gray, 160, 120, {{ pitchPx: 5.0, backend: "wasm" }});
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_grbl.nc"))}, exportVcarveGcode(rBase, {{ widthMm: 150, controller: "grbl", units: "mm" }}));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_linux.ngc"))}, exportVcarveGcode(rBase, {{ widthMm: 150, controller: "linuxcnc", units: "mm" }}));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_mach3.tap"))}, exportVcarveGcode(rBase, {{ widthMm: 150, controller: "mach3", units: "mm" }}));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_sb_mm.sbp"))}, exportVcarveGcode(rBase, {{ widthMm: 150, controller: "shopbot", units: "mm" }}));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_sb_in.sbp"))}, exportVcarveGcode(rBase, {{ widthMm: 152.4, controller: "shopbot", units: "in", spindleRpm: 16000 }}));

    const rInvW = engraveImage(gray, 160, 120, {{ pitchPx: 6.0, invertTone: true, backend: "wasm" }});
    const rInvT = engraveImage(gray, 160, 120, {{ pitchPx: 6.0, invertTone: true, backend: "ts" }});
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_inv.svg"))}, exportRibbonSvg(rInvW, {{ inkColor: "#eef2f8", paperColor: "#13171e" }}));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_inv.svg"))}, exportRibbonSvg(rInvT, {{ inkColor: "#eef2f8", paperColor: "#13171e" }}));

    const guides = [
      {{ points: [[30, 60], [80, 60], [130, 60]], radiusPx: 34, strength: 0.95 }},
      {{ points: [[80, 20], [80, 100]], radiusPx: 24, strength: 0.80 }},
    ];
    const rGW = engraveImage(gray, 160, 120, {{ pitchPx: 6.0, flowGuides: guides, returnFields: true, backend: "wasm" }});
    const rGT = engraveImage(gray, 160, 120, {{ pitchPx: 6.0, flowGuides: guides, returnFields: true, backend: "ts" }});
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_guided.svg"))}, exportRibbonSvg(rGW));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_guided.svg"))}, exportRibbonSvg(rGT));
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_guided.ngc"))}, exportVcarveGcode(rGW, {{ controller: "linuxcnc" }}));
    fs.writeFileSync({json.dumps(str(tmp_path / "guided_fields.bin"))}, Buffer.concat([
      Buffer.from(rGW.tx.buffer), Buffer.from(rGW.ty.buffer), Buffer.from(rGT.tx.buffer), Buffer.from(rGT.ty.buffer)
    ]));
    console.log(JSON.stringify({{
      tight: estimateVcarveStats(rBase, {{ widthMm: 20, vbitAngleDeg: 60, maxDepthMm: 2.0 }}),
      safe: estimateVcarveStats(rBase, {{ widthMm: 300, vbitAngleDeg: 60, maxDepthMm: 0.6 }}),
    }}));
    """
    st_out = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", node_script], text=True))
    assert st_out["tight"]["tearoutRisk"] == st_tight["tearout_risk"]
    assert st_out["safe"]["tearoutRisk"] == st_safe["tearout_risk"]
    assert abs(st_out["tight"]["pitchMm"] - st_tight["pitch_mm"]) <= 0.001
    assert abs(st_out["safe"]["minRidgeMm"] - st_safe["min_ridge_mm"]) <= 0.001

    assert (tmp_path / "ts_grbl.nc").read_text(encoding="utf-8") == py_dialects["grbl"]
    assert (tmp_path / "ts_linux.ngc").read_text(encoding="utf-8") == py_dialects["linuxcnc"]
    assert (tmp_path / "ts_mach3.tap").read_text(encoding="utf-8") == py_dialects["mach3"]
    assert (tmp_path / "ts_sb_mm.sbp").read_text(encoding="utf-8") == py_dialects["shopbot_mm"]
    assert (tmp_path / "ts_sb_in.sbp").read_text(encoding="utf-8") == py_dialects["shopbot_in"]
    assert (tmp_path / "wasm_inv.svg").read_text(encoding="utf-8") == py_inv_svg
    assert (tmp_path / "ts_inv.svg").read_text(encoding="utf-8") == py_inv_svg
    assert (tmp_path / "wasm_guided.svg").read_text(encoding="utf-8") == py_guided_svg
    assert (tmp_path / "ts_guided.svg").read_text(encoding="utf-8") == py_guided_svg
    assert (tmp_path / "wasm_guided.ngc").read_text(encoding="utf-8") == py_guided_gc

    # 0-ULP field parity for flow guides across Python/C99 <-> WASM <-> Pure TS
    gbuf = np.frombuffer((tmp_path / "guided_fields.bin").read_bytes(), dtype=np.float32)
    n = 160 * 120
    assert float(np.max(np.abs(gbuf[:n] - res_guided.tx.ravel()))) == 0.0
    assert float(np.max(np.abs(gbuf[n:2*n] - res_guided.ty.ravel()))) == 0.0
    assert float(np.max(np.abs(gbuf[2*n:3*n] - res_guided.tx.ravel()))) == 0.0
    assert float(np.max(np.abs(gbuf[3*n:4*n] - res_guided.ty.ravel()))) == 0.0

    # 4. Adaptive micro-detail + DetailBrush + 62-deg lozenges + Treasury stipple 3-way 0-ULP parity
    d_brushes = [DetailBrush(points=[(64.0, 56.0), (96.0, 56.0)], radius_px=26.0, strength=1.0)]
    res_master = engrave_image(
        gray,
        pitch_px=5.0,
        cross_angle_deg=62.0,
        auto_detail=0.72,
        stipple_strength=0.68,
        detail_brushes=d_brushes,
        return_fields=True,
    )
    res_nodet = engrave_image(gray, pitch_px=5.0, auto_detail=0.0, stipple_strength=0.0)
    assert res_master.detail is not None and float(res_master.detail[56, 80]) > 0.95
    assert len(res_master.strokes) != len(res_nodet.strokes)
    py_master_svg = export_ribbon_svg(res_master)

    master_node = f"""
    import fs from "node:fs";
    import {{ engraveImage, exportRibbonSvg, loadBurinWasm }} from {json.dumps(str(ROOT / "packages/burin-vec-core/dist/index.js"))};
    await loadBurinWasm();
    const gray = new Uint8Array(fs.readFileSync({json.dumps(str(raw_bin))}));
    const opts = {{
      pitchPx: 5.0, crossAngleDeg: 62.0, autoDetail: 0.72, stippleStrength: 0.68,
      detailBrushes: [{{ points: [[64, 56], [96, 56]], radiusPx: 26, strength: 1.0 }}],
      returnFields: true,
    }};
    const rW = engraveImage(gray, 160, 120, {{ ...opts, backend: "wasm" }});
    const rT = engraveImage(gray, 160, 120, {{ ...opts, backend: "ts" }});
    fs.writeFileSync({json.dumps(str(tmp_path / "wasm_master.svg"))}, exportRibbonSvg(rW));
    fs.writeFileSync({json.dumps(str(tmp_path / "ts_master.svg"))}, exportRibbonSvg(rT));
    fs.writeFileSync({json.dumps(str(tmp_path / "detail_fields.bin"))}, Buffer.concat([
      Buffer.from(rW.detail.buffer), Buffer.from(rT.detail.buffer)
    ]));
    """
    subprocess.check_call(["node", "--input-type=module", "-e", master_node])
    assert (tmp_path / "wasm_master.svg").read_text(encoding="utf-8") == py_master_svg
    assert (tmp_path / "ts_master.svg").read_text(encoding="utf-8") == py_master_svg
    dbuf = np.frombuffer((tmp_path / "detail_fields.bin").read_bytes(), dtype=np.float32)
    assert float(np.max(np.abs(dbuf[:n] - res_master.detail.ravel()))) == 0.0
    assert float(np.max(np.abs(dbuf[n:2*n] - res_master.detail.ravel()))) == 0.0

    # CLI check for --invert and --controller shopbot
    in_png = tmp_path / "sphere_cli.png"
    Image.fromarray(gray, mode="L").save(in_png)
    out_sbp = tmp_path / "cli_out.sbp"
    subprocess.check_call(
        [sys.executable, "-m", "burin_vec", str(in_png), "-o", str(out_sbp), "--format", "vcarve-gcode", "--invert", "--controller", "shopbot"],
        cwd=str(ROOT / "python"),
    )
    sbp_txt = out_sbp.read_text(encoding="utf-8")
    assert "ShopBot OpenSBP" in sbp_txt and "M3," in sbp_txt and sbp_txt.strip().endswith("END")
