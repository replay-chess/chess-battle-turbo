#!/bin/bash
# The ways into a game against the server on this Mac, with a scripted opponent (PlayLiveUITests).
#   scripts/play-live.sh queue|friend|accept|dead|arena|arena-start [you] [opponent]   E2E letters, D and I by default
# queue also makes a friend link and cancels it. An app that leaves the game before it began blocks both players for up to
# 30 minutes: the server ends such a game by itself.
# The app signs in with a one-time ticket. Your running games and open links are closed before and after.
# RC_RIG: another copy of the rig, for a worktree without its packages.
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
also="" way="${1:-queue}" you="${2:-D}" other="${3:-I}"
rig=("${RC_RIG:-$IOS_DIR/../../scripts/native/rig/rig}" --local)
log="$LOG_DIR/$RC_AGENT-play-live-$way.log"
opponent=""
finish() {
  [ -z "$opponent" ] || { pkill -INT -P "$opponent" || true; kill -TERM "$opponent"; } 2>/dev/null || true
  sleep 3
  "${rig[@]}" reset "$you" >/dev/null 2>&1 || true
  "${rig[@]}" reset "$other" >/dev/null 2>&1 || true
}
trap finish EXIT
"${rig[@]}" reset "$you" >/dev/null
# Builds the tests first: a ticket lives for ten minutes, and nobody waits for a build. RC_BUILT=yes: they are built already.
[ "${RC_BUILT:-}" = yes ] || "$IOS_DIR/scripts/test.sh" --ui DeviceTool/testPortrait >/dev/null 2>&1 || die "the UI tests do not build, see $LOG_DIR/$RC_AGENT-test.log"
rm -f "$LOG_DIR/$RC_AGENT-test.log"
device="$(simulator)"
export TEST_RUNNER_RC_PLAY_LIVE=on
started() { until grep -q "$1.*started" "$LOG_DIR/$RC_AGENT-test.log" 2>/dev/null; do sleep 1; done; }
play() { "${rig[@]}" opponent "$other" "$@" >"$log" 2>&1 & opponent=$!; }
case "$way" in
  queue)
    test=testTheQueueFindsTheOpponent also=testALinkIsMadeAndCancelled
    # The opponent joins after the app; the other way round it could meet somebody else.
    (started "$test" && sleep 15 && exec "${rig[@]}" opponent "$other" --mode queue --time 10+0 --style resign --wait 180) >"$log" 2>&1 &
    opponent=$!
    ;;
  friend)
    test=testAFriendOpensTheLink
    xcrun simctl pbcopy "$device" </dev/null
    (
      until link="$(xcrun simctl pbpaste "$device" 2>/dev/null)" && [[ "$link" == */join/* ]]; do sleep 1; done
      sleep 8
      exec "${rig[@]}" opponent "$other" --mode accept --code "$link" --style resign
    ) >"$log" 2>&1 &
    opponent=$!
    ;;
  accept)
    test=testTheInvitationIsAccepted
    play --mode friend --time 5+3 --style resign --wait 600
    until TEST_RUNNER_RC_PLAY_LIVE="$(grep -oE 'CODE[ :=]+[A-Z0-9]{8}' "$log" | grep -oE '[A-Z0-9]{8}$')"; do
      kill -0 "$opponent" 2>/dev/null || die "the opponent stopped, see $log"
      sleep 1
    done
    ;;
  dead)
    test=testADeadLinkSaysSo
    TEST_RUNNER_RC_PLAY_LIVE=ZZZZZZZZ
    ;;
  arena | arena-start)
    test=testTheArenaFindsTheOpponent
    "${rig[@]}" seed "$you" --tournament >"$log" 2>&1 || die "no arena, see $log"
    TEST_RUNNER_RC_PLAY_LIVE="$(grep -oE 'rig-arena-[a-z0-9-]+' "$log" | head -1)"
    log="${log%.log}-opponent.log"
    if [ "$way" = arena-start ]; then test=testTheArenaStarts; else play --mode arena --slug "$TEST_RUNNER_RC_PLAY_LIVE" --style resign --wait 900; fi
    ;;
  *) die "queue, friend, accept, dead, arena or arena-start" ;;
esac
TEST_RUNNER_RC_SIGN_IN_TICKET="$("${rig[@]}" ticket "$you" 2>/dev/null | tail -1)"
[ -n "$TEST_RUNNER_RC_SIGN_IN_TICKET" ] || die "no ticket for $you"
export TEST_RUNNER_RC_SIGN_IN_TICKET
"$IOS_DIR/scripts/test.sh" --ui ${also:+"PlayLiveUITests/$also"} "PlayLiveUITests/$test"
