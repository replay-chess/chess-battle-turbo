#!/bin/bash
# Builds the app for the simulator.
#   scripts/build.sh            RC_CONFIG=Release scripts/build.sh
#   scripts/build.sh --device   a device build without signing: catches what the simulator forgives
#   scripts/build.sh --mac      only the package, for the Mac: the fastest check of logic (about 10 s after the first time)
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
need_xcode
case "${1:-}" in
  --mac)
    cd "$PACKAGE_DIR"
    logged "$RC_AGENT-mac-build" in_farm heavy swift build --build-tests --jobs "$RC_JOBS" --scratch-path "$DERIVED/spm"
    ;;
  --device | "")
    "$IOS_DIR/scripts/generate.sh"
    use_packages app
    destination="generic/platform=iOS Simulator"
    [ "${1:-}" != "--device" ] || destination="generic/platform=iOS"
    signing=()
    [ "${1:-}" != "--device" ] || signing=(CODE_SIGNING_ALLOWED=NO)
    # One architecture is enough on this Mac, and half the work.
    logged "$RC_AGENT-build-$RC_CONFIG" in_farm ios-build xcodebuild build -project "$IOS_DIR/ReplayChess.xcodeproj" -scheme "$APP_SCHEME" \
      -configuration "$RC_CONFIG" -destination "$destination" "${xcode_flags[@]}" ARCHS=arm64 ONLY_ACTIVE_ARCH=NO ${signing[@]+"${signing[@]}"}
    ;;
  *) die "unknown option $1" ;;
esac
