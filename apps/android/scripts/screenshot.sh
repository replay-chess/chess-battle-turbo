#!/usr/bin/env bash
# scripts/screenshot.sh <file.png> [light|dark]    what the phone shows now; with a theme, that theme is set first
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
file="${1:?file.png}"
pick_phone
case "${2:-}" in
  light) "$ADB" shell cmd uimode night no >/dev/null; sleep 2 ;;
  dark) "$ADB" shell cmd uimode night yes >/dev/null; sleep 2 ;;
  "") ;;
  *) sed -n '2p' "$0"; exit 64 ;;
esac
mkdir -p "$(dirname "$file")"
"$ADB" exec-out screencap -p > "$file"
# An empty or cut file is worse than none.
tail -c 12 "$file" | grep -q IEND || { rm -f "$file"; echo "No picture came back from $ANDROID_SERIAL" >&2; exit 1; }
echo "$file"
