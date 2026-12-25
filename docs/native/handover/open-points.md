# Open points for the merge, the regression and the fix agents (kept by the orchestrator)

## Both apps
- After the merge, walk the ways from one team's screen into another's: Learn position/opening -> bot game, opening -> sign-in, Review -> Train, Home -> everything. In the feature branches these ended on stand-in screens.
- An opening is addressed by its `ref` on the web (`PlayHubLink.opening` is documented as a slug). Check that "Play This Opening" really starts from that opening.
- No other team's stand-in ("This screen is not built yet") may be reachable.
- Bot game of a person without membership: play, leave, restart the app, resume (R22), from the Play hub to the end.
- Greeting of the fixtures ("Good evening") against the 9:41 of the status bar in store pictures.

## iOS
- RCBoardView: at most 760 wide in play, 600 in review on iPad. No .focusable or .onKeyPress around the board.
- Debug route `app:search` exists in ios-learn and ios-shell: keep one.
- LearnButtons / LearnEnds in ios-learn: use the shared versions of native/ios-shared.
- Learn root: while search results show, the top border of the search field touches the rule under the section tabs.
- TabShell: the keyboard covers the tab bar (d79232f1 in ios-learn); keep that after merging ios-shell.

## Android
- Keep the measured RcTopBar of android-shell (AppTopBar cuts titles at 360 dp).
- RcMotionSetting.Full must still respect the system's reduced motion (R14).
- LinkRouter and web fallback pages must not show web prices (R28).

## Added 08:48 from the finished features

### Both apps
- LIVE, never proven end to end: queue match between two test users, friend link made in the app and accepted by the other, arena join/start/standings, legend game start, watching a game. iOS: `scripts/play-live.sh queue|friend|accept|dead|arena|arena-start`. Do these right after the game team's merge.
- Leaving a game before it began can block both players for up to 30 minutes: always finish or resign test games.
- Arena start on the local server: rig-arena-d-02-24-at3 stayed in "lobby" after its start time. Find out if the local server starts arenas at all; if not, test arenas on fixtures and say so.
- The person without a membership: Play hub -> bot game -> leave -> restart the app -> resume -> finish (both apps; stored in folder `bot-games`, route `device-<uuid>`).
- Ways to walk: Learn -> bot game; "Sign In to Play" -> sign-in and back; "See Membership" -> paywall; Terms/Privacy/Contact from sign-in and paywall; result card -> review; Home -> each tab; streak and milestones sheet on top of the real shell.
- Sign-out proof after the merge (Android `scripts/sign-out-proof.sh`, iOS the live check O -> P).
- Published lessons do not exist on dev: lessons stay proven with fixtures only.
- The empty tournaments list says "New arenas open most evenings.": owner must confirm.
- Password hint says 8 or more characters; Clerk's dev instance asks for 15. Check what production asks, or word the hint after the server's answer.

### iOS
- PlayUITests as a whole on the merged tree; largest text again; iPad pictures of queue, share position, invite sheet, arena menus.
- Challenge waiting screen: "Tell me when they join" -> navigator.present(.notificationPrompt(.challenge)) once the shell is merged.
- Arena name cut in the top bar at the largest text.
- Accessibility: no accessibilityElement(children: .contain) directly under the shell's screen container (inner identifiers disappear).
- Times are always 24-hour: follow the phone's setting.

### Android
- :app:lintDebug fails with 9 errors on the generated art until android-game (ff5d73ee, Conventions.kt) is merged. It must be clean afterwards.
- OnTabReselected of the shell: scroll Home and Train to the top.
- ComponentTest.kt: a small conflict between android-home-train (RcTabs test) and android-shell: keep both tests.
- Offline end of a bot game: does the card say "Saved on this phone..." or stay on "Analysing 0 %"?
- Step-up sign-in before deleting the account: check on a device once settings are merged.
- TrainLiveTest never passed from start to end; repeat it on a calm machine.
- PositionScreen can use the title "Legend Position" at every width with the measured bar.
- iOS, must have: a UI test in which a board opens unplayable and becomes playable (e.g. a fixture game as Black against the bot), taps a move and checks the app still answers. The freeze fixed in 6a0c4e6a / bd445cc9 was found only in a live game. Look for the same pattern elsewhere: becomeFirstResponder, focus or state changes inside updateUIView / updateUIViewController.
