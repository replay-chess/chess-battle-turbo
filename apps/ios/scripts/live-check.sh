#!/bin/bash
# The app in a simulator against a real server, with two E2E members, one after the other: sign-in by ticket, /api/me and
# /api/home, the socket, one move of the engine, sign-out, and nothing of the first person is left for the second.
#   scripts/live-check.sh O P           the server on this Mac (scripts/native/dev-server.sh)
#   scripts/live-check.sh O P --dev     the deployed dev site
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
[ $# -ge 2 ] || die "two letters of E2E users, see scripts/native/rig/README.md"
export TEST_RUNNER_RC_SERVER=local
[ "${3:-}" != --dev ] || TEST_RUNNER_RC_SERVER=dev
# Tickets work once and for ten minutes. They go through the environment and are never printed.
TEST_RUNNER_RC_SIGN_IN_TICKET="$(rig_ticket "$1")" TEST_RUNNER_RC_NEXT_TICKET="$(rig_ticket "$2")"
export TEST_RUNNER_RC_SIGN_IN_TICKET TEST_RUNNER_RC_NEXT_TICKET
status=0
"$IOS_DIR/scripts/test.sh" LiveCheckTests || status=$?
grep -hoE "^LIVE .*" "$LOG_DIR/$RC_AGENT-test.log" >&2 || true
exit $status
