# `burin-vec-core`

Zero-dependency TypeScript + freestanding `22.2 KiB` WebAssembly kernel that turns photographs into editable engraving strokes, pen-plotter/laser paths, and 4-controller 3D CNC V-carve G-code.

- **Browser Studio:** https://lumonopolis.github.io/burin-vec/
- **Repository & Benchmarks:** https://github.com/Lumonopolis/burin-vec

## Install

Download `burin-vec-core-0.2.0.tgz` from [GitHub Releases](https://github.com/Lumonopolis/burin-vec/releases):

```bash
npm install ./burin-vec-core-0.2.0.tgz
```

## Quickstart

```ts
import { loadBurinWasm, engraveImage, exportRibbonSvg, exportPlotterSvg, exportVcarveGcode } from "burin-vec-core";

await loadBurinWasm(); // optional 22.2 KiB WASM kernel; falls back to identical pure-TS if skipped
const res = engraveImage(grayUint8, width, height, {
  pitchPx: 3.6,
  crossAngleDeg: 62,
  autoDetail: 0.72,
  stippleStrength: 0.68,
});
const svg = exportRibbonSvg(res);
const gcode = exportVcarveGcode(res, { controller: "grbl", widthMm: 150, vbitAngleDeg: 60, units: "mm" });
```

## License

MIT
