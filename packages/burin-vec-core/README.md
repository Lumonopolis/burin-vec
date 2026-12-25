# `burin-vec-core`

Zero-dependency TypeScript + freestanding `22.2 KB` WebAssembly engine for deterministic anisotropic flow-field copperplate, woodcut, laser slate, and multi-controller 3D CNC V-carve engraving.

- **Live Browser Studio:** https://lumonopolis.github.io/burin-vec/
- **Repository:** https://github.com/Lumonopolis/burin-vec

## Usage

```ts
import { loadBurinWasm, engraveImage, exportRibbonSvg, exportPlotterSvg, exportVcarveGcode } from "burin-vec-core";

await loadBurinWasm(); // optional; falls back to 0-ULP identical pure-TS engine if skipped
const res = engraveImage(grayUint8, width, height, {
  pitchPx: 3.6,
  crossAngleDeg: 62,
  autoDetail: 0.72,
  stippleStrength: 0.68,
});
const svg = exportRibbonSvg(res);
const gcode = exportVcarveGcode(res, { controller: "grbl", widthMm: 150, vbitAngleDeg: 60, units: "mm" });
```
