# ReplayChess native apps: architecture and rules for builders

Status: binding for every builder. Written 2026-12-24 on branch `native-apps`. The detailed specs are in `docs/native/analysis/01…12-*.md`; this file settles what they leave open. When a spec and this file differ, this file wins. When a spec and the web code differ, the code wins.

## 1. Rulings

| # | Topic | Ruling |
|---|---|---|
| R1 | Platforms | iOS 17.0+, iPhone and iPad (`TARGETED_DEVICE_FAMILY = 1,2`), Swift 6 mode, SwiftUI, Xcode 27.3. Android `minSdk 26`, `compileSdk 37`, `targetSdk 36`, Kotlin 2.5.0, Compose BOM 2026.12.00, AGP 9.4.1, Gradle 9.8.1, JDK 21. Versions: `12` §1 and §2.3 |
| R2 | Ids | Bundle id and applicationId `tech.playchess.app` (owner can change it until the first store upload: keep it in ONE place per platform). Kotlin namespace root `tech.playchess.replaychess`. URL scheme `replaychess`. Universal link host `www.playchess.tech` and `playchess.tech`, plus the dev host |
| R3 | API models | Hand-written `Codable` / `kotlinx.serialization` models from the type dictionary in `01` Appendix A. No generators. Unknown fields ignored, unknown enum values decode to an `.unknown` case, never a crash |
| R4 | Realtime | Own small Socket.IO v5 client (WebSocket only) on `URLSessionWebSocketTask` / OkHttp. No stock client. `proto` is the number 2, no `Origin` header |
| R5 | Chess rules | One-to-one ports of chess.js 1.4.0 behaviour in pure Swift and pure Kotlin. No chess library. `04-chess-vectors.json` must be green on both |
| R6 | Engine | Fork of **Chal** (MIT, C99) in `packages/native-engine`, one C interface (`04` §2.1), used by both apps. No Stockfish, no GPL code anywhere in the apps |
| R7 | Tabs | Five: **Home, Play, Train, Learn, Review**. Profile and Settings open from the avatar in the top bar. Tournaments open from Play and Home |
| R8 | Lichess linking | `POST /api/accounts/lichess/exchange` (`01` B2, `11` B1), not the start/finish pair of `02` |
| R9 | Push devices | Separate route `POST/DELETE /api/me/push-devices` (`10` B6, B8). APNs direct for iOS, FCM HTTP v1 for Android |
| R10 | Minimum version | Header `x-rc-client: ios|android/<semver> (<build>)`; 426 `client_upgrade_required`; min and latest version per platform in `GET /api/system/notice` (`01` A1) |
| R11 | Purchases | StoreKit 2 and Play Billing, verified by the server (`02` §9.3), monthly and yearly in one group, lifetime as a one-time product. A build flag `RC_STORE_PURCHASES` hides every price and buy button. No web checkout link and no mention of cheaper web prices in either app |
| R12 | Non-members | Onboarding's plan step has "Not Now". A signed-in non-member can use: bot games, Learn catalogue, tournaments list, profile, settings. Member features show the paywall card in place |
| R13 | Assets | **Changed by the owner on 2026-12-25; this overrides any task prompt or spec that says otherwise.** The board uses the owner's own images from the repo: pieces from `apps/web/public/chess-icons`, move and result badges from `apps/web/public/board_icons/svg`. Sounds: the new original set in `packages/native-design/sounds` (approved by the owner), not `apps/web/public/sounds`. 3D art: our own. Fonts under OFL |
| R14 | Motion | The system Reduce Motion setting always wins |
| R15 | Production host | `https://www.playchess.tech` (the apex redirects and drops the token) |
| R17 | Pieces | **Changed by the owner on 2026-12-25; overrides any prompt.** The 12 pieces of `apps/web/public/chess-icons`, unchanged in design, delivered by `packages/native-design/pieces` as high-resolution masters of the same art. The new "Modern cut" and "mini" sets in `build/native/assets/pieces-*` are NOT used. Draw exactly like the web: the image canvas at 85% of the square ("Large" 93%), shadow y 2 blur 3 black .3 (white pieces) or .5 (black pieces), lifted y 6 blur 6 .35, none for the "flat" setting. Resource names stay `piece_wk` … `piece_bp`. Cache one scaled bitmap per board size, high-quality downsampling, never upscale at draw time |
| R18 | Phone review | Follow the web phone layout and `V3ReviewSummaryFolded`, not `V3KeyMomentsFolded` |
| R20 | Move and result badges | **Owner, 2026-12-25; overrides `05` §8.7 and any prompt.** Use the owner's SVGs of `apps/web/public/board_icons/svg` with the web's mapping (`apps/web/components/board/BadgeLayer.tsx`, `badge-icons.ts`), as vector assets. Do not redraw them |
| R21 | App icon and logo | The existing ReplayChess logo (knight in a ring with crossed swords: `mobile_icon_perfect.png`, `chess-logo-bnw.png`) is the brand mark. The store icon is a clean remaster of it, not a new symbol |
| R19 | Tab bar | 56 pt/dp plus the safe area, never squeezed. Fold boards that show 45 to 54 are drawing accidents |
| R22 | Non-members and bot games | A signed-in non-member plays bot games on the phone only: not saved on the server, no review, one clear line that says so. "Not Now" is a per-user flag on the device. Member tabs show the paywall card in place. No server change |
| R23 | URLs | Register both schemes, `replaychess` and `tech.playchess.app`. Universal and app links claim `www.playchess.tech` and the dev host only, never the bare domain |
| R24 | Look before sign-in | Legends, openings, tournaments and shared links open without an account (Apple 5.1.1(v)) |
| R25 | Live game in the background | Keep the server's limit, warn the player before they leave, and reconnect at once on return |
| R26 | Push at launch | Review ready, challenge accepted, invited, training reminder. No push for match found |
| R27 | 3D art style | Direction "bold": big simple forms, near-black, ivory and brass, materials swap between light and dark. Kit: `build/native/art/kit.py` |
| R28 | Legal and help pages | Terms, Privacy, Cookies, Licences and Help are shown as native text inside the app, never as the website with its menu, prices or `/pricing` links. The app version of the Terms says that prices are shown by the store. On paywall and sign-up they open the same native page |
| R29 | Prices and trials | Every price, period and trial comes from the store at run time (StoreKit, Play Billing). No fixed price anywhere, also not on sign-up (the board `V3iPhoneSignUp` has one: leave it out). Show a trial only if the store says the person is eligible; text: "Free trials are offered by the App Store" / "Google Play" |
| R30 | Sign-up line | Above every sign-up button, also Apple and Google: "By continuing you accept the Terms and the Privacy Policy", with links, before an account is made |
| R31 | Age | 16 and over, as in the Terms. No date of birth is asked in version 1 |
| R32 | Consent | No analytics event leaves the app before the person allows it. No Sentry session replay in version 1: rate 0, no switch, no code path. Crash reports carry no name, e-mail, chess text or coach text |
| R33 | AI consent | The sheet names OpenRouter, says what is sent (the position, moves, evaluation and the question) and why, with Allow and Not Now, and can be changed in Settings. Accounts made on the web are asked too, before the app shows AI text |
| R34 | No dormant features | Nothing hidden or unfinished in a store build. No `time-sensitive` entitlement. Link hosts follow R23 (remove the bare domain from `RC_LINK_HOSTS`) |
| R35 | Reports | "Report" on players, games, shared positions with a note, tournaments made by players, and every coach answer |
| R16 | AI coach | One-time consent sheet before the first question (what is sent, to whom, Allow / Not Now), stored in preferences; "Report This Answer" on every coach message |

## 2. Repository layout

```
packages/native-design/     tokens, flat icons, fonts, pieces, sounds, 3D art, build script → generates into both apps
packages/native-engine/     Chal fork (C99), C interface, UCI main, bench, perft, calibration ladder
packages/native-fixtures/   JSON answers for fixture mode, shared by both apps (one file per endpoint and state)
apps/ios/                   project.yml (XcodeGen; .xcodeproj is not committed)
  ReplayChess/              app target: App, tab shell, navigation, deep links, push, StoreKit config, assets, privacy manifest
  ReplayChessTests/ ReplayChessUITests/
  Packages/ReplayKit/       local Swift package, all code
apps/android/
  app/                      application: shell, navigation, deep links, FCM, manifest
  core/{designsystem,chess,engine,data,realtime,board}/   feature/{auth,home,play,game,train,review,coach,learn,profile,settings,tournaments,membership}/
docs/native/                this file, analysis/, STATUS.md
```

### 2.1 Modules (same names on both platforms)

| Swift target | Gradle module | Holds | May depend on |
|---|---|---|---|
| `RCChess` | `:core:chess` (plain JVM) | rules, SAN, FEN, PGN, end tests, clock maths, bot strength table and move choice, local game runner and journal, trainer judge, lesson machine, drill judge, Glicko preview, win % and review codecs | nothing |
| `RCEngine` | `:core:engine` | C engine target + one actor/host class (`04` §2.1 rules) | RCChess |
| `RCDesign` | `:core:designsystem` | generated tokens, fonts, icons, art, every reusable component, haptics, sound player | nothing |
| `RCBoard` | `:core:board` | interactive board, static mini board, badges, arrows, promotion picker, eval bar, player bar, clock view, move strip | RCChess, RCDesign |
| `RCData` | `:core:data` | API client, all DTOs, errors, SSE, session store (me, entitlement, flags), preferences store, caches, attempt outbox, path → route mapper, fixture transport, `AppRoute` | RCChess |
| `RCRealtime` | `:core:realtime` | Socket.IO client, connection manager, server clock, game reducer, view state, queue machine, arena reducer, user events | RCChess, RCData |
| `RCFeature…` | `:feature:…` | screens and their view models | all of the above, never another feature |

Features never import each other. They navigate with `AppRoute` through the `Navigator` given by the app shell.

### 2.2 Shared contracts

- **`AppRoute`** (RCData / core:data): one enum/sealed type for every destination, with a parser from web paths and universal links (`01` §6.3, `10` §11, `07` deep links) and tests for every path family. Unknown paths open in an in-app browser on our own domain only.
- **`Navigator`**: `push(route)`, `present(route)`, `replace(route)`, `pop()`, `switchTab(tab)`, `showPaywall(reason)`, `openSystemURL(url)`.
- **`AppServices`**: one container created by the app: `api`, `session`, `prefs`, `realtime`, `engine`, `sounds`, `haptics`, `outbox`, `analytics`, `clock`. Passed through the SwiftUI environment / a CompositionLocal plus Hilt.
- **View models**: `@Observable @MainActor final class` on iOS, `ViewModel` + `StateFlow` on Android. One explicit state type per screen; every state listed in the specs is reachable.
- **Errors**: one mapper from API error to UI reaction (`02` §1.5). Screens never show raw errors.

### 2.3 Fixture mode (debug builds only)

Launch argument `-RCFixtures <scenario>` (iOS) / intent extra `rc_fixtures` (Android) swaps the HTTP transport and the socket for recorded JSON in `packages/native-fixtures`, signs in a fake member "knightowl_88", and freezes the clock. `-RCRoute <path>` opens a screen directly. This is how screens are reviewed, how snapshot tests run, and how store screenshots are made. Fixture code is compiled out of release builds. Fixture data uses invented players only.

## 3. Look and feel

1. Follow `05-design-system.md` and `packages/native-design`. No literal colours, sizes, fonts or durations in feature code.
2. Layout references, in this order: the shipped web app at phone width (`ref/app-light`, `ref/app-dark`), the compact boards of the owner's iPhone Fold canvas (`ref/fold/png/folded`) and wide boards for iPad, tablets and foldables (`ref/fold/png/open`), then `ref/boards/{iphone,android}`. All under `~/.config/replay-chess/build/native/`. Index: `analysis/06-screens-capture.md` and `ref/fold/INDEX.md`.
3. Native feel on top of that look: system gestures (edge swipe back, predictive back), system sheets with our square styling, haptics on piece moves and grades, pull to refresh, context menus, share sheet, Dynamic Type / font scale, VoiceOver / TalkBack, keyboard on iPad.
4. **Edges must be crisp.** Vector or @3x assets only, lines aligned to device pixels, no scaled-up bitmaps, no blurred text.
5. Screens lay out from the size they are given (iPhone SE to iPad 13", iPhone Duo, Android 360 dp to tablets), never from a device name.

## 4. Definition of done for any screen

1. All states of the spec exist and were looked at in fixture mode, light and dark.
2. Screenshots taken from a running simulator or emulator, opened, compared with the reference image, then **zoomed in at 4x or more** on text, hairlines, icons, art and board edges. Fix anything soft, clipped, misaligned or overlapping.
3. Largest accessibility text size does not hide an action; every control has a label; targets are at least 44 pt / 48 dp.
4. Works against the real dev backend with an E2E member, not only with fixtures.
5. Unit tests for the logic; no compiler warnings in our code.

## 5. Working rules

- Work only in the worktree your task names. Touch only the folders your task names. Shared files (`Package.swift`, `project.yml`, `settings.gradle.kts`, `libs.versions.toml`, contracts registry) are edited with small precise edits; read them again right before editing.
- In the base worktree do not commit; the orchestrator does. In your own feature worktree commit as in §5.1. Nobody pushes, deploys or opens pull requests.
- Never print secrets. Never touch production. No destructive database commands; schema changes are migration files only (`CLAUDE.md`).
- iOS builds: `export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`, a derived-data folder of your own (`-derivedDataPath ~/.config/replay-chess/build/native/dd/<you>`), and a leased simulator (§5.2).
- Android builds: `export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ANDROID_HOME=$HOME/Library/Android/sdk`. Use a leased emulator (§5.2).
- The session scratchpad is shared by every agent. Create your own subfolder named after your task and run scripts only from there; never run or overwrite a script you did not write.
- Do not upgrade or uninstall Homebrew packages. If you need a tool, install it with `HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_UPGRADE=1` and say so in your report.
- Logs go to files under `~/.config/replay-chess/build/native/logs/`; read only failures.
- Report results as they are. "Not run" is a valid result; a guess is not.

**Databases and production are off limits.** No agent uses the Neon tools or connects to a Neon database, not even read only (only the orchestrator does, on the `dev` branch). No request goes to the production API, game server or databases.

### 5.1 Branches and merging

- Base branch: `native-apps` in `/Users/rohitpandit/open_source/cbt-wt/native`. Foundations are built there.
- Feature work happens in one git worktree per feature and platform: `/Users/rohitpandit/open_source/cbt-wt/native-w/<name>` on branch `native/<name>` (for example `ios-train`, `android-train`). Own only the folders your task names, so merges stay clean.
- In your own feature worktree you DO commit, in small commits, with this last line: `Co-Authored-By: Claude Code <noreply@anthropic.com>`. Never push. Never rewrite history. Never commit in another agent's worktree.
- If a shared module (design, board, data, realtime, shell) lacks something: first look for what exists; then make the smallest additive change in its own commit whose subject starts with `shared:`. Never rename or remove shared API. Before you finish, merge `native-apps` into your branch, build and test again.

### 5.2 Devices and heavy work: always through the farm

This Mac has 14 cores and 36 GB for everyone. Tool: `~/.config/replay-chess/build/native/bin/farm` (run it with `--help`).

- `farm run ios-build -- xcodebuild …`, `farm run android-build -- ./gradlew …`, `farm run blender -- …`, `farm run heavy -- …` for anything else that uses many cores. Give the Bash call a long timeout or run it in the background; the queue can take minutes.
- iOS sizes: `farm acquire ios <you> phone|small|large|ipad` (call again to switch size). Android sizes: `adb shell wm size/density`, see `farm --help`; reset them before you release.
- Xcode 27.3 with the iOS 27.3 simulator is installed and ready, so iOS work is tested on a simulator, not only on macOS.
- `farm acquire ios <you>` prints `UDID=…`; `farm acquire android <you>` prints `SERIAL=…`. The device is yours until `farm release <you>`; renew within 40 minutes. Exit 75 means all are busy: do other work, then try again. Never start your own simulators or emulators.
- Hold a device only while you use it. Write code and unit tests first, then lease, test everything in one go, release.

### 5.3 Testing is part of the work, not a step at the end

1. Unit tests for every view model and mapper, with all states.
2. On the device, in fixture mode: every screen and state you own, light and dark, smallest phone (375 pt / 360 dp), normal phone, tablet or iPad, and the largest text size. Take the screenshots, OPEN them, compare them with the reference image, zoom in on edges and text. Look for: clipped or overlapping text, content under the status bar, home indicator or tab bar, wrong insets, broken scrolling, blurry art, empty gaps, wrong colours in dark mode.
3. On the device, against the real dev backend with an E2E member: the main flow of your feature from start to end, plus one failure (offline or server error) and one return from the background.
4. A UI test (XCUITest / Compose UI test) for the main flow in fixture mode, so the merge can be checked again quickly.
5. Save final screenshots to `~/.config/replay-chess/build/native/shots/<platform>/<feature>/` with clear names, and list in your report what you checked by eye and what you did not.

### 5.4 Store rules every builder keeps

Acceptance list: `docs/native/store/compliance-checklist.md` (93 rows; look up the rows of your screens before you build them).

No private API, no code download, no tracking, no ads id. Ask for a permission only in context, after a pre-prompt, and keep working when it is refused. Purchases only through the store; no price, link or hint about the website in either app. Delete account inside the app, restore purchases, terms and privacy links on the paywall. Report and block wherever people see other people's content or AI text. No placeholder text, dead buttons, "beta" or "coming soon". No secrets in the binary, in logs or in crash reports. Everything works on IPv6-only and slow networks, and nothing crashes offline.
