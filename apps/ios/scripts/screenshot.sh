#!/bin/bash
# Takes a screenshot of one screen of the last build, to compare it with a reference picture.
#   scripts/screenshot.sh --route /train/bank --out /path/bank.png [--fixtures member-default | --live | --local] [--dark] [--landscape]
#                         [--text accessibility-extra-extra-extra-large] [--contrast] [--wait 2] [--zoom x,y,w,h]
#                         [--size phone|small|large|ipad] [--socket draw-offer]
#   --route  a web path, or a screen that has none: app:account, app:paywall/trial_used, app:signIn … (AppRoute+Debug.swift)
#   --wait   seconds after the first screen is there
#   --landscape  for the ipad and unfolded sizes; phones stay upright
#   --live   no fixtures: the dev site and whoever is signed in (scripts/run-sim.sh --as D)
#   --local  the same with the server on this Mac
#   --socket the story of the fixture socket (packages/native-fixtures), with --fixtures
#   --zoom   also writes <out>-zoom.png: that part of the screen (in points) at 4x with hard pixels, to judge edges
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
need_xcode
route=/home out="" fixtures=member-default server="" appearance=light text=large contrast=disabled wait=2 zoom="" landscape=no socket=""
while [ $# -gt 0 ]; do
  case "$1" in
    --route) route="$2" && shift ;;
    --out) out="$2" && shift ;;
    --fixtures) fixtures="$2" && shift ;;
    --live) fixtures="" ;;
    --local) fixtures="" server=local ;;
    --dark) appearance=dark ;;
    --text) text="$2" && shift ;;
    --contrast) contrast=enabled ;;
    --landscape) landscape=yes ;;
    --size) export RC_SIZE="$2" && shift ;;
    --socket) socket="$2" && shift ;;
    --wait) wait="$2" && shift ;;
    --zoom) zoom="$2" && shift ;;
    *) die "unknown option $1" ;;
  esac
  shift
done
[ -n "$out" ] || die "--out is missing"
turn() { # builds the UI tests, so the first time takes a while
  RC_UDID="$device" "$IOS_DIR/scripts/test.sh" --ui "DeviceTool/$1" 2>/dev/null || die "cannot turn the device, see $LOG_DIR/$RC_AGENT-test.log"
}
[ -d "$(app_path)" ] || "$IOS_DIR/scripts/build.sh"
device="$(simulator)"
xcrun simctl ui "$device" appearance "$appearance"
xcrun simctl ui "$device" content_size "$text"
xcrun simctl ui "$device" increase_contrast "$contrast"
xcrun simctl status_bar "$device" override --time 9:41 --batteryState discharging --batteryLevel 100 --cellularBars 4 --wifiBars 3 --dataNetwork wifi
[ $landscape = no ] || turn testLandscape
xcrun simctl install "$device" "$(app_path)"
arguments=(-RCRoute "$route")
[ -z "$fixtures" ] || arguments+=(-RCFixtures "$fixtures")
[ -z "$socket" ] || arguments+=(-RCSocket "$socket")
[ -z "$server" ] || arguments+=(-RCServer "$server")
# A debug build says when its first screen is there (ReplayChess/App/Debug.swift); the first start after an install is slow.
/usr/bin/timeout 60 xcrun simctl spawn "$device" notifyutil -1 "$(bundle_id).ready" >/dev/null &
ready=$!
sleep 0.5
xcrun simctl launch --terminate-running-process "$device" "$(bundle_id)" "${arguments[@]}" >/dev/null
wait $ready || say "the app did not say that it is ready"
sleep "$wait"
mkdir -p "$(dirname "$out")"
xcrun simctl io "$device" screenshot --type=png "$out" >/dev/null 2>&1
if [ -n "$zoom" ]; then
  IFS=, read -r x y w h <<<"$zoom"
  s="$(scale_of "$device")"
  "$IOS_DIR/scripts/zoom.swift" "$out" "${out%.png}-zoom.png" $((x * s)) $((y * s)) $((w * s)) $((h * s)) 4
fi
[ $landscape = no ] || turn testPortrait
# The next person gets a simulator in its usual state.
xcrun simctl ui "$device" content_size large
xcrun simctl ui "$device" increase_contrast disabled
echo "$out"
