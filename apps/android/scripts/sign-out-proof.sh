#!/usr/bin/env bash
# scripts/sign-out-proof.sh [local|dev] [<first letter> <second letter>]
#   Signs in as one E2E user, uses every service, signs out, signs in as another one, and looks for what is left on the
#   phone (SignOutProofTest). The tickets come from scripts/native/rig/rig. Default: local N M. Builds nothing:
#   run scripts/build.sh first, and ./gradlew :app:assembleDebugAndroidTest.
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
server="${1:-local}"; first="${2:-N}"; second="${3:-M}"
pick_phone
rig="$ROOT/../../scripts/native/rig/rig"
origin=https://replay-chess-dev-replaychess007-1069.vercel.app
if [ "$server" = local ]; then origin=http://10.0.2.2:3100; fi
"$ADB" install -r -d "$ROOT/app/build/outputs/apk/debug/app-debug.apk" >/dev/null
"$ADB" install -r -d "$ROOT/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk" >/dev/null
"$ADB" shell pm clear "$APP_ID" >/dev/null
"$ADB" shell pm grant "$APP_ID" android.permission.POST_NOTIFICATIONS
"$ADB" logcat -c
# The tickets work once and only in Clerk's development instance. They are not printed.
"$ADB" shell am instrument -w -r \
  -e class tech.playchess.replaychess.SignOutProofTest -e rcServer "$server" \
  -e rcFirst "$("$rig" ticket "$first")" -e rcSecond "$("$rig" ticket "$second")" \
  -e rcPicture "$origin/chess-logo-72.png" \
  "$APP_ID.test/androidx.test.runner.AndroidJUnitRunner" | grep -E "^(OK|FAILURES|Tests run|INSTRUMENTATION_STATUS: stack|INSTRUMENTATION_CODE|	at tech|.*Error)" || true
"$ADB" logcat -d -s RcProof:I | sed -n 's/.*RcProof : *//p'
