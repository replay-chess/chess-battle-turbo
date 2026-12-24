# Shared by the scripts of this folder. Source it, do not run it.
#
#   RC_AGENT   the name of your build folder and your simulator lease (default: the name of your git worktree). Set it only
#              when a second agent works in the same worktree
#   RC_JOBS    compile jobs at once (default 6: two builds share this Mac)
#   RC_SIZE    phone | small (375 pt) | large | ipad: which simulator the farm gives (default phone)
#   RC_UDID    use this simulator
#   RC_CONFIG  Debug | Staging | Release (default Debug)

set -euo pipefail

IOS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_DIR="$IOS_DIR/Packages/ReplayKit"
WORKTREE="$(git -C "$IOS_DIR" rev-parse --show-toplevel 2>/dev/null || echo "$IOS_DIR/replaychess")"
RC_AGENT="${RC_AGENT:-$(basename "$WORKTREE")}"
RC_JOBS="${RC_JOBS:-6}"
RC_CONFIG="${RC_CONFIG:-Debug}"
RC_HOME="${RC_HOME:-$HOME/.config/replay-chess/build/native}"
LOG_DIR="$RC_HOME/logs"
DERIVED="$RC_HOME/dd/$RC_AGENT"
APP_SCHEME="ReplayChess"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

mkdir -p "$LOG_DIR" "$DERIVED"

say() { printf '%s\n' "$*" >&2; }
die() { say "error: $*"; exit 1; }

# Xcode is installed and its licence accepted. xcodebuild can hang here, so the check has a limit.
need_xcode() {
  /usr/bin/timeout 60 xcodebuild -checkFirstLaunchStatus >/dev/null 2>&1 ||
    die "Xcode is not ready (licence or first launch). The owner runs: sudo xcodebuild -runFirstLaunch"
}

# Runs a build command, keeps its output in a log and shows only what matters.
#   logged <log name> <command…>
logged() {
  local log="$LOG_DIR/$1.log" status=0
  shift
  "$@" >"$log" 2>&1 || status=$?
  # Our own files only: warnings of other packages are not ours to fix. Ignores the colours of `swift build`.
  perl -pe 's{\e\[[0-9;]*m}{}g; s{\e\]8;;.*?\e\\}{}g' "$log" | grep -E "^/.*(error|warning): |^(error|xcodebuild: error): |✘|failed - |: error: |Test run with|Executed [0-9]+ tests|\*\* .* \*\*" |
    grep -vE "/(checkouts|SourcePackages)/|Executed 0 tests" | sort -u | awk '/warning: /{ if (++n > 15) next } { print }' | head -60 >&2 || true
  [ $status -eq 0 ] || say "failed ($status), log: $log"
  [ $status -ne 0 ] || say "ok, log: $log"
  return $status
}

# --- What every xcodebuild gets -----------------------------------------------------------------------------------------
#
# Shared by all worktrees of this Mac, so that a new one does not start from nothing:
#   spm/<app|kit>-<hash>   the other packages, one folder per list of versions. 4 GB, most of it Sentry's archives.
#   compile-cache          results of the compiler (Xcode's compilation cache). The other packages are compiled once per Mac;
#                          our own modules once per worktree, because their paths differ. RC_CACHE=no builds without it.
RESOLVED_APP="$IOS_DIR/Config/Package.resolved"
RESOLVED_KIT="$PACKAGE_DIR/Package.resolved"
xcode_flags=()
# use_packages app|kit: fills xcode_flags. "app" is the project, "kit" the package alone. They never share a folder: each
# would throw away what only the other one needs.
use_packages() {
  local resolved="$RESOLVED_APP" folder what=(-project "$IOS_DIR/ReplayChess.xcodeproj" -scheme "$APP_SCHEME")
  if [ "$1" = kit ]; then resolved="$RESOLVED_KIT" what=(-scheme ReplayKit); fi
  folder="$RC_HOME/spm/$1-$(shasum -a 256 "$resolved" | cut -c1-12)"
  if [ ! -f "$folder/.complete" ]; then
    mkdir -p "$folder"
    say "fetching packages into $folder (once per Mac)"
    # One at a time; who waited finds them there.
    lockf -k "$folder.lock" bash -c '[ -f "$0/.complete" ] || { "$@" && touch "$0/.complete"; }' "$folder" \
      xcodebuild -resolvePackageDependencies "${what[@]}" -derivedDataPath "$DERIVED" -clonedSourcePackagesDirPath "$folder" \
      -onlyUsePackageVersionsFromResolvedFile >"$LOG_DIR/$RC_AGENT-packages.log" 2>&1 || die "packages, see $LOG_DIR/$RC_AGENT-packages.log"
  fi
  xcode_flags=(
    -derivedDataPath "$DERIVED" -clonedSourcePackagesDirPath "$folder" -onlyUsePackageVersionsFromResolvedFile -skipPackageUpdates
    -jobs "$RC_JOBS" -skipMacroValidation -skipPackagePluginValidation)
  [ "${RC_CACHE:-yes}" != no ] || return 0
  # Paths are part of what the cache compares, so the two folders that differ per worktree get a neutral name, and the
  # index (its path differs too, and only the editor reads it) is off. Never map the source folder: `#filePath` would change
  # with it, and the snapshot tests and the fixtures of the package tests find their files by it.
  local map="$DERIVED=/^dd"
  [ "$1" = kit ] || map="$map $IOS_DIR/ReplayChess.xcodeproj=/^project"
  xcode_flags+=(
    COMPILATION_CACHE_ENABLE_CACHING=YES "COMPILATION_CACHE_CAS_PATH=$RC_HOME/compile-cache" COMPILER_INDEX_STORE_ENABLE=NO
    SWIFT_ENABLE_PREFIX_MAPPING=YES "SWIFT_OTHER_PREFIX_MAPPINGS=$map"
    CLANG_ENABLE_PREFIX_MAPPING=YES "CLANG_OTHER_PREFIX_MAPPINGS=$map")
}

app_path() { echo "$DERIVED/Build/Products/$RC_CONFIG-iphonesimulator/ReplayChess.app"; }

# The bundle id is written in Config/Base.xcconfig and nowhere else.
bundle_id() { sed -n 's/^RC_BUNDLE_ID *= *//p' "$IOS_DIR/Config/Base.xcconfig"; }

# On the shared Mac, simulators and heavy builds go through the farm (ARCHITECTURE §5.2). Without it the scripts take a
# simulator of your own and build at once.
FARM="$RC_HOME/bin/farm"
in_farm() { # <pool> <command…>
  local pool="$1"
  shift
  if [ -x "$FARM" ]; then "$FARM" run "$pool" -- "$@"; else "$@"; fi
}

# The identifier of a booted simulator: RC_UDID, or the farm's lease for RC_AGENT (renewed by each call; give it back
# with `scripts/run-sim.sh --release`), or a simulator named "rc-<agent>" that is made when it is missing.
simulator() {
  local id name="rc-$RC_AGENT" answer
  if [ -n "${RC_UDID:-}" ]; then echo "$RC_UDID" && return; fi
  if [ -x "$FARM" ]; then
    answer="$("$FARM" acquire ios "$RC_AGENT" "${RC_SIZE:-phone}")" || { say "no simulator is free, try again later"; exit 75; }
    sed -n 's/^UDID=//p' <<<"$answer"
    return
  fi
  id="$(xcrun simctl list devices available -j | /usr/bin/python3 -c '
import json, sys
print(next((d["udid"] for ds in json.load(sys.stdin)["devices"].values() for d in ds if d["name"] == sys.argv[1]), ""))' "$name")"
  if [ -z "$id" ]; then
    id="$(xcrun simctl create "$name" "${RC_DEVICE:-iPhone 17 Pro}")" ||
      die "Cannot make a simulator. Is there a runtime? xcodebuild -downloadPlatform iOS"
  fi
  xcrun simctl boot "$id" 2>/dev/null || true
  xcrun simctl bootstatus "$id" -b >/dev/null
  echo "$id"
}

# A one-time sign-in ticket of an E2E user, for RC_SIGN_IN_TICKET. Do not print it.
rig_ticket() {
  "$IOS_DIR/../../scripts/native/rig/rig" ticket "$1" 2>/dev/null | tail -1 || die "no ticket for $1: scripts/native/rig/rig ticket $1"
}

# Pixels per point of a simulator.
scale_of() {
  xcrun simctl list -j | /usr/bin/python3 -c '
import json, plistlib, sys
data = json.load(sys.stdin)
kind = next(d["deviceTypeIdentifier"] for ds in data["devices"].values() for d in ds if d["udid"] == sys.argv[1])
path = next(t["bundlePath"] for t in data["devicetypes"] if t["identifier"] == kind)
print(int(plistlib.load(open(path + "/Contents/Resources/capabilities.plist", "rb"))["capabilities"]["ScreenDimensionsCapability"]["main-screen-scale"]))' "$1"
}
