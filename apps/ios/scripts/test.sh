#!/bin/bash
# Runs tests.
#   scripts/test.sh --mac [filter]         package tests on the Mac: `scripts/test.sh --mac RCDataTests`, or a regular
#                                          expression on "Target.Suite/test"
#   scripts/test.sh --package [target…]    package tests in the simulator (snapshots, UIKit): `… --package RCBoardTests`
#   scripts/test.sh --ui [test…]           UI tests: `… --ui ShellUITests/testTabsKeepTheirState`
#   scripts/test.sh [test…]                the app's unit tests
#   RC_BUILT=yes scripts/test.sh […]       the app's tests as `scripts/build.sh --tests` left them: the simulator is taken for
#                                          the tests alone, and nobody waits for a build slot
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
need_xcode
mode="${1:-}"
only() { # <target prefix> <names…>
  local prefix="$1" n
  shift
  for n in "$@"; do printf -- '-only-testing:%s\n' "$prefix$n"; done
}
# The same as in build.sh, so that a test after a build compiles only the tests.
arch=(ARCHS=arm64 ONLY_ACTIVE_ARCH=NO)
case "$mode" in
  --mac)
    shift
    cd "$PACKAGE_DIR"
    filter=()
    [ $# -eq 0 ] || filter=(--filter "$1")
    logged "$RC_AGENT-mac-test" in_farm heavy swift test --jobs "$RC_JOBS" --scratch-path "$DERIVED/spm" ${filter[@]+"${filter[@]}"}
    ;;
  --package)
    shift
    cd "$PACKAGE_DIR"
    use_packages kit
    device="$(simulator)"
    IFS=$'\n' read -r -d '' -a chosen < <(only "" "$@" && printf '\0') || true
    logged "$RC_AGENT-package-test" in_farm ios-build xcodebuild test -scheme ReplayKit -destination "id=$device" "${xcode_flags[@]}" "${arch[@]}" ${chosen[@]+"${chosen[@]}"}
    ;;
  *)
    target=ReplayChessTests
    if [ "$mode" = "--ui" ]; then target=ReplayChessUITests && shift; fi
    "$IOS_DIR/scripts/generate.sh"
    use_packages app
    device="$(simulator)"
    if [ $# -eq 0 ]; then chosen=("-only-testing:$target"); else
      IFS=$'\n' read -r -d '' -a chosen < <(only "$target/" "$@" && printf '\0') || true
    fi
    run=(in_farm ios-build xcodebuild test)
    [ "${RC_BUILT:-}" != yes ] || run=(xcodebuild test-without-building)
    logged "$RC_AGENT-test" "${run[@]}" -project "$IOS_DIR/ReplayChess.xcodeproj" -scheme "$APP_SCHEME" \
      -destination "id=$device" "${xcode_flags[@]}" "${arch[@]}" "${chosen[@]}"
    ;;
esac
