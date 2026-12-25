# android build:account: finished

Screens: AU1 done, AU2 done, AU3 done, AU4 done, AU5 done, AU6 done, AU7 partial, ON1 done, ON2 done, ON3 done, ON4 done, ON5 done, ON6 done, ON7 done, ON8 done, PW1 done, PW2 done, PR14 done, PR15 done, SY8 done

## tests
Final code 3f7a228a, strict build (warnings fail). `./gradlew :core:data:testDebugUnitTest :core:designsystem:testDebugUnitTest :feature:auth:recordRoborazziDebug :feature:membership:recordRoborazziDebug :app:testDebugUnitTest :feature:auth:lintDebug :feature:membership:lintDebug :app:assembleDebug :app:assembleDebugAndroidTest`: BUILD SUCCESSFUL. Unit, UI and picture tests, all 0 failed: core/data 177, core/designsystem 27, feature/auth 253, feature/membership 186, app 36. Lint: 0 findings in both feature modules.

On the emulator (API 37) with the final build: the whole app UI suite gave 14 passed and 2 skipped. The skipped ones are NewcomerTest and SignOutProofTest, which only run with their arguments. NewcomerTest was then run alone and passed; it goes from sign-up with a wrong then a right code to linking, level, goals, trial and Home. MembershipTest passed (2 tests).

apps/android/scripts/check-release.sh: exit 0, 12004 KB, no problem, after the planned Play Billing permission was added to its allowed list.

Not run: scripts/sign-out-proof.sh. Its default letters N and M belong to the Android game and play teams, and it needs two members. Instead I signed B in and out and searched the app's private storage for B's name and address: no file contained them.

## realBackend
Proven through the local server and the real dev Clerk instance with letter B:
- Apple button hidden because it is off there.
- Wrong password answered at the field.
- Password sign-in, then the new-device code.
- A link opened before sign-in was kept and shown afterwards.
- Membership page with live data, the first page of the cancel sheet (closed again), and the member view of the price page.
- 20 seconds in the background and back.
- Restore on a phone without a usable Google Play.
- Sign-out, still signed out after a restart.
B was signed in three times (once by password, twice by ticket) and signed out each time. None of its settings were changed. The rig's local smoke check passed 54 of 54.

Not proven for real:
- Any Google Play purchase, trial, plan change, acknowledgement or in-app message. The local server answers 503 for Google purchases, so these run on the fixture store and test doubles only.
- Google sign-in; the button was shown but not tapped.
- Sign up and password reset.
- Lichess approval, and Chess.com linking against the live server.
- Step-up.
- Cancel, pause and resume.

## gaps
- Real Play purchases need the Play Console products (coaching with base plans monthly and yearly and their trial offers, coaching_lifetime), a licence tester, a phone with Google Play, and a server with Google purchases configured. Until then treat purchase, trial, plan change, acknowledgement, pending approval and in-app messages as tested with doubles only.
- Google sign-in, Lichess approval, real sign-up and real password reset still need one manual pass on a phone.
- Sign in with Apple is built but off on both Clerk instances, so it stays hidden and was never tried for real.
- Step-up (AU7) needs a device check as soon as a screen that uses it, such as deleting the account, is merged.
- sign-out-proof.sh was not run, because its default letters belong to other teams. The orchestrator should run it once after the merge.
- Terms, Privacy, Contact, Home and the legend game are screens of other teams and are not in this branch. My buttons open their routes; I did not check where they land.
- Clerk's dev instance asks for passwords of 15 or more characters while the field's hint says 8 or more. Check that the production instance accepts 8, or change the hint.
- TalkBack was not used by hand on a device. Labels, headings and live regions are in the code; the tests do not check spoken output.
- The R11 pictures come from a build made before the last small fixes; those did not touch the switch.

## sharedChanges
- core/data purchase/*: PurchaseCenter, store types and server calls for Google purchases; service/StepUp.kt; FixtureStore with the rc_store launch extra (13b15edf, inside the shell's 20aadfd5)
- Features can add layers and notices above the app (ScreenRegistry.layer, notice); Navigator.routeAfterSignIn; LocalIsFirstScreen; LocalStepUp in AppShell; fixture sign-in (dacdca0c)
- Design system: RcBarLayout inside RcTopBar and the set-up frame; plan card and plan table hold large letters (ab3187b2)
- Design system: RcBanner stacks its button below the text above font scale 1.3; RcCodeField starts a new code when a digit is typed after a full one (e709bb2c)
- scripts/check-release.sh: com.android.vending.BILLING added to the planned permissions (b48722d3)
- apps/android/README.md: how to run NewcomerTest (da5bb5c5)