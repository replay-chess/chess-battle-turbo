# ios build:review: finished

Screens: RV1 done, RV2 done, RV3 done, RV4 done, RV5 done, RV6 done, RV7 done, RV8 done, RV9 done, RV10 done, RV11 done, SY10 done

## tests
All of these ran on the final commit 22713cb5, after merging native-apps.
- Mac unit tests (scripts/test.sh --mac, through my wrapper): RCFeatureReviewTests 36, RCFeatureCoachTests 14, RCDataTests 125, RCChessTests 201, RCDesignTests 21, RCBoardTests 62. All passed.
- scripts/build.sh: BUILD SUCCEEDED, no compiler warnings in the log.
- scripts/test.sh --ui ReviewUITests on the simulator: TEST SUCCEEDED, 7 of 7: testAnswersThatFail, testASharedReviewNeedsNoAccount, testAskTheCoachAndReportTheAnswer, testFromTheArchiveThroughTheReview, testPracticeAgainstTheEngine, testShareAReview, testTheCoachAsksForPermissionFirst.

An earlier run in this round failed 1 of 7 (testPracticeAgainstTheEngine, app hung). The spindump showed the shared board taking the keyboard inside a SwiftUI update. Fixed, and the full suite has passed twice since.

Not run: the UI suites of other features, the whole --package run, and any physical device. rig --local smoke passed 54 of 54 earlier, not repeated at the end.

## realBackend
Proven against the local server on http://localhost:3100 (dev database) as user F. These checks ran before the last two merges and were not repeated after them.
- By temporary Mac tests, not kept in the repo: archive paging 30 to 46 rows, a finished review with 3 moments, a skipped game, an unknown game, the complete page, PGN, share create, image, public page, username and stop (410 afterwards), comparisons with Morphy and Fischer, practice contexts and an illegal position; coach refused before permission, a complete streamed answer after Allow, and a report accepted.
- On the simulator signed in as F: games, review, a moment, complete, compare, practice, share, coach consent, unknown game, and return from the background.

Not proven: answers of a real language model (the local coach is a mock), the deployed dev site, live analysis progress over the socket, store purchases, a physical device.

Left behind on F: the AI permission was never set and is now "declined" (version 1), because the server accepts no "unset"; both show the consent sheet. One coach question and one answer report remain in the dev database. The share links were revoked.

## gaps
- Report This Answer uses my own ReportAnswerSheet, because the shared report sheet (branch native/ios-profile) is not in native-apps yet. After that merge, replace it in CoachScreen (actions.report) with navigator.present(.report(.coachAnswer(ref: ref))).
- Live analysis progress (RV3) needs a check with a real running analysis on a device.
- Coach streaming, stop and retraction need a check with the real model on the deployed dev site. I asked no paid questions there.
- User F's AI permission is now declined instead of unset. The Android team uses the same user and will see the consent sheet either way.
- Decision: one report sheet instead of the web's CO-7 variant.
- Decision: Listen in the coach uses the system voice and sits behind its flag.
- The More Below hint is left to the shared team, as told.
- A sheet without a title has an accessibility element "Close" as wide as its header (shared RCSheet). My sheets have titles now, other features may still be affected.
- Landscape on iPad was looked at for RV2, RV4, RV9 and RV11 only, and landscape on the phone not at all.
- No physical device and no VoiceOver session by hand.

## sharedChanges
- RCChess: MoveText, which finds moves in prose (with tests)
- RCBoard: RCMoveProse (also as attributed text), RCCoachMark, RCMoveOverline
- RCBoard RCMoveStrip: opens at the current move, measures the whole game up to 200 moves so the last move is not cut off, few moves start at the left
- RCData: AppRoute.sharedReview(code:) and LinkRouter for /r/{code} (with tests)
- RCData: PreferencesStoreProtocol.refresh(ifOlderThan:)
- RCDesign RCSheet: cherry-pick of 6f910c1b from native/ios-shell (a title per item, a sheet only its buttons close). The same patch will arrive again with that branch.
- RCBoard BoardCanvas: I fixed the keyboard hang in 902652d4, but native-apps had its own fix (bd445cc9). The merge keeps the native-apps version, so this file no longer differs from the base.
- New UI test file apps/ios/ReplayChessUITests/ReviewUITests.swift