# `burin-vec`

**Master-engraver copperplate, woodcut, laser slate, and 3D CNC V-carve vectorizer in `22.2 KB` of freestanding WebAssembly.**

Try it live in the browser (100% client-side, zero uploads): **[burin-vec Studio](https://lumonopolis.github.io/burin-vec/)**

![burin-vec Real-Use Hero Showcase: Treasury Banknote Intaglio with 4x Vector Loupe, 3D CNC V-Carve Brushed Brass & Walnut Tear-Out Diagnostic, and Laser Dark Slate with TSP Cubic Plotter Paths](docs/assets/burin-vec-hero-showcase.png)

Turn any photograph, portrait, sculpture study, or illustration into editable variable-width engraving vectors that wrap organically around 3D form, resolve crisp micro-detail on eyes and creases, taper through delicate broken-dash stipple highlights, cross-hatch into `62°` diamond lozenges only in deep shadows, and export straight to **Inkscape / Illustrator**, **AxiDraw / LightBurn**, or **GRBL / LinuxCNC / Mach3 / ShopBot** V-bit CNC routers.

Zero ML weights. Zero GPU. Zero cloud uploads. One freestanding C99 kernel compiled natively for Python and to **`22.2 KB` freestanding WebAssembly** with an exact `0.0`-ULP zero-dependency TypeScript mirror and static client-side browser Studio.

## Interactive Sculpting Studio (`web/`)

Open the **[live hosted Studio](https://lumonopolis.github.io/burin-vec/)** or run locally with any static server (`python3 -m http.server -d web 8080`):
- **Three bundled Public-Domain plates** (*Abraham Lincoln* 1863, Vermeer's *Girl with a Pearl Earring*, *Statue of Liberty*) plus drag-and-drop and keyboard-accessible local raster upload (`PNG` / `JPEG` / `WebP`).
- **Four 1-click craft presets:** **Banknote** (`3.6 px` Treasury intaglio with adaptive micro-detail + broken-dash highlight stipple + `62°` shadow lozenges), **Copperplate** (`5.0 px` classic etching), **Woodcut** (`7.2 px` bold linocut swells), and **3D V-Carve** (`6.2 px` CNC grooves).
- **Live Interactive Sculpting Brushes:**
  - **Flow Brush** — paint directional guide strokes directly on the plate to steer the double-angle ETF flow field locally with instant WASM re-engrave.
  - **Detail Brush** — paint focus zones (eyes, lips, jewelry) to tighten adaptive local pitch and deepen cross-hatching, backed by unified `Undo` (`Cmd/Ctrl+Z`) and `Clear`.
  - **Invert Tone** — flips plate tone with an elevated dark-slate black floor for laser engraving dark slate / anodized aluminum and negative brass or rubber stamps.
- **Live 60 fps PBR Raking Light & Visual Wood Tear-Out Diagnostic:**
  - Orbit the interactive **Light** puck across **5 physical substrates** (**Brushed Brass**, **Walnut**, **Maple**, **Slate**, and **Cotton Rag** intaglio paper) shaded directly from the cubic-exact CSG V-bit heightfield.
  - Toggle **Tear-Out** to run a 2-pass morphological opening directly on the physical heightfield and highlight fragile wood crests (`<0.35 mm` crimson collapse risk, `<0.65 mm` amber tight ridge) in real time.
- **Workshop-Grade Multi-Controller CNC CAM:**
  - Native post-processors for **GRBL (`.nc`)**, **LinuxCNC (`.ngc`)**, **Mach3/Mach4 (`.tap`)**, and **ShopBot OpenSBP (`.sbp` with `%(25)` runtime unit-mismatch guard)**.
  - Physical `mm (G21)` / `in (G20)` workpiece width & live aspect height, Max Depth clamp, Multi-Pass Stepdown (bounded `≥ 0.05 mm`, `≤ 64` passes), Safe Z, fail-safe Spindle RPM (`0` omits `M3`/`M5`), Feed & Plunge rates, live groove-spacing tear-out alert, and estimated machining time. *(CSG-simulated toolpath — always verify work zero and air-cut or scrap-test first.)*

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

## Four Zero-Friction Exports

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

MIT — see [`LICENSE`](LICENSE).
