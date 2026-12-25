# ios build:play: finished

Screens: PL1 done, PL2 partial, PL3 partial, PL4 done, PL5 done, PL6 done, PL7 partial, PL8 done, TN1 done, TN2 done, TN3 partial, TN4 partial, TN5 done

## tests
On the final merged tree: scripts/build.sh BUILD SUCCEEDED (08:07). scripts/test.sh --mac "RCFeaturePlayTests|RCFeatureTournamentsTests|RCDesignTests": 37 + 34 + 21 = 92 tests passed.

UI tests, scripts/test.sh --ui PlayUITests: 11 tests, each has passed at least once, but never all in one run and NOT rerun after the last merge of native/ios-shared. Run at 06:14: 8 passed, 3 queue tests failed because nested accessibility containers swallowed the identifier. After the fix, run at 07:43: those 3 plus the list/invite test passed. testAccessibility (system audit over 13 routes) passed at 06:14, before the art was added; it fails only on missing or unreadable element descriptions, ignores the hit-region, detection and trait findings, and skips the user name vera_b.

Live UI tests, scripts/play-live.sh against localhost:3100: testTheInvitationIsAccepted PASSED. testTheQueueFindsTheOpponent FAILED once (sign-in reset the route; test fixed) and was not run again (no simulator). testAFriendOpensTheLink FAILED (D still had a live game). testTheArenaStarts FAILED (identifier swallowed; waits changed since, not rerun or compiled). testALinkIsMadeAndCancelled, testTheArenaFindsTheOpponent and testADeadLinkSaysSo: not run.

ShellUITests, snapshot tests and scripts/live-check.sh: not run by me.

## realBackend
Local server (localhost:3100), user D in the app, opponent I from the rig.

Proven: ticket sign-in and a kept session after relaunch; accepting a friend challenge (link made by I, tapped in the app, game route opened, the opponent's log shows both in the game); the hub showing the running game and refusing a second one; a real arena's lobby with real players.

Not proven: a queue match, making/copying/cancelling a friend link, a friend accepting our link, joining or leaving an arena, arena start, pairing, live standings, results, shared position, legend start, bot game creation. Return from background was written into the live tests but no test got that far with a pass. The only failure seen on the real server is the refused second game.

The deployed dev site was not tested. The web e2e suite was running on the same users during part of this.

## gaps
- P0: run scripts/play-live.sh queue D I (also makes and cancels a friend link), then friend. The real queue match has never been seen working in the app.
- Leaving a game before it began blocks both players for up to 30 minutes. In this branch the game screen is a placeholder, so every live start blocks D; run the live tests after the merge with ios-game.
- Arena start: the local server kept rig-arena-d-02-24-at3 in phase lobby after its start time. Find out whether that server starts arenas at all, then run play-live.sh arena.
- Left on the dev list: arena rig-arena-d-02-24-at3, phase lobby, only P in it. The rig's end command answers not_active; I did not find a way to cancel it.
- Add 'Tell me when they join' to the challenge waiting screen once native/ios-shell is merged: navigator.present(.notificationPrompt(.challenge)) while services.push.permission is undecided.
- Rerun PlayUITests as a whole on the merged tree, and look at largest text again: native/ios-shared changed button rows, chips, tabs and page headers after my pictures.
- iPad was never on a simulator; the queue, share position sheet, invite sheet and arena menus still need eyes.
- At the largest text the arena name in the top bar is cut ('Christmas Eve Are...').
- Accessibility: do not nest accessibilityElement(children: .contain) directly under the shell's screen container, the inner identifier disappears. The identifier 'lobby' is lost this way today; 'arena-live' may be too.
- Times are always 24-hour (HH:mm), not the phone's setting.
- The empty list says 'New arenas open most evenings.' as on the web; the owner should confirm it is true before release.
- The challenge screen does not use the entry-friend picture: the board and the QR code already fill it.
- Small helpers are duplicated between RCFeaturePlay and RCFeatureTournaments because features may not import each other.

## sharedChanges
- 1e3d3ad0: AppRoute .challenge, .join, .legendStart and .sharedPosition hide the tab bar; new RCDesign/Feedback/RCScreenAwake.swift (rcKeepsScreenOn); RCPlayer(initials:) with a default
- 02cb1b18 and bff86ef8: public RCCardButtonStyle initializer added and taken back, no net change
- b3bdc508 and 606a8bae: ReplayChessUITests/PlayLiveUITests.swift and apps/ios/scripts/play-live.sh (queue|friend|accept|dead|arena|arena-start); RC_RIG points at another rig copy, RC_BUILT=yes skips the first build
- ReplayChessUITests/PlayUITests.swift is new (committed with the feature, not as shared)
- Merged into this branch: native-apps (nothing missing at the end) and native/ios-shared up to 047d8e14, which was not yet in native-apps when I merged it
- For the game team: the hub starts a non-member's bot game in folder bot-games and opens .game(ref: device-<uuid>). The combined test (start in the hub, open in the game screen, restart the app) is not written here