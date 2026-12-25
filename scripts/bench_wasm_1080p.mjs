import { performance } from "node:perf_hooks";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { engraveImage, loadBurinWasm } from "../packages/burin-vec-core/dist/index.js";

const wasmPath = fileURLToPath(new URL("../packages/burin-vec-core/src/burin_vec_accel.wasm", import.meta.url));
const wasmKb = (statSync(wasmPath).size / 1024).toFixed(1);
await loadBurinWasm();

function makePlate1080p() {
  const W = 1920;
  const H = 1080;
  const gray = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let lum = Math.max(0.15, Math.min(0.96, 0.9 - 0.22 * (y / H) - 0.15 * Math.sin(x * 0.003)));
      for (const [cx, cy, R] of [
        [580, 520, 320],
        [1320, 560, 270],
      ]) {
        const dx = (x - cx) / R;
        const dy = (y - cy) / R;
        const r2 = dx * dx + dy * dy;
        if (r2 < 1.0) {
          const nz = Math.sqrt(1.0 - r2);
          const sp = Math.max(0.05, Math.min(0.98, 0.08 + 0.8 * Math.max(0, -0.5 * dx - 0.55 * dy + 0.67 * nz)));
          const al = Math.max(0, Math.min(1, ((1 - Math.sqrt(r2)) * R) / 2.0));
          lum = lum * (1 - al) + sp * al;
        }
      }
      gray[y * W + x] = Math.round(lum * 255);
    }
  }
  return { gray, W, H };
}

const { gray, W, H } = makePlate1080p();
// Warmup
engraveImage(gray, W, H, { pitchPx: 7.5, backend: "wasm" });

const runs = [];
let lastRes;
for (let i = 0; i < 3; i++) {
  const t0 = performance.now();
  lastRes = engraveImage(gray, W, H, { pitchPx: 7.5, backend: "wasm" });
  runs.push(performance.now() - t0);
}
const med = runs.slice().sort((a, b) => a - b)[1];
const cubics = lastRes.strokes.reduce((a, s) => a + s.cubics.length, 0);
console.log(
  JSON.stringify(
    {
      wasm_kb: Number(wasmKb),
      resolution: `${W}x${H}`,
      pitch_px: 7.5,
      runs_ms: runs.map((v) => Number(v.toFixed(1))),
      median_ms: Number(med.toFixed(1)),
      strokes: lastRes.strokes.length,
      cubics,
    },
    null,
    2,
  ),
);
