#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="$ROOT/native/asio-sdk"
OUT="${1:-$ROOT/native/bin/win}"
mkdir -p "$OUT"

x86_64-w64-mingw32-g++ -std=c++17 -O2 -static -static-libgcc -static-libstdc++ \
  -DWINDOWS -D_WIN32_WINNT=0x0601 \
  -I"$SDK" \
  -I"$SDK/host" \
  "$ROOT/native/asio-host/main.cpp" \
  "$SDK/common/asio.cpp" \
  "$SDK/common/combase.cpp" \
  "$SDK/host/asiodrivers.cpp" \
  "$SDK/host/pc/asiolist.cpp" \
  -lole32 -lwinmm -ladvapi32 -luuid -luser32 -lgdi32 \
  -o "$OUT/argon-asio-host.exe"

echo "built $OUT/argon-asio-host.exe"
