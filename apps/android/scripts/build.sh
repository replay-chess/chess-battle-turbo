#!/usr/bin/env bash
# scripts/build.sh [debug|staging|release|bundle] [gradle options]
#   debug    debuggable, dev back end
#   staging  R8 like the store build, dev back end
#   release  R8, production back end
#   bundle   the .aab for the Play Console
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
kind="${1:-debug}"
if [ $# -gt 0 ]; then shift; fi
case "$kind" in
  debug) task=assembleDebug ;;
  staging) task=assembleStaging ;;
  release) task=assembleRelease ;;
  bundle) task=bundleRelease ;;
  *) sed -n '2,6p' "$0"; exit 64 ;;
esac
gradle_run ":app:$task" "$@"
if [ "$kind" = bundle ]; then ls -l "$ROOT"/app/build/outputs/bundle/release/*.aab; else ls -l "$ROOT"/app/build/outputs/apk/"$kind"/*.apk; fi
