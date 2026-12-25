# android build:home-train: finished

Screens: HM1 Home done, TR1 Train hub done, TR2 Mistake Bank done, TR3 Session runner done, TR4 Puzzles and themes done, TR5 Opening lines done, TR6 Session summary done, TR7 Weakness Profile done, TR8 Drill sheet done, TR9 Streak and milestones done

## tests
Unit and Robolectric, final code: `testDebugUnitTest :core:chess:test` had no failing test. feature/train 122, feature/home 23, core/designsystem 20, core/data 156. These counts include PictureTest in both feature modules, which draws the screens in five looks (411 dp light, 411 dp dark, 360x640, 360 dp with text at 200%, 840 dp tablet); pictures are written only by recordRoborazziDebug.

Lint: `:app:lintDebug` FAILS with 9 errors, all about the shared art files in core/designsystem that came with native-apps (8 IconDuplicates, 1 IconMissingDensityFolder). None are in my modules. Commit ff5d73ee on native/android-game says it makes lint accept the generated art; I did not take it.

UI test on an emulator, fixture mode, final build: TrainFlowTest OK (6 tests) on the phone size at 08:16. On the 800 dp tablet size only theBankFiltersAndRemoves was repeated after its fix: OK (1 test). The other five passed on the tablet with the build before. Earlier runs had 2 failures. 'See All Milestones' failed because the sheet could not scroll (the sheet was fixed). Undo failed because the test clock closed the toast at once (the test was fixed).

Live test: TrainLiveTest never passed as a whole in 3 runs; see realBackend.

Not run: staging and release builds, check-release.sh, sign-out-proof.sh. Debug and test APKs build without warnings.

## realBackend
Local server (http://localhost:3100, dev database), user C, TrainLiveTest.

Proven in the second run (07:50 to 07:54): sign-in, hub, weakness (preliminary), bank with 18 positions, start of today's plan. An answer reached the server. An answer given in airplane mode waited in the outbox and was sent after reconnecting. An answer given just before the app went to the background was sent after the return. Then end of session, summary, back to the hub, and Home.

Not proven:
- The hub without a connection and signing out in the app: the farm took the emulator back during those last steps.
- A third run at 08:15 stopped at the start: the hub did not appear within 60 s. The server log shows no /api/me that I could tie to the app in that time, so sign-in probably did not finish, but I did not find the cause. The server was slow then (up to 11 s per request). A reviewer should repeat this run.
- Pictures of the second run were lost; real-backend.png is from the first run (hub, weakness, bank, runner).
- The deployed dev site was not tried at all.
- Server failures were seen in fixture mode only.
- Puzzles, drills, opening lines, bank removal and theme change were not used with real data.

State left behind: C has about four more graded positions in the bank (due today went from 5 to 4). No settings were changed. C was never signed out in the app, so up to three Clerk test sessions remain; the app was uninstalled and the emulator released.

## gaps
- SECRET SHOWN: while looking into the failed third live run I printed a one-time Clerk development sign-in ticket for test user C into my own tool output (a zsh redirect mistake). It is in this agent's transcript, not in a commit or in a file I wrote. I did not use it; it expires 10 minutes after about 08:17. No password or lasting key was shown.
- My live test left emulator rc_farm_2 in airplane mode when the farm passed it to android-game (about 07:54 to 07:57). I reported it at once; the farm notice says it is off again and that hand-overs now reset the network. android-game should repeat live runs from those minutes.
- TrainLiveTest has never passed from start to end; the reason for the third failure (no hub within 60 s after sign-in) is unknown.
- lintDebug fails until the lint fix for the shared art (ff5d73ee on native/android-game) is merged.
- Titles such as 'Weakness Profile' and 'Session Summary' are cut at 360 dp by the AppTopBar in native-apps; native/android-shell has the measured bar that fixes it.
- Tapping the active tab does not scroll Home or Train to the top. native/android-shell has OnTabReselected; it is not wired here.
- The streak sheet uses RcSheet directly, so it should not depend on the shell's sheet, but it was not tested together with native/android-shell.
- Reporting a problem from the runner does not move on to the next item, because the runner is not told whether the report was sent (same as iOS).
- There is no fixture for GET /api/train/sessions/{ref}?include=summary; fixture mode shows the summary kept from the end call.
- Ways into other teams' screens (review, lesson, profile, import, bots, legends, openings, report sheet, paywall) end on stand-ins in this branch and need a walk after the merge.

## sharedChanges
- 3ea448ee shared: ScreenLoad and LoadFailure, the membership gate, ApiClient.keep, SessionStore.editBadges (already taken by native/android-shell)
- b57a3417 shared: RcPullToRefresh (already taken by native/android-shell)
- f71733c8 shared: RcTabs scrolls only its own row; before, the first showing scrolled the page around it. Has a test in ComponentTest.kt. A trial merge with native/android-shell conflicts in that test file only: keep both sides
- app/src/androidTest: TrainFlowTest.kt (fixture mode; argument shots=<name> writes pictures) and TrainLiveTest.kt (arguments rcTrain and rcServer; skipped without them)
- Merged native-apps up to ba7a0e2a; no newer commits at the end