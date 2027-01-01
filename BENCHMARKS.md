# `burin-vec` Benchmarks & Verification

All metrics below match [`bench/results/gate1_summary.json`](bench/results/gate1_summary.json), `node scripts/bench_wasm_1080p.mjs`, `node tests/playwright_studio_qa.mjs`, and real-execution OSS rival head-to-head runs verbatim on Apple Silicon (CPU-only; WASM timings reported at normal priority and under `nice -n 10`).

## Head-to-Head vs Real OSS Rivals (Wikimedia Commons PD Plates)

Executed directly on identical `lincoln_1863.png` (`800×960`) and `pearl_earring_vermeer.png` (`800×940`) plates, rasterized identically via Chromium's native XML SVG parser (`image/svg+xml`) and scored at viewing blur $\sigma = 3\text{ px}$:

| Tool (Actual Execution) | Lincoln RMSE ↓ / SSIM ↑ | Vermeer RMSE ↓ / SSIM ↑ | SVG Size | CNC G-Code Size | Contour Flow, Cross-Hatch & CAM |
|---|---:|---:|---:|---:|---|
| `built1n/rastercarve` (GPL-2.0, CLI) | `0.0816` / `0.9599` | `0.1153` / `0.9159` | — | `1,170.9–1,195.5 KB` | No (fixed `22.5°` scanlines, single dialect) |
| `maxim-s-barabash/ZebraTrace` (GPL-3.0, Qt5) | `0.0609` / `0.9710` | `0.0916` / `0.9283` | `1,206.5–1,206.6 KB` | — | No (fixed wave formula, no CNC) |
| `plishman/Image-Engraving-Intagliizer` (web) | `0.2954` / `0.5744` | `0.3072` / `0.5363` | `1,970–2,140 KB` | — | No (bitmap mask bands) |
| **`burin-vec` (Banknote `3.6 px`, `31.4 KiB` WASM-SIMD128)** | **`0.0522`** / **`0.9784`** (`117.7–127.6 ms` WASM, `3,889` strokes) | **`0.0543`** / **`0.9712`** (`124.1–134.2 ms` WASM, `3,275` strokes) | **`1,776.8 KB`** PowerStroke w/ stipple & micro-detail (`367.1 KB` plain ribbon) | **`663.8 KB`** GRBL / **`571.2 KB`** ShopBot (`1.8×–2.1×` smaller than RasterCarve) | **Yes** (anisotropy-blended ruled BG + adaptive detail + perpendicular-cone Voronoi tone + crosshatch-aware widths + `62°` diamond lozenges + duty-cycle stipple + flow/detail brushes + 4 CNC dialects + live PBR relief & Tear-Out heatmap) |

## Tier A — 8-Case Analytical Photometric & Orientation Suite

Each test case supplies an exact noiseless continuous-tone luminance surface $L(x, y)$ and its analytical contour tangent field $(t_x, t_y)$. Note: the noise-floor gradient gate deliberately rules ultra-low-gradient flat zones (such as `01_linear_wedge_ramp`) at the classic banknote angle (`-22°`) to eliminate background contour halos and cheek swirls on real photographs.

| Method | Mean Tone RMSE (↓) | Mean SSIM (↑) | Flow Align `\|cos Δθ\|` (↑) | Pitch CV (↓) | Compactness | TSP Pen-Up Savings | CNC G-Code Valid |
|---|---:|---:|---:|---:|---:|---:|---:|
| Horizontal Grid (`PhotoVCarve` class) | 0.0941 | 0.9238 | 0.4509 | 0.007 | 57.60× | 99.1% | 8/8 |
| Concentric Grid (`ZebraTrace` class) | 0.0634 | **0.9664** | 0.6513 | 0.054 | 18.22× | 92.2% | 8/8 |
| Uniform Flow (`DrawingBotV3` class) | 0.1717 | 0.8276 | **0.7253** | 0.194 | 33.38× | 88.9% | 8/8 |
| **`burin-vec` (C99 / `31.4 KiB` WASM-SIMD128)** | **0.0495** | 0.9577 | **0.7253** | **0.194** | **33.38×** | **88.9%** | **8/8 (0 collapses)** |

### Per-Case Breakdown (`burin-vec`)

| Case | Resolution | Tone RMSE | UniformFlow RMSE | SSIM | Flow Align | Pitch CV | Compactness | TSP Savings | C99 Time |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `01_linear_wedge_ramp` | `640×480` | 0.0632 | 0.2140 | 0.891 | 0.375 | 0.04 | 110.6× | 97.1% | 15.1 ms |
| `02_lit_sphere_3d` | `640×480` | 0.0501 | 0.1559 | 0.969 | 0.764 | 0.25 | 31.0× | 87.1% | 19.2 ms |
| `03_curved_drapery_waves` | `640×480` | 0.0490 | 0.2478 | 0.933 | 0.638 | 0.23 | 12.6× | 86.0% | 29.2 ms |
| `04_portrait_bust_relief` | `640×480` | 0.0333 | 0.1841 | 0.981 | 0.686 | 0.21 | 20.0× | 90.1% | 24.9 ms |
| `05_geometric_arcs_checker` | `640×480` | 0.0502 | 0.1851 | 0.967 | 0.958 | 0.25 | 11.5× | 87.7% | 26.8 ms |
| `06_architectural_arches` | `640×480` | 0.0366 | 0.1481 | 0.968 | 0.823 | 0.23 | 13.6× | 86.9% | 23.3 ms |
| `07_botanical_leaf_veins` | `640×480` | 0.0475 | 0.0847 | 0.990 | 0.902 | 0.20 | 26.4× | 80.8% | 18.8 ms |
| `08_full_1080p_plate_stress` | `1920×1080` | 0.0660 | 0.1536 | 0.963 | 0.656 | 0.15 | 41.3× | 95.5% | 140.9 ms |

## Tier B — Real Public-Domain Plates (Copperplate `5.5 px` Bench)

Verified Wikimedia Commons Public Domain works (full attribution in [`bench/real_plates/ATTRIBUTION.md`](bench/real_plates/ATTRIBUTION.md)):

| Plate | Resolution | Tone RMSE | SSIM | Strokes | Cubics | C99 Time | WASM Time (normal / `nice -n 10`) |
|---|---|---:|---:|---:|---:|---:|---:|
| `lincoln_1863` (Alexander Gardner, 1863) | `800×960` | 0.0429 | 0.922 | 1,601 | 7,647 | 82.0 ms | 57.4 ms / 65.8 ms |
| `pearl_earring_vermeer` (Johannes Vermeer, c. 1665) | `800×940` | 0.0587 | 0.815 | 1,450 | 7,118 | 86.2 ms | 68.9 ms / 75.6 ms |
| `statue_of_liberty` (Wikimedia Commons PD) | `760×960` | 0.0326 | 0.956 | 1,319 | 5,138 | 66.6 ms | 56.9 ms / 57.2 ms |

## 0-ULP 3-Way Parity, 1080p WASM, Studio QA & Independent CNC-Safety Audit

- **Freestanding WASM size:** **`31.4 KiB`** (`32,141` bytes, `clang --target=wasm32 -Os -msimd128 -mbulk-memory -ffp-contract=off -nostdlib`, zero runtime imports).
- **1080p WASM runtime (`node scripts/bench_wasm_1080p.mjs`):** **`94.0 ms`** median at normal priority / **`113.7 ms`** median under `nice -n 10` (`7.4×–8.9×` faster than `840.5 ms`, including Shi-Tomasi adaptive detail map and CSR Voronoi modulation; E-core background scheduling under load can reach `~157 ms`), matching Python/C99 exactly on stroke & cubic count (**`642` strokes, `2,803` cubics** across `2,073,600` pixels).
- **0-ULP 3-way parity (`pytest tests/test_burin_vec.py` 6/6 + `npm test` 4/4):** Native Python/C99, `31.4 KiB` WASM-SIMD128, and pure TypeScript match to **`0.0` ULP** across `tx`, `ty`, `coh`, `tone`, and `detail` (including Flow Guides, Detail Brushes, Invert Tone, `62°` lozenges, perpendicular-cone Voronoi modulation, and duty-cycle stipple) and emit **byte-identical** outputs across Ribbon/PowerStroke SVG, Plotter SVG, `burin-vec/v1` JSON, and all **4 CNC dialects** (`GRBL .nc`, `LinuxCNC .ngc`, `Mach3/4 .tap`, `ShopBot OpenSBP .sbp` in metric & imperial).
### Studio checks

The Playwright runner drives a 1280×900 desktop and a 390×844 touch viewport. It records steps, control bounds, canvas samples, screenshots, download hashes and browser errors in `bench/results/studio_qa/`. The phone uses a scrolling control sheet. The runner checks for horizontal overflow, obscured controls and touch targets smaller than 44×44 px.

- Both flows start with the 800×960 Lincoln portrait, 3.6 px pitch, 3,889 strokes and the 32,141-byte WASM-SIMD128 module. They cover four presets, four views, both brushes, undo, invert, five stocks, three bit angles, the lamp, the tear-out map and file input.
- Each viewport exports 17 files for comparison. Proof and Plate each supply two SVGs, one PNG and four controller files. Paths and Split supply one PNG each. A multi-pass inch job tests whether moving focus through the work order changes unedited values.
- The moving lamp uses cached surface normals and material coefficients. The PNG exporter computes full-precision shading. A separate comparison checks the moving preview against its PNG and verifies that resetting the lamp restores the original PNG bytes.

### CNC audit

- **Fresh Zero-Context Independent Audit (`17/17` findings resolved):**
  - Added ShopBot OpenSBP runtime unit-mismatch guard (`IF %(25)=0/1 THEN GOTO UNIT_ERR` + `UNIT_ERR:` + `PAUSE 4` + `rapid_mm_min` `JS` + `C6` macro comment), bounded `stepdown >= 0.05 mm` / `<= 64` passes (DoS fix), fail-safe spindle OFF (`0`) on invalid/negative/NaN/bool RPM + `60,000` RPM upper cap, strict `ValueError`/`RangeError` on unknown `units`/`controller`, `NaN` stroke coordinate rejection (no origin plunge), Z-safe pass merging (`d² <= 1e-4` or surface-safe `z >= -0.05`), empty-toolpath zero-motion output, GRBL `G54`, LinuxCNC `G80` + `G64 P0.025`/`P0.001`, Mach3 `G64`, physically consistent `min_ridge` tear-out thresholds matching the mm-calibrated Chamfer heatmap, float bbox clamp + overflow-safe normalization on huge brush coords (`1e12`/`1e38`), `BV_MAX_PIXELS = 33,554,432` WASM heap cap, strict `computeDetailMapWasm` bounds checks, NaN-safe `bv_clampf`/RK2 bounds, `0`-ULP `mIdeal`/`fitCubicsTs`/`eff_gate` parity, and multi-touch pointer tracking with Escape cancellation.

## Reproducing

```bash
./scripts/build_wasm.sh
(cd packages/burin-vec-core && npm run build && npm test)
./scripts/build_web.sh
pytest -v tests/test_burin_vec.py
python3 bench/run_gate1.py
node scripts/bench_wasm_1080p.mjs
node tests/playwright_studio_qa.mjs
```

The Studio test uses Playwright for Node and Chromium. Install the browser with `npx playwright install chromium` or set `CHROMIUM_EXECUTABLE` to the installed browser. See `bench/results/studio_qa/qa_report.json` for the interaction flows and export hashes. To compare with saved downloads, set `BURIN_BASELINE_DIR` to a directory containing the raw files named by export ID and a `baseline.json` map from each ID to `{name, bytes, sha256}`. Use the same Chromium version for both runs.

### Reproduce the Studio film

Install Python Playwright, Pillow 10.1 or newer, and FFmpeg with libx264. The renderer serves the local Studio on loopback, drives the controls and captures the actual download. It writes the MP4 and poster to `docs/assets/`. The optional review directory receives decoded frames, contact sheets and the action log.

```bash
python3 -m playwright install chromium
python3 scripts/render_showcase_video.py --review-dir bench/results/studio_qa/film
```

## Known Limitations

- Very high-frequency fine text or sub-pitch micro-texture (`< 1.5 × pitch`) cannot be resolved by single-pitch streamlines; lower `--pitch` (e.g. `3.2–3.8 px` / Banknote preset) or paint a Detail Brush stroke over the focus zone.
- Multi-controller CNC outputs (`GRBL`, `LinuxCNC`, `Mach3/4`, `ShopBot OpenSBP`) and Inkscape PowerStroke LPEs have been validated structurally against controller/SVG specs, Chromium's XML SVG DOM parser, and automated safety regressions; live physical CNC spindle cutting has not yet been performed — always verify work zero and air-cut or scrap-test first.
