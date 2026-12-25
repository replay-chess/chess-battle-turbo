# ios build:account: finished

Screens: AU1 done, AU2 done, AU3 done, AU4 done, AU5 done, AU6 done, AU7 partial, ON1 done, ON2 done, ON3 done, ON4 done, ON5 done, ON6 done, ON7 done, ON8 done, PW1 done, PW2 partial, PR14 done, PR15 done, SY8 done

## tests
All through apps/ios/scripts. FINAL COMMIT (7bc16496): app Debug build exit 0; package tests on the Mac: RCFeatureAuthTests 50, RCFeatureMembershipTests 25, RCDataTests + RCDesignTests 136 + 21, all passed. ONE COMMIT EARLIER: PurchaseTests/StoreOfferTests 11 passed. `test.sh AppStoreClientTests` (real StoreKit code, SKTestSession): 6 of 6, twice in a row. It failed 0 of 6 just before, and one test failed in an earlier run: on a simulator that never had the app, the first run finds no products; run it again (noted in the file). UI TESTS (`test.sh --ui`), last run on code slightly older than the final commit: ShellUITests 9 of 9; AccountUITests: 5 tests seen passing in the last full run, testNothingForSale failed there (it found a trial sentence shown with the store closed, and a wrong button id in the test), fixed and passed alone afterwards. The complete AccountUITests suite was not run again after that fix, nor after the last merge, which only changed BoardCanvas.swift. testSignOutAndIn is not in the last result lines I read; its last pass I can vouch for is an earlier full run (6 tests, 0 failures). AccountLiveUITests (real server) passed on its last run, 174 s; it skips itself without an address. One RCData toast timing test failed once under load and passed in later runs; the shared team has a fix on native/ios-shared (d7201b0c).

## realBackend
Against the local server (localhost:3100, dev data) and the Clerk development instance, with throwaway +clerk_test addresses. PROVEN: sign-up with a too short password, a wrong code, then the right code; onboarding saves; a Chess.com name that does not exist; sign out; wrong password; password reset by code; sign in again at the same step with the choices kept; Not Now; background and return; restart; membership page without a membership. Step-up: email code wrong, then right, confirmed by Clerk and the waiting work ran again; the first 403 was simulated by a temporary hook (removed, not committed). User B, read only: membership and 'already a member'. NOT PROVEN: Google and Apple sign-in; new-device code; a real Lichess approval; a successful Chess.com link and import; any purchase, restore or renewal verified by the server (StoreKit was tested only against Xcode's test store); cancel, pause and resume on the server; a real reverification_required answer; account deletion (my two attempts got 400 because the test hook sent the wrong confirm word). Persona S was not reset, since it is shared by all teams, so trial, payment problem, paused and store-bought states were seen in fixtures only. The deployed dev site was not used.

## gaps
- Before release: one sandbox purchase with a real Apple account against a server that verifies it, including restore, Ask to Buy, grace period and refund. Nothing of this has been proven end to end.
- Google, Apple and Lichess sign-in need one manual run on a device.
- Run the whole AccountUITests suite once more after the merge.
- Sign-up hint says 8 or more characters while dev requires 15; check the production minimum and set the hint to it.
- Sign-out: SessionStore cancels its last requests after 3 seconds although its comment says the step may still finish. On the slow local server DELETE /api/me/push-devices was cut off several times (ECONNRESET), so a signed-out phone could stay registered for push until the next sign-in. Shared code, not changed.
- Lichess sign-in and a step-up type exist twice (here and in the profile team's branch); keep one at the merge.
- At least four throwaway accounts (e2e-iosauth-…) remain in the Clerk dev instance and the dev database. The e2e sweeper removes the Clerk users older than 2 hours at its next run; I did not check that it also removes the database rows.
- Small looks left: iPad landscape; on iPad the bar above the steps is wider than the content; 'Look Around First' is below the fold on the smallest phone.
- One of my old test processes kept running after its simulator turn (07:27 to 07:30) on a device with another sign-in; both tests stopped at their first check. Another team's failed UI run in those minutes may be due to that.

## sharedChanges
- services.purchases (PurchaseCenter, AppStoreClient, StoreOffer with .short, FixtureStore), purchases.recheck()
- \.stepUp contract (RCData/Services/StepUp.swift) and Navigator.routeAfterSignIn
- PaywallWords: title, message and button for the cards in member tabs
- \.isGuestRoot environment value, set in RootView's guest stack
- RCField: the label no longer names the eye and clear buttons; a code field keeps its own label
- PaymentNotice in ReplayChess/Shell/RouteScreen.swift. When merging native/ios-shell: drop my insertion and noticeHeight, and put `if isRoot { PaymentNotice() }` into Shell/System/NoticeArea.swift
- Composition.swift: RC_STORE=closed shows a build that sells nothing (fixture mode, debug only)
- RCSegmented: my column form was replaced by the one from native/ios-shared at the merge
- Commits 575310a6 and 31d8b4dc cancel each other out in AppStoreClient (a retry that did not help)
- Merged: native-apps up to bd445cc9 and native/ios-shared up to 047d8e14. Two newer commits on native/ios-shared (9aa3b107, d7201b0c) are not in this branch