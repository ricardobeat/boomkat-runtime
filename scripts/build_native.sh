#!/usr/bin/env bash
# Builds the native code c3c can't (it compiles C, not C++), before c3c build:
#   - the uws library: vendor/uWebSockets.c3l/<platform>/libuws.a
#   - build/libbkr_shims.a: the runtime's own helpers (the HTTP process pool,
#     spawn, OpenSSL probing and WebCrypto)
# Each step does nothing when its sources haven't changed.
set -euo pipefail
cd "$(dirname "$0")/.."

sh vendor/uWebSockets.c3l/build.sh

OUT=build/libbkr_shims.a
OBJ=build/shims-obj
UWS=vendor/uWebSockets.c3l/upstream # process_pool.cpp uses uSockets internals

if [[ -f "$OUT" && -z "$(find shim scripts/build_native.sh -newer "$OUT" -print -quit)" ]]; then
    exit 0
fi
echo "building $OUT..." >&2
mkdir -p "$OBJ"

if [[ "$(uname -s)" == Darwin ]]; then
    CC=${CC:-clang}
    CXX=${CXX:-clang++}
    SSL=$(brew --prefix openssl@3)
    MIN=$(sed -nE 's/.*"macos-min-version" *: *"([0-9.]+)".*/\1/p' project.json)
    FLAGS=(-O3 -mmacosx-version-min="$MIN" -I"$SSL/include")
else
    CC=${CC:-cc}
    CXX=${CXX:-c++}
    FLAGS=(-O3 -fPIC)
fi
FLAGS+=(-DLIBUS_USE_OPENSSL -I"$UWS/uSockets/src")

"$CXX" "${FLAGS[@]}" -std=c++20 -c shim/process_pool.cpp -o "$OBJ/process_pool.o"
for f in spawn_shim tls_probe subtle; do
    "$CC" "${FLAGS[@]}" -std=c11 -c "shim/$f.c" -o "$OBJ/$f.o"
done
rm -f "$OUT"
ar rcs "$OUT" "$OBJ"/*.o
echo "built $OUT" >&2
