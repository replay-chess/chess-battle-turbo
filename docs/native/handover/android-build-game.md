# android build:game: finished

Screens: PL9 done, PL10 partial, PL11 partial, PL12 done, PL13 partial, PL14 partial

## tests
Last build on the final app code (native-apps merged): ':feature:game:testDebugUnitTest :feature:game:lintDebug :core:board:testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest' BUILD SUCCESSFUL. feature:game 333 tests, core:board 48 tests, 0 failures, 0 errors, 0 skipped. ':core:board:lintDebug' also passed.
Staging: 'check-release.sh staging -n' on the APK built at 07:35: 12144 KB, no problem, the engine kept its name. A real engine move on that shrunk build ('--ez rc_engine true') was NOT run.
Device tests (GameTest, fixture mode, emulator): the full run gave 3 tests, 2 passed, 1 failed (aGameAgainstAPersonToMate timed out after 20 s waiting for the reconnect message). The same test alone passed right after (1 of 1). I raised that wait to 60 s; the full class was NOT run again after the change.
WholeGameTest (device, local server) played the real games. Its early runs failed because of the test itself: it read the move strip wrongly, could not tell two equal captures apart, and cannot join a game that has already begun.
Frame drops, debug build on an emulator on a busy Mac, board confirmed on the screen: drags that spring back 127 frames, 31.5 % late, median 17 ms, UI thread median 1.5 ms and p90 3.0 ms; dragged moves with engine replies 330 frames, 12.1 % late, median 17 ms, p90 26 ms, 99th 77 ms. An earlier run on a real game: 219 frames, 48 % late, median 18 ms. Most of the time is emulator rendering (median about 15 ms), the app's own thread is short, but this does NOT prove a smooth board: it needs a release build on a real phone. Two other runs with better numbers (0 to 1.5 % late) were thrown away because only the loading picture was on the screen.
Sign-out proof: NOT run.

## realBackend
Local server (localhost:3100) with user N, opponent L scripted. Status read back from the server: COMPLETED for the bot games cmy2bmcs0xghqjd7b1rt7uyab, cmy2c3pwexghstxy3uwbc81ru, cmy2c3w6yxght1qch6qfp2mzi, cmy2c42epxghumkam05kfq2mr, cmy2cnoipxghwvvsc9imd42h7 (mates) and cmy2bmfz6xghrv6vsxb32u5tp (resigned), and for the live games cmy2dd4ao501ynuw0ozv9y68w, cmy2c6awe3kpsqv9e9y6xyx5v, cmy2ccbqhngc3b9mypvgxujhn.
Proven: sign-in with a ticket, moves by tap and drag, resume after a kill, return from background, reconnect, an end made offline that was IN_PROGRESS on the server until the network returned and then COMPLETED.
Not proven: rated games and rating changes, arena games, legend games, watching, abort, premove, a real second device, and everything against the deployed dev server. Two bot games of N are still IN_PROGRESS on the local server: cmy2bm8d9xghptlqs49cxrerf and cmy2cnhl1xghvh0k6vrvz4k2z.

## gaps
- Smoothness is not proven: 12 to 48 % late frames on the emulator with a debug build. Measure a release or staging build on a real phone.
- The bot game of a person without a membership was not played on a device. After the merge: Play hub, play, leave, restart the app, resume, finish.
- The line 'Saved on this phone. It goes to your games as soon as you're back online' was not seen on a device. In my offline picture the card still said 'Analysing 0 %' although the server had not been told. I think the picture was frozen, because the test stops the screen clock while it waits, but I did not confirm that: end a bot game offline by hand and wait more than 4 seconds.
- The legend game, watching a real game, the sheet with live games and the board sheet need a check on a device; so do TalkBack, haptics and sounds.
- rc_farm_2 (emulator-5584) could not resolve host names from 08:00:14 until I released it at 08:08. I could not repair it and told the main conversation that it needs a restart. The cause is not proven: it came after I had switched its network off and on, and the farm notice says another team had left airplane mode on. While it lasted a signed-in app showed the offline page or the loading picture.
- I uninstalled the app without signing out, so two sessions of test user N may still be open in Clerk's development instance. The sign-out proof was not run.
- The staging APK was built and checked, but no engine move was played on it.
- GameTest was not run again as a whole after the longer wait for the reconnect message.
- WholeGameTest only plays games from their first move; it cannot take over a game that has begun.
- Practice against the engine (RV11, AppRoute.Practice) is not part of PL9 to PL14 and is not registered here. New Game and the review button lead to screens of other teams, which are stand-ins on this branch.
- Five states of the design are drawn but nothing enters them yet: tournament, over_analysing, over_legend, over_tournament, over_guest.
- RunningGames.load() cannot tell 'not a member' from other failures; the screen decides by the entitlement.
- For the merge: the measured RcTopBar of native/android-shell should win, as the farm notice says. This branch does not have it.
- The merge commits 091bebeb and de97cc58 have no co-author line; I did not rewrite history.

## sharedChanges
- b71861f2 RcResultCard: neutral outcome, More Below in a place of its own, buttons stack at large text; control labels keep the chrome font scale
- 29a60083 RcOfferBar, RcStudyZone, RcGameZone give words a row of their own at large text (RC_TALL_FONT_SCALE); RcControlBar: a control that is on and disabled stays readable
- ff5d73ee RcResultCard has its 3D picture (win, loss, draw); Conventions.kt turns off the lint checks IconDuplicates and IconMissingDensityFolder for the generated art
- 2fd8cf0d EngineProbe implements LaunchHook.screen, so the staging build compiles again (it was broken by 9b01c536)
- 165941e1 RcMoveStrip keeps the shown move in sight when the window turns or the text grows
- dd141ed1 fixtures for a legend practice game, a watched game and the list of live games