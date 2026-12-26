#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="${VST3_SDK:-/tmp/vst3sdk}"
OUT="${1:-$ROOT/native/bin}"
mkdir -p "$OUT"

if [[ ! -f "$SDK/public.sdk/source/vst/hosting/module.cpp" ]]; then
  echo "VST3 SDK not found at $SDK" >&2
  exit 1
fi

if [[ ! -f /tmp/vst3build/lib/Release/libsdk_hosting.a ]]; then
  cmake -S "$SDK" -B /tmp/vst3build -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=g++ -DCMAKE_C_COMPILER=gcc \
    -DSMTG_ENABLE_VSTGUI_SUPPORT=OFF -DSMTG_ENABLE_VST3_PLUGIN_EXAMPLES=OFF -DSMTG_ENABLE_VST3_HOSTING_EXAMPLES=OFF -DSMTG_RUN_VST_VALIDATOR=OFF
  cmake --build /tmp/vst3build --target sdk_hosting sdk_common -j"$(nproc)"
fi

g++ -std=c++17 -O2 -fPIC \
  -I"$SDK" \
  "$ROOT/native/vst-host/main.cpp" \
  "$ROOT/native/vst-host/editor_linux.cpp" \
  "$SDK/public.sdk/source/vst/hosting/plugprovider.cpp" \
  "$SDK/public.sdk/source/vst/hosting/module_linux.cpp" \
  /tmp/vst3build/lib/Release/libsdk_hosting.a \
  /tmp/vst3build/lib/Release/libsdk_common.a \
  /tmp/vst3build/lib/Release/libbase.a \
  /tmp/vst3build/lib/Release/libpluginterfaces.a \
  -ldl -lpthread -lX11 -o "$OUT/argon-vst-host"

echo "built $OUT/argon-vst-host"
