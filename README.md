# burin-vec

Turn a photograph into editable engraving strokes, pen-plotter paths, or 3D CNC V-carve G-code. Draw a guide around a cheek or eye to redirect the lines, and inspect the carved relief under a moving lamp before exporting — in the Browser Studio, Python, or TypeScript.

**Try it:** [Browser Studio](https://lumonopolis.github.io/burin-vec/) · [Watch Film (26.4 s, 1280×720)](https://lumonopolis.github.io/burin-vec/showcase/) · [Benchmarks](BENCHMARKS.md)

<p align="center">
  <a href="https://lumonopolis.github.io/burin-vec/showcase/">
    <img src="docs/assets/burin-vec-showcase.webp" alt="burin-vec engraving bench: Banknote proof, Flow Brush sculpting, walnut raking-light relief, tear-out risk and CNC G-code" width="100%" />
  </a>
  <br />
  <em>Silent preview — <a href="https://lumonopolis.github.io/burin-vec/showcase/">click to watch the full 26.4 s demonstration (1280×720)</a> · <a href="https://lumonopolis.github.io/burin-vec/">Open Studio</a></em>
</p>

## Why use it

- **Follows contours, not a rigid grid:** Curves lines naturally across faces and drapery while ruling flat backgrounds cleanly without halos or swirls, adding highlight dot/dash fade and `62°` shadow cross-hatching.
- **Interactive flow and detail sculpting:** Draw **Flow Brush** guides to steer strokes around eyes or folds, and use **Detail** to tighten local spacing.
- **Physical relief & tear-out preview:** Inspect 30°/60°/90° V-carve relief in brass, walnut, maple, slate, or cotton rag under a movable raking light, with a tear-out overlay flagging fragile narrow ridges before you cut.
- **Editable SVG & 4-controller CNC G-code:** Exports variable-width PowerStroke/ribbon SVG, travel-sorted plotter/laser SVG, JSON, and Z-safe GRBL (`.nc`), LinuxCNC (`.ngc`), Mach3/4 (`.tap`), and ShopBot (`.sbp`) toolpaths.
- **Your files stay on your device:** Runs locally on CPU with identical output across Python/C99, the freestanding `22.2 KiB` WASM kernel, and pure TypeScript.

## Using the Studio

Open the [Browser Studio](https://lumonopolis.github.io/burin-vec/) (or run `python3 -m http.server -d web 8080`). Pick a [public-domain plate](web/demos/ATTRIBUTION.md) or drop a PNG, JPEG, or WebP onto the bench.

Start in **Proof** (`Banknote`, `Copper`, `Woodcut`, or `V-carve`). Steer lines with **Flow Brush** or tighten regions with **Detail** (`Ctrl/Cmd+Z` to undo, **Clear** to reset). Use **Split** to compare against the photo, **Paths** to inspect raw strokes, and **Invert** for dark stock or laser slate.

Switch to **Plate** to inspect 30°/60°/90° relief across brass, walnut, maple, slate, or cotton rag — drag the green lamp (or step 5° with arrow keys, `Home` to reset) and toggle **Tear-out** to spot fragile ridges. In **Work order**, set physical size, depth, stepdown, safe Z, spindle speed, feed, and plunge, then download **SVG Ribbon**, **SVG Plotter**, **PNG**, or controller **G-code**.

## Quickstart

Requires Python `>= 3.10` and a C99 compiler (`cc`, `clang`, or `gcc`) on first native import. Download `burin_vec-0.2.0-py3-none-any.whl` from [GitHub Releases](https://github.com/Lumonopolis/burin-vec/releases) or install from a local checkout:

```bash
pip install ./burin_vec-0.2.0-py3-none-any.whl   # or from a checkout: pip install -e .
burin-vec portrait.png -o banknote.svg --format ribbon-svg --pitch 3.6 --stipple 0.68 --detail 0.72
burin-vec portrait.png -o slate.svg --format plotter-svg --invert
burin-vec portrait.png -o carve.sbp --format vcarve-gcode --controller shopbot --width-mm 150 \
  --vbit-deg 60 --max-depth-mm 2.0 --stepdown-mm 0.5 --safe-z-mm 5.0 --feed 900 --plunge 300 --rpm 12000 --units mm
# Formats: ribbon-svg, plotter-svg, vcarve-gcode, json
```

```python
from pathlib import Path
import numpy as np
from PIL import Image
from burin_vec import DetailBrush, FlowGuide, engrave_image, export_ribbon_svg, export_vcarve_gcode

gray = np.asarray(Image.open("portrait.png").convert("L"), dtype=np.uint8)
res = engrave_image(
    gray, pitch_px=3.6, cross_angle_deg=62.0, auto_detail=0.72, stipple_strength=0.68,
    flow_guides=[FlowGuide(points=[(120, 200), (260, 185)], radius_px=48.0)],
    detail_brushes=[DetailBrush(points=[(340, 320), (440, 320)], radius_px=38.0)],
)
Path("out.svg").write_text(export_ribbon_svg(res), encoding="utf-8")
Path("out.ngc").write_text(
    export_vcarve_gcode(res, controller="linuxcnc", width_mm=150.0, vbit_angle_deg=60.0, stepdown_mm=0.5),
    encoding="utf-8",
)
```

```ts
// Download burin-vec-core-0.2.0.tgz from GitHub Releases: npm install ./burin-vec-core-0.2.0.tgz
import { loadBurinWasm, engraveImage, exportRibbonSvg, exportVcarveGcode } from "burin-vec-core";

await loadBurinWasm(); // 22.2 KiB WASM kernel; omit for identical pure-TS fallback
const res = engraveImage(grayUint8, width, height, { pitchPx: 3.6, crossAngleDeg: 62, autoDetail: 0.72, stippleStrength: 0.68 });
const svg = exportRibbonSvg(res);
const gcode = exportVcarveGcode(res, { controller: "linuxcnc", widthMm: 150, vbitAngleDeg: 60, stepdownMm: 0.5, units: "mm" });
```

## Benchmarks (public-domain plates)

| Tool | Lincoln RMSE ↓ / SSIM ↑ | Vermeer RMSE ↓ / SSIM ↑ | CNC G-code Size | Flow, Cross-Hatch & CAM |
| --- | ---: | ---: | ---: | --- |
| `RasterCarve` (CLI) | `0.0816` / `0.960` | `0.1153` / `0.916` | `1,171–1,196 KB` | Fixed `22.5°` scanlines, 1 dialect |
| `ZebraTrace` (Qt5) | `0.0609` / `0.971` | `0.0916` / `0.928` | — | Fixed wave grid, no CNC |
| `Intagliizer` (web) | `0.2954` / `0.574` | `0.3072` / `0.536` | — | Bitmap mask bands |
| **`burin-vec`** (`22.2 KiB` WASM kernel) | `0.0775` / `0.955` | `0.0804` / `0.938` | `736.6 KB` GRBL / `642.3 KB` ShopBot | Contour flow, `62°` hatch, brushes, 4 dialects |

Full 8-case analytical benchmarks, 1080p WASM timings (`840 ms`), 3-way parity, and CNC safety audit: [BENCHMARKS.md](BENCHMARKS.md).

## Safety, limits, and license

> **Workshop safety notice:** All CNC toolpaths (`.nc`, `.ngc`, `.tap`, `.sbp`) are CSG-simulated from the vector heightfield and have not yet been cut on a live spindle — always verify work zero, bit geometry, and feeds/speeds with an air-cut or scrap-test before cutting final stock.

- **Code:** [MIT](LICENSE).
- **Studio font:** Bodoni Moda under the [SIL Open Font License 1.1](web/fonts/bodoni-moda-OFL.txt).
- **Sample imagery:** Public-domain Wikimedia Commons plates attributed in [`web/demos/ATTRIBUTION.md`](web/demos/ATTRIBUTION.md) and [`bench/real_plates/ATTRIBUTION.md`](bench/real_plates/ATTRIBUTION.md).
