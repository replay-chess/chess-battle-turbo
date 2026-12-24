# Read by the other scripts. Finds the JDK, the SDK, the farm of this Mac (when there is one) and the phone to use.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BREW_JDK=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
if [ -d "$BREW_JDK" ]; then export JAVA_HOME="$BREW_JDK"; fi
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$ANDROID_HOME/platform-tools/adb"
APP_ID=tech.playchess.app
ACTIVITY=tech.playchess.replaychess.MainActivity
FARM="$HOME/.config/replay-chess/build/native/bin/farm"

# Several builds share one Mac: with the farm installed a build waits for its turn.
gradle_run() {
  cd "$ROOT"
  if [ -x "$FARM" ]; then "$FARM" run android-build -- ./gradlew "$@"; else ./gradlew "$@"; fi
}

# The phone: ANDROID_SERIAL, or the only one connected.
pick_phone() {
  if [ -z "${ANDROID_SERIAL:-}" ]; then
    local phones
    phones="$("$ADB" devices | awk '$2 == "device" { print $1 }')"
    if [ "$(printf '%s\n' "$phones" | grep -c .)" != 1 ]; then
      echo "Set ANDROID_SERIAL to one of these:" >&2
      printf '%s\n' "${phones:-(no phone is connected; scripts/run-emu.sh starts an emulator)}" >&2
      exit 1
    fi
    ANDROID_SERIAL="$phones"
  fi
  export ANDROID_SERIAL
}
