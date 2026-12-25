# ReplayChess for iOS

SwiftUI, iOS 17 and later, iPhone and iPad, Swift 6. Rules and contracts: `docs/native/ARCHITECTURE.md`. Specs: `docs/native/analysis/`.

## Start here

You need Xcode 27.3 with its licence accepted and `xcodegen` 2.45 or later. Nothing else: a new git worktree builds as it is. Work in `Packages/ReplayKit/Sources/RCFeature<Yours>` and its test target; every service is connected already.

```bash
cd apps/ios
scripts/build.sh                                                   # the app, Debug, for the simulator
scripts/run-sim.sh --fixtures member-default --route /train/bank   # your screen with recorded answers
scripts/screenshot.sh --route /train/bank --out ~/bank.png --dark --size small --zoom 0,58,402,60
scripts/run-sim.sh --local --as D --route /train/bank              # the server on this Mac, signed in as E2E user D
scripts/test.sh --mac RCFeatureTrainTests                          # logic, on the Mac: the fastest loop
scripts/run-sim.sh --release                                       # gives the simulator back. Always.
```

**1. Add a screen.** Answer its route in your feature's `screen(for:)`, in place of `UnbuiltScreen` ([example](#add-a-screen)). `grep -rn UnbuiltScreen Packages/ReplayKit/Sources/RCFeature*` shows what is left.

**2. Fixture mode** is the place to build and to check every state: the real stores and the real engine above recorded answers, a scripted game server, a clock that stands at 2026-12-24 18:30 UTC, pictures, and no network. The scenarios are the folders of `packages/native-fixtures/scenarios` (`member-default`, `new-user`, `non-member`, `lapsed`, `offline`, `errors-500`, `maintenance`, …). A request without an answer is logged as `No fixture: GET /api/…`: add it in that package, never in Swift. Socket stories (a game, a search, an arena): `scripts/run-sim.sh --fixtures member-default --route … -- -RCSocket queue-match-found`; the names are in the scenario's `index.json`.

**3. Screenshots.** `scripts/screenshot.sh` starts the last build in a clean state and waits until the first screen is there. `--dark`, `--size phone|small|large|ipad`, `--text accessibility-extra-extra-extra-large`, `--contrast`, `--landscape` (iPad), `--zoom x,y,w,h` in points for a second picture at 4x with hard pixels. It does not build: run `scripts/build.sh` first after a change.

**4. A real server.** `--local` is the server of this branch on `http://localhost:3100` (`scripts/native/dev-server.sh status`; what it can and cannot do: `docs/native/BACKEND.md`). Without it the app talks to the deployed dev site, which does not have the new endpoints yet. `--as <letter>` signs in with a one-time ticket; your letter is in `scripts/native/rig/README.md`. Afterwards the session stays, so `scripts/screenshot.sh --local --route …` shows the same person. In Xcode: the scheme "ReplayChess Local".

**5. When something looks broken in the services,** run `scripts/live-check.sh O P`: sign-in, `/api/me`, `/api/home`, the socket, the engine, sign-out, and nothing of the first person is left for the second.

### What exists

| You need | Use |
|---|---|
| Data | `services.api.value(.bank())`: one factory per endpoint in `RCData/Models/*.swift`. Errors are `APIError` |
| Who is there, membership, flags | `services.session.me`, `.isMember`, `.flag("weakness")` |
| Settings | `services.prefs.value`, `services.prefs.update { … }`; only on this device: `prefs.device` |
| Writes that must survive a lost connection | training answers: `services.outbox`; everything else: `services.writes` |
| Files of your own about a person | `services.files.folder("bot-games", of: ref)`: the whole folder goes at sign-out. Nothing personal in `UserDefaults` or anywhere else |
| Live games, search, arenas | `LiveGameController`, `QueueController`, `ArenaRoom`, `ChallengeWatch`, `PresenceWatch` (RCRealtime) |
| News from elsewhere | `services.realtime.events([…])`; load again at `RealtimeEvent.resync`. Toasts for challenges, pairings and milestones, the badge of the Train tab and the membership are done by the app (`UserEvents`): do not start it again |
| Bot games, practice, puzzles, lessons, review steps | `BotGame`, `PracticeSession`, `PuzzleRun`, `OpeningRun`, `LessonPlayer`, `MomentRun`, `GameLine`, `GameGrades` (RCChess) with `services.engine`, the one engine of the app |
| Now | `services.clock`, never `Date()` |
| Sounds, haptics | `services.sounds.play(.move)`, and `.prepare()` before a board; `@Environment(\.rcHaptic)`. Settings are applied for you |
| A short message | `@Environment(\.toasts) var toasts`, `toasts?.show("Link copied.", kind: .success)`. Several wait for each other and all are seen. Messages about the same thing share an id and replace each other: `toasts?.show(RCToast("Illegal: the knight is pinned", id: "game"))`. `seconds:` for another time, `toasts?.dismiss(id:)` when the thing is over |
| Two or three buttons that belong together | `RCButtonRow { RCButton("Decline", kind: .secondary, fills: true) {…}; RCButton("Accept", fills: true) {…} }`: one row, or a column when a title does not fit (large text, small phone). Never an `HStack` of buttons |
| Words with a button at their end | `RCActionLine { Text(…) } actions: { RCButton("Retry", kind: .text) {…} }`: the button goes below when the words need the width |
| Pictures | `RCAvatarView`, or `LazyImage` of NukeUI. `AsyncImage` shows nothing in fixture mode |
| Paywall, other screens | `navigator.showPaywall(…)`, `navigator.push(…)`, `.present(…)`, `.open(path:)` |
| No connection | `@Environment(\.isOffline)`. The chip under the top bar of a tab, and the sheet behind it with what still works, are the shell's |
| Ask for notifications | `navigator.present(.notificationPrompt(.reviewComplete))` at the end of a review, `.bankAdd` after a mistake was saved, `.challenge` and `.settings` from a button. The shell knows whether it may ask now; nothing else may lead to the system's question |

Components of RCDesign (every one with all its states: `scripts/screenshot.sh --route /dev/gallery/<page>`, pages in `RCBoard/Gallery/RCGallery.swift`):

- Buttons and choices: `RCButton`, `RCIconButton`, `RCChip`, `RCChipGroup`, `RCSegmented`, `RCTabs`, `RCSelect`, `RCCheckbox`, `RCRadioRow`, `RCSwitchRow`, `RCSlider`, `RCStepper`
- Fields: `RCTextField`, `RCTextArea`, `RCSearchField`, `RCCodeField`
- Lists and cards: `RCRow`, `RCRowGroup`, `RCMenuRow`, `RCSettingsRow`, `RCCard`, `RCPageHeader`, `RCDisclosure`, `RCTag`, `RCAvatarView`
- States: `RCSkeleton…`, `RCSpinner`, `RCEmptyState`, `RCErrorState`, `RCBanner`, `RCOfflineChip`, `RCStatusLine`
- Numbers: `RCStatTile`, `RCStatGrid`, `RCRatingChart`, `RCEvalGraph`, `RCProgressBar`, `RCStepProgress`, `RCRing`, `RCStars`, `RCGradeBadge`
- Plans: `RCPlanCard`, `RCPlanTable`, `RCFeatureList`. Sheets: `RCSheet.swift`

RCBoard: `RCBoardView` with `BoardController` (interactive), `RCMiniBoard`, `RCBoardPicture`, `RCPlayerBar`, `RCClock`, `RCEvalBar`, `RCMoveStrip`, `RCMoveList`, `RCControlBar`, `RCReviewBar`, `RCGameZone`, `RCResultCard`.

## Scripts

```bash
scripts/generate.sh                  # project.yml → ReplayChess.xcodeproj (not in git); build.sh and test.sh call it
scripts/build.sh                     # RC_CONFIG=Release scripts/build.sh for the others
scripts/build.sh --device            # a device build without signing
scripts/build.sh --mac               # only the package, for the Mac
scripts/test.sh                      # the app's unit tests
scripts/test.sh --ui                 # UI tests; --ui ShellUITests/testTabsKeepTheirState for one
scripts/test.sh --mac [filter]       # package tests on the Mac
scripts/test.sh --package [targets]  # package tests in the simulator (snapshots, UIKit)
scripts/live-check.sh O P            # the whole app against a real server
scripts/live-shell.sh A              # links, background, restart, notifications against a real server
```

The scripts print only our own warnings, errors and test results; the full log is in `~/.config/replay-chess/build/native/logs/`. On the shared Mac they build and lease simulators through `farm` (ARCHITECTURE §5.2).

Build folder and simulator lease are named after your git worktree, so set nothing. `RC_AGENT=<name>` is for a second agent in the same worktree. All worktrees share the downloaded packages and the compiler's cache (`_lib.sh`, `use_packages`), so the first build of a new worktree compiles only our own modules: 51 s instead of about 145 s on the busy Mac. `RC_CACHE=no` builds without the cache. Versions of packages are fixed in `Config/Package.resolved` and `Packages/ReplayKit/Package.resolved`.

## Layout

| Path | What |
|---|---|
| `project.yml` | the Xcode project. New files in `ReplayChess/` need `scripts/generate.sh`; files in the package do not |
| `Config/*.xcconfig` | everything that differs between builds. No secrets. Your own values go into `Config/Local.xcconfig` (see `Local.example.xcconfig`) |
| `Config/ReplayChess.storekit` | the three products, for purchases in the simulator (used when you run from Xcode) |
| `ReplayChess/App` | `AppModel`, `Composition` (which class stands behind each service), the app delegate |
| `ReplayChess/Shell` | what fills the window, tabs, stacks, sheets, bars, links |
| `ReplayChess/Services` | Sentry and PostHog, push, sounds and haptics with the person's settings, pictures |
| `ReplayChess/Resources` | Info.plist, entitlements, privacy manifest, pictures. `Config/Info-Debug.plist` is made from Info.plist and adds local networking |
| `Packages/ReplayKit` | everything else: `RCChess`, `RCEngine`, `RCDesign`, `RCBoard`, `RCData`, `RCRealtime`, twelve `RCFeature…` targets |

| Build | Backend | Debug code |
|---|---|---|
| Debug | dev | yes: fixtures, launch arguments, local networking |
| Staging | dev | no. TestFlight for the team |
| Release | production | no |

The bundle id is written in `Config/Base.xcconfig` and nowhere else (the product ids of the StoreKit file start with it; a test compares them).

## Add a screen

1. Its route is a case of `AppRoute` (RCData). `traits` says which feature draws it, in which tab it opens, and whether it is pushed, a sheet or a cover.
2. Answer it in the feature's `screen(for:)`, in place of `UnbuiltScreen`.
3. In the view: `@Environment(\.services)` for data, `@Environment(\.navigator)` to go on.

```swift
struct BankScreen: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var isActive       // false while another tab or screen is in front: stop timers
    @Environment(\.tabReselectCount) private var reselect   // changes when the current tab is tapped: scroll to the top
    @Environment(\.rcReduceMotion) private var reduceMotion // the system's setting and the person's own

    var body: some View {
        ScrollView { … }
            .topBarTitle("Mistake Bank")
            .topBarTrailing { Button { … } label: { … } }
    }
}
```

The shell gives every screen its ground, its top bar and the room for both bars as safe area, so a scroll view runs under them by itself. A screen whose traits say `topBar: .none` draws its own bar with `RCTopBar`. A sheet sets its heights with `presentationDetents` on its first screen.

## Launch arguments (Debug)

| Argument | Meaning |
|---|---|
| `-RCFixtures <scenario>` | a scenario of `packages/native-fixtures`; the clock stands still at 2026-12-24 18:30 UTC |
| `-RCRoute <path>` | a web path, or `app:account`, `app:paywall/trial_used`, … for a screen without one (`AppRoute+Debug.swift`) |
| `-RCAppearance light\|dark\|system` | overrides the person's theme |
| `-RCConsent ask` | fixture mode shows the privacy question, as after an install |
| `-RCServer local` | the server on this Mac, `http://localhost:3100`, instead of the dev site. Live games stay on the dev game server |
| `-RCSocket <name>` | fixture mode plays only this socket story |
| `-RCShell <name>` | fixture mode, moments without a recorded answer: `ended`, `reconnects`, `pushDenied`, `closed`, `closedLate`, `broken`, `limited`, `challenged` (`ReplayChess/App/Debug.swift`) |

Without `-RCFixtures` and `-RCServer` the app talks to the dev site. The environment value `RC_SIGN_IN_TICKET` (from a script, `SIMCTL_CHILD_RC_SIGN_IN_TICKET` for `simctl launch`) signs in with a one-time ticket of Clerk's Backend API, after signing out whoever is there; the dev secret stays on the Mac (`docs/native/analysis/02` §12.2).

## App icon and launch screen

`ReplayChess/Resources/AppIcon.icon` is an Icon Composer file: its layers give the light, dark, clear and tinted looks of iOS 26 and later, and Xcode makes the pictures for iOS 17 and 18 from it. An `AppIcon` set in the catalogue would be ignored, so there is none. The file is a copy of `~/.config/replay-chess/build/native/assets/app-icon/ios/ReplayChess.icon`; change the drawing there (`src/rebuild.sh`). `LaunchMark` in the catalogue is written by `packages/native-design`.

## Links

`replaychess://…`, `tech.playchess.app://…` and https links of `www.playchess.tech` (and of the dev host in Debug and Staging) go through `LinkRouter`. A link that arrives before sign-in is kept and opened afterwards. One of ours that names nothing (a bad id) shows "Page Not Found"; an address that only the web has opens in the system's browser, never inside the app. Universal links need `/.well-known/apple-app-site-association` on both hosts, with the team id.

    xcrun simctl openurl booted "replaychess://train/bank"

In UI tests `XCUIDevice.shared.system.open(url)` opens a link in the running app; `XCUIApplication.open(url)` ends the app first.

## Coming back

- From the background: the same screen; the socket closes by itself after ten seconds without a game and comes back at once.
- After the system ended the app: the tabs and their screens of the last three hours (`AppPlace`), only for the same person. After the person closed the app by hand while it ran: Home.
- After the session ended by itself: a sheet says so, and the same person comes back to the screen they were on.
