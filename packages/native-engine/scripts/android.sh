#!/usr/bin/env bash
# Builds the engine for the three Android ABIs with the NDK, checks the 16 KB alignment, and, when a device serial is
# given, runs the bench and the tests on that device.
#
#   scripts/android.sh                    build and check
#   scripts/android.sh emulator-5554      the same, then run on the device (arm64-v8a)
set -euo pipefail
cd "$(dirname "$0")/.."

SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
NDK="${ANDROID_NDK_HOME:-$SDK/ndk/28.2.13676358}"
CMAKE="$(ls -d "$SDK"/cmake/*/bin | sort -V | tail -1)"
TOOLS="$(ls -d "$NDK"/toolchains/llvm/prebuilt/*/bin | head -1)"

for abi in arm64-v8a armeabi-v7a x86_64; do
  dir="build/android-$abi"
  "$CMAKE/cmake" -S . -B "$dir" -G Ninja -DCMAKE_MAKE_PROGRAM="$CMAKE/ninja" -DCMAKE_C_FLAGS=-Werror \
    -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" -DANDROID_ABI="$abi" -DANDROID_PLATFORM=android-26 >"$dir.log" 2>&1 ||
    { cat "$dir.log"; exit 1; }
  "$CMAKE/cmake" --build "$dir" >"$dir.log" 2>&1 || { cat "$dir.log"; exit 1; }
  align="$("$TOOLS/llvm-readelf" -l "$dir/rc-uci" | awk '/LOAD/ {print $NF}' | sort -u)"
  [ "$align" = 0x4000 ] || { echo "$abi: segments aligned to $align, not 16 KB"; exit 1; }
  echo "$abi: built, segments aligned to 16 KB"
done

if [ $# -gt 0 ]; then
  adb=("$SDK/platform-tools/adb" -s "$1")
  on=/data/local/tmp/rc-engine
  "${adb[@]}" shell mkdir -p "$on"
  "${adb[@]}" push build/android-arm64-v8a/rc-uci build/android-arm64-v8a/rc-engine-test "$on/" >/dev/null
  "${adb[@]}" shell "cd $on && ./rc-uci bench && ./rc-engine-test && ./rc-engine-test fuzz 2000; code=\$?; rm -r $on; exit \$code"
fi
