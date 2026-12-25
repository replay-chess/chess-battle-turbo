#!/bin/bash
# The shell in a simulator against a real server with one E2E member: sign-in, a link, the background, a start after the
# system ended the app, notifications (sent by simctl), and a session that the server ends.
#   scripts/live-shell.sh A                    the server on this Mac
#   scripts/live-shell.sh A "<command>"        <command> ends the session on the server; it gets the start time in ms
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
[ $# -ge 1 ] || die "a letter of an E2E user, see scripts/native/rig/README.md"
RC_UDID="$(simulator)"
# A first start: no session of an earlier run, and iOS has not asked about notifications yet.
xcrun simctl uninstall "$RC_UDID" "$(bundle_id)"
TEST_RUNNER_RC_SIGN_IN_TICKET="$(rig_ticket "$1")"
export RC_UDID TEST_RUNNER_RC_SIGN_IN_TICKET TEST_RUNNER_RC_SERVER=local
log="$LOG_DIR/$RC_AGENT-test.log"
since="$(($(date +%s) * 1000))"
: >"$log"
reached() { # waits for a line of the test
  for _ in $(seq 600); do
    if grep -q "^LIVE $1" "$log" 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
(
  reached "READY FOR PUSH" || exit 0
  sleep 1
  xcrun simctl push "$RC_UDID" "$(bundle_id)" - <<'JSON'
{"aps":{"alert":{"title":"Your review is ready","body":"Three moments worth another look."},"sound":"default"},"rc":{"v":1,"id":"live-shell","kind":"REVIEW_READY","url":"/review/cmh2k3l4m0001abcd1234efgh"}}
JSON
  [ -n "${2:-}" ] || exit 0
  reached "READY FOR THE END" || exit 0
  sleep 1
  bash -c "$2 $since"
) &
status=0
"$IOS_DIR/scripts/test.sh" --ui LiveShellUITests || status=$?
kill %1 2>/dev/null || true
grep -hoE "^LIVE .*" "$log" >&2 || true
exit $status
