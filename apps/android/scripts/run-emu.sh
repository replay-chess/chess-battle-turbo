#!/usr/bin/env bash
# scripts/run-emu.sh [-b debug|staging|release] [-f <fixture scenario>] [-k <socket script>] [-r <web path>] [-l] [-t <letter>] [-n]
#   Installs the app and starts it. -n: do not build, take the APK that is there. The debug build only: -f, -k, -r,
#   -l asks the server on this Mac instead of dev, -t signs the E2E user with this letter in (scripts/native/rig).
#   Phone: ANDROID_SERIAL, or the only one connected, or a headless emulator "rc_phone" that this script starts
#   (stop it with: adb -s emulator-5580 emu kill). On a Mac with the farm, lease one instead and set ANDROID_SERIAL.
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
kind=debug; fixtures=; script=; route=; server=; letter=; build=1
while getopts "b:f:k:r:lt:n" option; do
  case "$option" in
    b) kind="$OPTARG" ;;
    f) fixtures="$OPTARG" ;;
    k) script="$OPTARG" ;;
    r) route="$OPTARG" ;;
    l) server=local ;;
    t) letter="$OPTARG" ;;
    n) build= ;;
    *) sed -n '2,6p' "$0"; exit 64 ;;
  esac
done

if [ -n "$build" ]; then "$ROOT/scripts/build.sh" "$kind" -q; fi

AVD=rc_phone
PORT=5580
if [ -z "${ANDROID_SERIAL:-}" ] && ! "$ADB" devices | awk '$2 == "device"' | grep -q .; then
  if [ -x "$FARM" ]; then
    echo "This Mac shares its emulators. Lease one and pass it on:" >&2
    echo "  $FARM acquire android <your name>    prints SERIAL=..." >&2
    echo "  ANDROID_SERIAL=<serial> scripts/run-emu.sh" >&2
    exit 75
  fi
  "$ROOT/scripts/create-avd.sh"
  nohup "$ANDROID_HOME/emulator/emulator" -avd "$AVD" -port "$PORT" -no-window -no-audio -no-boot-anim >/dev/null 2>&1 &
  export ANDROID_SERIAL="emulator-$PORT"
  for _ in $(seq 1 180); do
    if [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; then break; fi
    sleep 1
  done
fi
pick_phone

apk="$(ls "$ROOT"/app/build/outputs/apk/"$kind"/*.apk | head -1)"
# Android 17 restarts an app that is updated while it is on the screen, with its plain launcher intent. That would throw
# away the start below and its route, so the app is stopped first.
"$ADB" shell am force-stop "$APP_ID"
"$ADB" install -r -d "$apk" >/dev/null
start=(am start -W -S -n "$APP_ID/$ACTIVITY")
if [ -n "$fixtures" ]; then start+=(--es rc_fixtures "'$fixtures'"); fi
if [ -n "$script" ]; then start+=(--es rc_socket "'$script'"); fi
if [ -n "$route" ]; then start+=(--es rc_route "'$route'"); fi
if [ -n "$server" ]; then start+=(--es rc_server "$server"); fi
# The ticket works once and only in Clerk's development instance. It is not printed.
if [ -n "$letter" ]; then
  ticket="$("$ROOT/../../scripts/native/rig/rig" ticket "$letter")"
  start+=(--es rc_ticket "'$ticket'")
fi
"$ADB" shell "${start[*]}"
