# android build:learn: finished

Screens: LN1 Legends done, LN2 Legend done, LN3 Positions done, LN4 Position done, LN5 Guide: legends done, LN6 Lesson player done, LN7 Lesson complete done, LN8 Openings done, LN9 Opening done, LN10 Guide: openings done, LN11 Drill done, SY13 Search done

## tests
Final state (690bbf22, native-apps already contained, nothing new to merge):
- scripts/build.sh debug: OK.
- scripts/test.sh: BUILD SUCCESSFUL, 1,038 unit tests, 0 failed. feature/learn has 369, of which 300 are rendered pictures (60 states in 5 forms) that prove the states render; they are not compared with approved images.
- :feature:learn:lintDebug: OK.
- :app:lintDebug: FAILS with 9 errors, all in the shared 3D art of :core:designsystem (art_milestone_locked_* and art_ms_podium_locked_* have identical contents; drawable-mdpi is missing). Not fixed, because those files are generated and shared.
- UI tests on the emulator, LearnFlowTest in fixture mode: OK (4 tests), on the same code as the last commit. The opening/drill test failed twice before that; both causes were in the test (it read text that is hidden from semantics, then tapped while the wrong move was still sliding back). The same moves worked by hand.
- Not run: sign-out-proof.sh, check-release.sh, the other UI test classes of :app.

## realBackend
Local server (port 3100), not the deployed dev site.
Proven signed out: legends, legend, positions, position, openings, opening, drill page, guide to legends, search.
Proven signed in as G: member buttons on legend and position, search results, the drill page opens, and an unpublished lesson gives its 'not found' page.
Failure and return: in airplane mode the legends list seen before still opened and an unseen opening showed 'You're Offline'; after the network came back and the app returned from the background, the opening loaded by itself.
Condition of the signed-in run: the emulator could not resolve host names, so Clerk and the local server were reached through a small temporary forwarder on this Mac (loopback only, other hosts refused). It is stopped, the device's proxy setting is cleared and the app was uninstalled. I did not sign out inside the app.
Not proven: any lesson on real data (none published), saving a drilled line or lesson progress, starting a game from Learn, anything on the deployed dev site. No live game was started and none of G's settings were changed.

## gaps
- I disturbed another team: my screenshot script outlived my turn on rc_farm_1 and, from about 07:37 to 07:39, sent about 10 app restarts and a screen size change to android-play's device. Reported at once; the farm notice tells them to repeat those checks. My script now checks the lease before every command.
- rc_farm_1 (emulator-5582) could not resolve host names from 08:08 to 08:14, so sign-in fails there until it is restarted. Probably the Mac changed networks after the emulator started. The other two emulators were not checked. Reported to the main conversation.
- :app:lintDebug fails for the whole app because of the shared 3D art (9 errors). It needs one fix in the art generator or the lint settings.
- Lessons need published content on dev to be tried on real data.
- Not tested on the real server: saving a drilled line to the review queue, and lesson progress.
- sign-out-proof.sh was not run. What Learn stores for each person is covered only by unit tests.
- After the merge, walk these ways: position/opening/legend to the bot game, 'Sign In to Play' to sign-in, 'See Membership' to the paywall. In this branch the sign-in and Home screens are still stand-ins.
- The shared top bar cuts longer titles at 360 dp. With the measured bar of native/android-shell, PositionScreen can show 'Legend Position' at every width again.
- When the kept legends list opened in airplane mode, no offline note was visible. I did not look into whether that is right.
- TalkBack was not switched on, and landscape was not looked at.

## sharedChanges
- 0254909b 'shared: Android first screens learn that they were asked for again (Navigator.timesReopened), and the move strip goes back to its beginning': Navigator.kt, AppNavigator.kt, AppNavigatorTest.kt, RcMoves.kt. Additive.
- New test file in :app: app/src/androidTest/kotlin/tech/playchess/replaychess/LearnFlowTest.kt.