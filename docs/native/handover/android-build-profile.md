# android build:profile: finished

Screens: PR1 done, PR2 partial, PR3 partial, PR4 done, PR5 done, PR6 done, PR7 done, PR8 done, PR9 partial, PR10 partial, PR11 partial, PR12 partial, PR13 done, SY12 done, HP1 done, HP2 done, HP3 done, HP4 done, HP5 done, HP6 partial

## tests
Final run after the last merge of native-apps (HEAD 23bbd5f0): ':feature:profile:testDebugUnitTest :feature:settings:testDebugUnitTest :feature:profile:lintDebug :feature:settings:lintDebug :app:assembleDebug' through the farm, exit 0. Counts of the run just before that merge: profile 55 tests, settings 85 tests, 0 failures, 0 skipped. 61 of the 140 (18 profile, 43 settings) only draw pictures and assert nothing.

The Compose UI tests run in Robolectric with fixtures (ProfileScreenTest 10, SettingsScreenTest 12). I wrote no instrumented UI test for these screens; the emulator flows were driven by scripts and looked at by eye.

scripts/sign-out-proof.sh local H P: OK (1 test), nothing of the first person left after sign-out. It ran on a build slightly older than HEAD; only a bitmap helper, 8 dp of padding and test files changed in my modules since.

Not run: check-release.sh, a release build, the whole app's tests, and TalkBack by ear.

Known test fault: when all 43 settings pictures are recorded in one run, a few come out blank or still loading (appearance, training-gate, contact-signed-out, delete-play). Each is right when recorded in a small run. The cause was not found.

## realBackend
Proven with user H on the local server with the real dev database and Clerk:
- Ticket sign-in, then settings list, training, notifications, account and connected accounts with real data.
- Board theme saved (sage, then graphite) and daily cap saved (15, then 10), both read back through the API.
- Offline: the training change rolled back with a message, and Account showed 'Needs a connection'.
- After the background and with the network back, Account loaded again.
- Sign Out in the app, and the sign-out proof with H and P.
H's board theme, appearance, volume and training plan were read again at the end and match the start.

Not proven on the real backend: account deletion, email, password and username change, export, profile edit and photo upload, linking Chess.com or Lichess, block and unblock, sending a report or a contact message, push, and a real player's public profile.

One Clerk session of P from the sign-out proof was probably left open: that app's data was cleared, not signed out.

## gaps
- FIRST THING AFTER THE MERGE WITH android-shell: run Delete Account to the end on a device. It has never succeeded in the app. It needs the StepUp implementation from :feature:auth. The fixture DELETE /api/me always answers 403 reverification_required, so fixture mode cannot show success; use a throwaway user on the dev backend.
- After the same merge, check that 'Enable Push' opens the NotificationPrompt sheet, and test push with a build that has Firebase set up.
- After the merge, check changing the email and the password with a real Clerk user.
- Signing out lands on 'This screen is not in the app yet. /sign-in' in this branch, because the sign-in screen belongs to the shell team. The same placeholder appears for /settings/blocked, which has no web path; Blocked Players opens from the settings list.
- The top bar title 'Notifications' is cut at the largest text on 360 dp. The measured RcTopBar of android-shell should fix it; check after the merge.
- To check a public profile, block and unblock against the real backend, an E2E user with a username is needed.
- At the largest text the placeholder of the help search ends in an ellipsis.
- Recording all settings pictures in one run gives a few blank ones; record those again in a small run.
- LicencesTest does not look inside version catalogue bundles or transitive libraries; compare the licence list with the release classpath once all features are merged (billing and zxing arrive from other branches).

## sharedChanges
- 8b8b8f51 shared: report routes (AppRoute.Report) for every feature, already in native-apps
- f91271f2 shared: RcTextArea, a screen's own back action in the top bar, settings pages registered one by one (registry.settings(section))
- 719a7de5 shared: FixtureApi, the answers of a scenario as an ApiClient for unit tests of a feature
- My branch also carries shared commits of other Android teams, taken by merge before they reached native-apps: 3ea448ee, 13b15edf, b57a3417, 5bb91d1f, 20aadfd5