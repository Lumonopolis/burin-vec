#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLANG="/opt/homebrew/opt/llvm/bin/clang"
WASMLD="/opt/homebrew/opt/lld/bin/wasm-ld"
if [ ! -x "$CLANG" ]; then CLANG="$(command -v clang)"; fi
if [ ! -x "$WASMLD" ]; then WASMLD="$(command -v wasm-ld)"; fi

SRC="$ROOT/python/burin_vec/_accel.c"
OBJ="$(mktemp "${TMPDIR:-/tmp}/burin_vec_accel.XXXXXX.o")"
trap 'rm -f "$OBJ"' EXIT
OUT="$ROOT/packages/burin-vec-core/src/burin_vec_accel.wasm"
mkdir -p "$(dirname "$OUT")"

"$CLANG" --target=wasm32 -Os -msimd128 -mbulk-memory -ffp-contract=off -std=c99 -nostdlib -fno-builtin -Wall -Wextra -c "$SRC" -o "$OBJ"
"$WASMLD" --no-entry --strip-all --gc-sections \
  --export=bv_wasm_mark \
  --export=bv_wasm_reset \
  --export=bv_wasm_alloc \
  --export=bv_compute_etf \
  --export=bv_apply_flow_guides \
  --export=bv_compute_detail_map \
  --export=bv_trace_streamlines \
  --export=bv_fit_cubics \
  --export=bv_modulate_and_fit \
  --export=bv_sort_strokes_tsp \
  --initial-memory=4194304 \
  "$OBJ" -o "$OUT"
chmod 644 "$OUT"
ls -la "$OUT"
WASM_BYTES=$(wc -c < "$OUT" | tr -d ' ')
echo "WASM size: ${WASM_BYTES} bytes ($(awk "BEGIN{printf \"%.2f\", $WASM_BYTES/1024}") KB)"
