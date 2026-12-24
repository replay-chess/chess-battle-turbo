#!/bin/bash
# Installs the last build in your simulator and starts it. Builds first when there is none, or with --build.
#   scripts/run-sim.sh [--build] [--size ipad] [--route /train/bank] [--fixtures member-default] [-- more launch arguments]
#   --route  a web path, or "app:account" for a screen without one (AppRoute+Debug.swift)
#   --local  the server on this Mac (scripts/native/dev-server.sh) instead of the dev site
#   --as D   signs in as this E2E user with a one-time ticket (scripts/native/rig/README.md); whoever is there leaves first
#   scripts/run-sim.sh --release       gives the simulator back; always do it when you are done
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
need_xcode
arguments=() build=no who=""
while [ $# -gt 0 ]; do
  case "$1" in
    --build) build=yes ;;
    --size) export RC_SIZE="$2" && shift ;;
    --route) arguments+=(-RCRoute "$2") && shift ;;
    --fixtures) arguments+=(-RCFixtures "$2") && shift ;;
    --local) arguments+=(-RCServer local) ;;
    --as) who="$2" && shift ;;
    --release)
      if [ -x "$FARM" ]; then "$FARM" release "$RC_AGENT"; else xcrun simctl delete "rc-$RC_AGENT"; fi
      exit 0
      ;;
    --) shift && arguments+=("$@") && break ;;
    *) die "unknown option $1" ;;
  esac
  shift
done
if [ $build = yes ] || [ ! -d "$(app_path)" ]; then "$IOS_DIR/scripts/build.sh"; fi
device="$(simulator)"
xcrun simctl install "$device" "$(app_path)"
if [ -n "$who" ]; then
  SIMCTL_CHILD_RC_SIGN_IN_TICKET="$(rig_ticket "$who")"
  export SIMCTL_CHILD_RC_SIGN_IN_TICKET
fi
xcrun simctl launch --terminate-running-process "$device" "$(bundle_id)" ${arguments[@]+"${arguments[@]}"} >&2
echo "$device"
