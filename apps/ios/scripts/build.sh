#!/bin/bash
# Builds the app for the simulator.
#   scripts/build.sh            RC_CONFIG=Release scripts/build.sh
#   scripts/build.sh --device   a device build without signing: catches what the simulator forgives
#   scripts/build.sh --tests    the app with its unit and UI tests, before you take a simulator: then `RC_BUILT=yes scripts/test.sh …`
#   scripts/build.sh --package  the package with its tests, for the simulator: then `RC_BUILT=yes scripts/test.sh --package …`
#   scripts/build.sh --mac      only the package, for the Mac: the fastest check of logic (about 10 s after the first time)
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
need_xcode
case "${1:-}" in
  --mac)
    cd "$PACKAGE_DIR"
    logged "$RC_AGENT-mac-build" in_farm heavy swift build --build-tests --jobs "$RC_JOBS" --scratch-path "$DERIVED/spm"
    ;;
  --package)
    cd "$PACKAGE_DIR"
    use_packages kit
    logged "$RC_AGENT-package-build" in_farm ios-build xcodebuild build-for-testing -scheme ReplayKit \
      -destination "generic/platform=iOS Simulator" "${xcode_flags[@]}" ARCHS=arm64 ONLY_ACTIVE_ARCH=NO
    ;;
  --device | --tests | "")
    "$IOS_DIR/scripts/generate.sh"
    use_packages app
    destination="generic/platform=iOS Simulator"
    [ "${1:-}" != "--device" ] || destination="generic/platform=iOS"
    signing=()
    [ "${1:-}" != "--device" ] || signing=(CODE_SIGNING_ALLOWED=NO)
    action=build
    [ "${1:-}" != "--tests" ] || action=build-for-testing
    # One architecture is enough on this Mac, and half the work.
    logged "$RC_AGENT-build-$RC_CONFIG" in_farm ios-build xcodebuild "$action" -project "$IOS_DIR/ReplayChess.xcodeproj" -scheme "$APP_SCHEME" \
      -configuration "$RC_CONFIG" -destination "$destination" "${xcode_flags[@]}" ARCHS=arm64 ONLY_ACTIVE_ARCH=NO ${signing[@]+"${signing[@]}"}
    ;;
  *) die "unknown option $1" ;;
esac
