# ios build:profile: finished

Screens: PR1 done, PR2 done, PR3 done, PR4 done, PR5 done, PR6 done, PR7 done, PR8 done, PR9 done, PR10 partial, PR11 partial, PR12 partial, PR13 done, HP1 done, HP2 done, HP3 done, HP4 done, HP5 done, HP6 hidden, SY12 done

## tests
Final round on commit 6c3ddc01, after merging native-apps:
- apps/ios/scripts/build.sh: succeeded.
- scripts/test.sh --mac '.': 626 tests passed, among them 28 for Profile and 21 for Settings.
- scripts/test.sh --ui ProfileUITests on the phone simulator: 6 of 6 passed (tabs and opening a game, leaving an edit, choosing and cropping a photo, report then block then undo, deletion needs the exact name, support without an account).

ShellUITests: 9 of 9 passed one merge earlier (bb3de7a3) and were not repeated after the last merge, which brought one shared board fix.

Failures on the way:
- testEditingAsksBeforeItLosesText failed once. Its check ran during the closing animation; it now waits for the page to be gone, and it passed 3 repeats and the final round.
- Two shared toast tests failed in two earlier Mac runs. They passed after I merged the ios-shared fix for busy machines.

Xcode's accessibility audit (element description, hit area, traits, element detection; not contrast) ran over 22 pages in fixture mode. It left 7 remarks, which I judged harmless and did not change: three stats rows that are not controls, two labels in capitals, and two texts I took to be deliberately hidden from VoiceOver.

UI tests ran only on the phone size. Nothing ran on a physical device.

## realBackend
Run against the shared local server (http://localhost:3100, dev database) as user H. The deployed dev site was not used.

Proven in the app:
- One-time ticket sign-in.
- 15 pages opened with real data: own profile (no username), edit, settings list, notifications, connected, account, training, blocked, help, contact, privacy, terms, cookies, licences, and a player that does not exist.
- Board theme, positions per day and bio were changed in the app and confirmed through the API. Theme and positions were put back in the app.
- The bio was put back with an API call, because my test script failed to clear it. Clearing a bio from the app is therefore not proven on the server. H's three values were checked again at the end and are as before.
- The delete sheet showed the real counts (84 games, 27 mistakes) and the missing-username notice. Nothing was deleted.

Read through the API only: stats, rating history, milestones, games, deletion preview, export state.

Not proven with a real server:
- Other players' pages, block, unblock and player reports: I found no E2E user with a username, and H could not give one back.
- Photo upload, email, password and username changes, step-up, export, and the deletion itself.
- Lichess sign-in, Chess.com link and sync, push delivery, and sending a contact message.

Mishap: when my turn on a simulator ended, one live test started on another simulator where H was not signed in. Its identity check stopped it before it changed anything.

## gaps
- Backend: the server refuses to delete an account that has no username (confirmationMatches in packages/domain/src/account/deletion-plan.ts). The app sends the person to choose one first; for store review it would be better if the server accepted another confirmation.
- Test data: an E2E user with a username is needed to prove other players' pages, block and report on the real server.
- Fixtures: there is no private player, and a deletion can never complete in fixture mode.
- Still to try by hand on a real device: Lichess sign-in, push, sounds, haptics, email, password and username change with step-up, photo upload, export, and a full deletion with a throwaway account.
- In this branch the tab bar and the save bar both stay above the keyboard and leave little room in Edit Profile. The ios-shell branch has a keyboard fix; look at this page again after it is merged.
- The cookie policy text points to 'Settings · Privacy'; in the app these switches are under Settings, Account.
- The settings list shows the account's Clerk picture while Edit Profile shows initials for somebody who has not chosen a photo.
- Swiping between the profile tabs is not built; the tabs are tapped.
- The notification test goes to all of the person's own iOS devices (at most 3), not only this one.
- Google Play memberships are explained in text only.

## sharedChanges
- 7e1db118 (already in native-apps): AppRoute.report for every feature, rating points in seconds, distinct milestone ids
- 6c9190b2: a screen with its own back action is not left by the edge swipe (apps/ios/ReplayChess/Shell/RouteScreen.swift)
- Merged into the branch: native/ios-shared and native-apps, both up to date at the last check