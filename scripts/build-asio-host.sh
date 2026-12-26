#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="$ROOT/native/asio-sdk"
OUT="${1:-$ROOT/native/bin}"
mkdir -p "$OUT"

g++ -std=c++17 -O2 -pthread \
  -I"$SDK" \
  -I"$SDK/driver/asiosample" \
  "$ROOT/native/asio-host/main.cpp" \
  "$SDK/common/asio.cpp" \
  "$SDK/driver/asiosample/asiosmpl.cpp" \
  "$SDK/driver/asiosample/linuxtimer.cpp" \
  "$SDK/driver/asiosample/makesamp.cpp" \
  -o "$OUT/argon-asio-host"

echo "built $OUT/argon-asio-host"
