#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/build_wasm.sh"
TSC="/opt/homebrew/bin/tsc"
if [ ! -x "$TSC" ]; then TSC="$(command -v tsc)"; fi
(cd "$ROOT/packages/burin-vec-core" && "$TSC")
cp "$ROOT/packages/burin-vec-core/src/burin_vec_accel.wasm" "$ROOT/packages/burin-vec-core/dist/"
chmod 644 "$ROOT/packages/burin-vec-core/dist/burin_vec_accel.wasm"

OUT="$ROOT/web/vendor/core"
rm -rf "$OUT"
mkdir -p "$OUT"
cp "$ROOT/packages/burin-vec-core/dist/"*.js "$OUT/"
cp "$ROOT/packages/burin-vec-core/src/burin_vec_accel.wasm" "$OUT/"
chmod 644 "$OUT/burin_vec_accel.wasm"

DEMOS="$ROOT/web/demos"
mkdir -p "$DEMOS"
cp "$ROOT/bench/real_plates/lincoln_1863.png" "$DEMOS/"
cp "$ROOT/bench/real_plates/pearl_earring_vermeer.png" "$DEMOS/"
cp "$ROOT/bench/real_plates/statue_of_liberty.png" "$DEMOS/"
cp "$ROOT/bench/real_plates/ATTRIBUTION.md" "$DEMOS/"

ls -lh "$OUT" "$DEMOS"
