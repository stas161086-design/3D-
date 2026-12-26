#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="${VST3_SDK:-/tmp/vst3sdk}"
OUT="${1:-$ROOT/native/bin/win}"
BUILD="${VST3_WIN_BUILD:-/tmp/vst3build-win}"
mkdir -p "$OUT"

if [[ ! -f "$SDK/public.sdk/source/vst/hosting/module_win32.cpp" ]]; then
  echo "VST3 SDK not found at $SDK" >&2
  exit 1
fi

if [[ ! -f "$BUILD/lib/Release/libsdk_hosting.a" ]]; then
  cmake -S "$SDK" -B "$BUILD" \
    -DCMAKE_SYSTEM_NAME=Windows \
    -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc \
    -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++ \
    -DCMAKE_RC_COMPILER=x86_64-w64-mingw32-windres \
    -DCMAKE_BUILD_TYPE=Release \
    -DSMTG_ENABLE_VSTGUI_SUPPORT=OFF \
    -DSMTG_ENABLE_VST3_PLUGIN_EXAMPLES=OFF \
    -DSMTG_ENABLE_VST3_HOSTING_EXAMPLES=OFF \
    -DSMTG_RUN_VST_VALIDATOR=OFF \
    -DSMTG_CREATE_PLUGIN_LINK=OFF
  cmake --build "$BUILD" --target sdk_hosting sdk_common base pluginterfaces -j"$(nproc)"
fi

x86_64-w64-mingw32-g++ -std=c++17 -O2 -static -static-libgcc -static-libstdc++ \
  -I"$SDK" \
  "$ROOT/native/vst-host/main.cpp" \
  "$ROOT/native/vst-host/editor_win.cpp" \
  "$SDK/public.sdk/source/vst/hosting/plugprovider.cpp" \
  "$SDK/public.sdk/source/vst/hosting/module_win32.cpp" \
  "$BUILD/lib/Release/libsdk_hosting.a" \
  "$BUILD/lib/Release/libsdk_common.a" \
  "$BUILD/lib/Release/libbase.a" \
  "$BUILD/lib/Release/libpluginterfaces.a" \
  -lole32 -lshell32 -lshlwapi -luuid -ladvapi32 -lgdi32 -luser32 \
  -o "$OUT/argon-vst-host.exe"

echo "built $OUT/argon-vst-host.exe"
