# `burin-vec`

Turn a photograph into editable engraving strokes, a pen plot, or a V-carve toolpath. Draw a guide around a cheek or an eye to redirect the lines. Inspect the relief under a moving lamp before exporting.

[Open the Studio](https://lumonopolis.github.io/burin-vec/) · [Watch full-res 26.4 s demonstration (1280×720)](https://lumonopolis.github.io/burin-vec/showcase/)

[![burin-vec engraving bench: Banknote proof, Flow Brush sculpting, walnut raking-light relief, tear-out risk and CNC G-code](docs/assets/burin-vec-showcase.webp)](https://lumonopolis.github.io/burin-vec/showcase/)

The Studio processes images locally using a 22.2 KB WebAssembly kernel. The same C99 kernel runs natively in Python. A pure TypeScript implementation is available for runtimes without WebAssembly.

## Use the Studio

Open the hosted Studio or run `python3 -m http.server -d web 8080` from the repository root. Choose a [public-domain photograph or painting](web/demos/ATTRIBUTION.md), or drop a PNG, JPEG or WebP on the bench.

1. **Proof** shows the print. Try Banknote, Copper, Woodcut or V-carve. Drag the diamond on a scale or focus it and use the arrow keys.
2. **Flow Brush** steers the strokes along a drawn guide. Use **Detail** to tighten the spacing in a small region. Undo the last mark with Ctrl/Cmd+Z or remove all marks with **Clear**.
3. **Split** compares the source and proof with a draggable divider. **Paths** shows the underlying strokes. **Invert** reverses the tone for dark stock.
4. **Plate** shows the relief in brass, walnut, maple, slate or cotton rag. Select a 30°, 60° or 90° bit. Drag the green lamp around the ring, step by 5° with the arrow keys, or press Home to reset it.
5. **Tear-out** marks narrow ridges in crimson and amber. Try widening the line pitch and compare the fragile share on the same stock. The map estimates risk from the simulated geometry.
6. **Work order** links width and height to preserve the image proportions. Check units, depth, stepdown, safe Z, spindle, feed and plunge. Verify the simulated toolpath with an air-cut or scrap test before cutting final stock.

Use **SVG Ribbon** for variable-width editing, **SVG Plotter** for ordered pen paths or **PNG** for the selected view. **G-code** uses the selected controller and units. GRBL, LinuxCNC, Mach3/4 and ShopBot use `.nc`, `.ngc`, `.tap` and `.sbp` respectively.

## Why `burin-vec`

Existing engraving and halftone tools force an ugly trade-off:
- **Rigid grids** (PhotoVCarve, RasterCarve, ZebraTrace, HalftonePro) slice mechanically across faces and drapery.
- **Uniform single-pen flow generators** (DrawingBotV3, Plotterfun) cannot modulate burin line weight for tonal modeling, stipple fades, or 3D V-bit plunge carving.
- **Commercial Illustrator/Photoshop plugins** (WidthScribe, Engraver III) lock artists into paid desktop subscriptions and emit bloated geometry.

`burin-vec` solves the full pipeline deterministically in `22.2 KB` of C99/WASM:
1. **Anisotropy-blended structure-tensor ETF + micro-detail saliency** — O(1)/px sliding-box harmonic diffusion with noise-floor gating rules flat backgrounds cleanly with zero contour halos or swirls, while Shi-Tomasi minor-eigenvalue saliency (`λ₂`) and contrast-gated edge sharpening keep eyes, lashes, and folds crisp.
2. **Adaptive Jobard-Lefer RK2 streamlines + `62°` diamond lozenge cross-hatching** — dynamically tightens local line pitch in high-detail / user-brushed focus zones (`0` collapses) and engages authentic `62°` oblique diamond lozenge cross-hatching strictly in deep shadows.
3. **Analytical union-transmittance burin modulation + broken-dash stipple** — solves $f_{\text{total}} = 1 - (1 - f_1)(1 - f_2)$ per sample with rhythmic light-midtone dot/dash breaks, highlight needle tapers, and an elevated inverted black-floor toe for spotless laser slate.
4. **Compact cubic SVG & workshop-safe multi-controller 3D-RDP CNC toolpaths** — `49.1×` cubic compression, `88.0%` TSP pen-up travel savings, compact relative SVG 1.1 paths, and Z-safe multi-controller CNC output with exact `0.0`-ULP Python/C99 ↔ WASM ↔ Pure-TS parity.

## CLI exports

| Format | CLI `--format` | Target Workflow |
|---|---|---|
| Copperplate Ribbon + Inkscape PowerStroke SVG | `ribbon-svg` | Editable variable-width engraving in Inkscape, Illustrator, Affinity |
| Multi-Layer TSP-Sorted Plotter / Laser SVG | `plotter-svg` | Pen plotters (AxiDraw, vpype) & laser engravers (LightBurn) |
| 3D CNC V-Carve Toolpath (`.nc` / `.ngc` / `.tap` / `.sbp`) | `vcarve-gcode` | 30°/60°/90° V-bit wood, brass & slate carving (`z = -r / tan(θ/2)`) |
| Stroke & Depth JSON (`burin-vec/v1`) | `json` | Downstream CAD, Blender, and shader pipelines |

## Quick Start

### Python CLI & Library

```bash
pip install burin-vec   # or from source: pip install -e .
burin-vec portrait.png -o portrait_banknote.svg --format ribbon-svg --pitch 3.6 --stipple 0.68 --auto-detail 0.72
burin-vec portrait.png -o portrait_slate_laser.svg --format plotter-svg --invert
burin-vec portrait.png -o portrait_vcarve.sbp --format vcarve-gcode --controller shopbot --width-mm 150 --vbit-deg 60 --max-depth-mm 2.0 --stepdown-mm 0.5 --safe-z-mm 5.0 --feed 900 --plunge 300 --rpm 12000 --units mm
```

```python
from pathlib import Path
import numpy as np
from PIL import Image
from burin_vec import DetailBrush, FlowGuide, engrave_image, estimate_vcarve_stats, export_ribbon_svg, export_vcarve_gcode

gray = np.asarray(Image.open("portrait.png").convert("L"), dtype=np.uint8)
res = engrave_image(
    gray,
    pitch_px=3.6,
    cross_angle_deg=62.0,
    auto_detail=0.72,
    stipple_strength=0.68,
    flow_guides=[FlowGuide(points=[(120, 200), (260, 185)], radius_px=48.0)],
    detail_brushes=[DetailBrush(points=[(340, 320), (440, 320)], radius_px=38.0)],
)
Path("out.svg").write_text(export_ribbon_svg(res), encoding="utf-8")
stats = estimate_vcarve_stats(res, width_mm=150.0, vbit_angle_deg=60.0, stepdown_mm=0.5)
Path("out.ngc").write_text(
    export_vcarve_gcode(res, controller="linuxcnc", width_mm=150.0, vbit_angle_deg=60.0, stepdown_mm=0.5),
    encoding="utf-8",
)
```

### TypeScript / `22.2 KB` WebAssembly (`packages/burin-vec-core`)

```ts
import { loadBurinWasm, engraveImage, estimateVcarveStats, exportRibbonSvg, exportVcarveGcode } from "burin-vec-core";

await loadBurinWasm(); // 22.2 KB freestanding WASM (or runs pure-TS fallback 0-ULP identically)
const res = engraveImage(grayUint8, width, height, {
  pitchPx: 3.6,
  crossAngleDeg: 62,
  autoDetail: 0.72,
  stippleStrength: 0.68,
});
const svg = exportRibbonSvg(res);
const stats = estimateVcarveStats(res, { widthMm: 150, vbitAngleDeg: 60, stepdownMm: 0.5 });
const gcode = exportVcarveGcode(res, { controller: "linuxcnc", widthMm: 150, vbitAngleDeg: 60, stepdownMm: 0.5, units: "mm" });
```

## Verification & Benchmarks

Full 8-case analytical suite, real-execution head-to-head comparison against OSS rivals (`RasterCarve`, `ZebraTrace`, `Intagliizer`), `0.0`-ULP 3-way 4-for-4 byte-identical parity (`Python/C99 ↔ 22.2 KB WASM ↔ Pure TS`), Playwright desktop/mobile Studio QA, and independent CNC-safety audit results live in [`BENCHMARKS.md`](BENCHMARKS.md). Public-domain Wikimedia Commons image attributions are in [`web/demos/ATTRIBUTION.md`](web/demos/ATTRIBUTION.md) (and [`bench/real_plates/ATTRIBUTION.md`](bench/real_plates/ATTRIBUTION.md)).

> **Workshop safety notice:** All CNC toolpaths (`.nc`, `.ngc`, `.tap`, `.sbp`) are CSG-simulated from the vector heightfield and have not yet been cut on a live spindle — always verify work zero, bit geometry, and feeds/speeds with an air-cut or scrap-test before cutting final stock.

## License

The code uses the [MIT license](LICENSE). The Studio includes Bodoni Moda under the [SIL Open Font License](web/fonts/bodoni-moda-OFL.txt).
