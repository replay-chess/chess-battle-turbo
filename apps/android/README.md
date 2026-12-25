# ReplayChess for Android

Kotlin and Jetpack Compose. Rules for builders: `docs/native/ARCHITECTURE.md`. Versions and store set-up: `docs/native/analysis/12-toolchain-and-stores.md`.

## Start here (feature teams)

Everything below the screens works: session, API, preferences, outbox, socket, server clock, engine, sounds, haptics, toasts, badges, push hand-over and sign-out. You add screens in your `:feature:*` module and change nothing in `:app`.

1. **Phone.** `~/.config/replay-chess/build/native/bin/farm acquire android <team>` prints `SERIAL=…`; `export ANDROID_SERIAL=…`. Renew it within 40 minutes, release it when you stop looking.
2. **Run with fixtures**, without a network or an account: `scripts/run-emu.sh -f member-default -r /train`. The scenarios are in `packages/native-fixtures/scenarios`; its `socket/` scripts are ready as well, and each starts when your screen sends the command it waits for (`game:join`, `queue:join`, `tournament:watch`). Only `review-progress` starts by itself, with `-k review-progress`. The engine is the real one, the clock stands at the scenario's time.
3. **Add your screen**: see "Add a screen". Until then the route shows a page with its name.
4. **Look at it**: `scripts/screenshot.sh out.png light`, then `dark`. All components and board states are in the gallery: `scripts/run-emu.sh -n -r /dev/gallery`.
5. **Run against a server**: `scripts/run-emu.sh -t D -r /train` signs your E2E letter in on dev, with `-l` on the server of this Mac (`http://localhost:3100`). Which letter is yours: `scripts/native/rig/README.md`.
6. **Test**: `scripts/test.sh`. For a test on the phone, start with `fixtureStart(route)` from `FixtureModeTest.kt`. The clock of a Compose test runs ahead and closes a toast at once: set `mainClock.autoAdvance = false` to see one.

### What there is

| You need | Take |
|---|---|
| text, buttons, input | `RcText`, `RcButton`, `RcIconButton`, `RcLink`, `RcTextField`, `RcSearchField`, `RcSwitchRow`, `RcRadioCard`, `RcChip`, `RcSlider` |
| lists and cards | `RcCard`, `RcCardHeader`, `RcHubRow`, `RcSettingsRow`, `RcValueRow`, `RcStatGrid`, `RcPageHeader`, `RcTag`, `RcAvatarView` |
| loading, empty, failed | `RcSkeletonRegion` with `RcSkeleton…`, `RcSpinner`, `RcEmptyState`, `RcErrorState`, `RcBanner`, `RcNote`, `RcOfflineChip` |
| toast, dialog, sheet | `LocalRcOverlays.current`, not the windows themselves |
| progress and charts | `RcProgressBar`, `RcRing`, `RcCountdown`, `RcStars`, `RcRatingChart`, `RcEvalGraph` |
| a board to play on | `RcBoard` in `RcGameZone` or `RcStudyZone`, with `RcPlayerBar`, `RcClock`, `RcMoveStrip`, `RcMoveList`, `RcEvalBar`, `RcControlBar`, `RcReviewBar`, `RcResultCard` |
| a board to look at | `RcMiniBoard`, `RcBoardPicture` |
| a picture from an address | Coil's `AsyncImage`. The app's loader also knows the `fixture://` addresses and is emptied at sign-out |

- `RcBoard` follows the board settings and the haptics switch by itself. It plays the haptics of touching (select, illegal move, premove, arrow). The game screen plays the haptics of a move that landed, and every sound, through `LocalAppServices.current`.
- Set the new position at once on `BoardEvent.Move`; the board does not keep a move of its own.
- Something your feature stores per person needs a `SignOutStep` (`@Binds @IntoSet`). It can run twice. Then run `scripts/sign-out-proof.sh`.
- A service that exists in the debug build only is injected as `Optional<Lazy<T>>`.

### Speed

All worktrees share one Gradle daemon and one build cache, so a fresh worktree builds the app and runs all unit tests in about 40 seconds instead of 3 minutes. It stays so while a task has no absolute path among its inputs: a test that reads files of the repository takes the path from `RepoPath` (see `core/realtime/build.gradle.kts`). A new worktree needs no set-up file; `ANDROID_HOME` comes from `scripts/env.sh`.

## Set up

- JDK 21: `/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home`
- Android SDK in `~/Library/Android/sdk` with `platforms/android-37.1`, `build-tools/37.0.0`, `ndk/28.2.13676358`, `cmake/3.31.6`, `system-images/android-37.0/google_apis/arm64-v8a`. Install a missing one with `android --sdk=$HOME/Library/Android/sdk sdk install <name>`.
- Nothing else: Gradle comes with the wrapper, and its download is checked against a checksum.

## Every day

```
scripts/build.sh debug            # also: staging, release, bundle
scripts/test.sh                   # unit tests of every module; --lint adds Android lint
scripts/run-emu.sh -r /train/bank # build, install, start on a screen
scripts/screenshot.sh out.png dark
scripts/sign-out-proof.sh local   # two E2E members one after the other: nothing of the first may be left
scripts/check-release.sh          # what is in the store build: permissions, debug parts, 16 KB pages, engine names
```

The scripts use `ANDROID_SERIAL`, or the only phone connected. On a Mac with the farm (`docs/native/ARCHITECTURE.md` section 5.2), lease an emulator first and set `ANDROID_SERIAL`. Elsewhere `run-emu.sh` creates and starts the headless emulator `rc_phone` (1080 x 2400, 420 dpi, API 37).

UI tests need a phone: `ANDROID_SERIAL=… ./gradlew :app:connectedDebugAndroidTest`. A sign-up from the first screen to Home needs a process of its own: `adb shell am instrument -w -e rcNewcomer true -e class tech.playchess.replaychess.NewcomerTest tech.playchess.app.test/androidx.test.runner.AndroidJUnitRunner`.

## Builds

| Build | Back end | R8 | For |
|---|---|---|---|
| `debug` | dev | no | work, fixtures, `rc_route` |
| `staging` | dev | yes | testers |
| `release` | production | yes | the store |

- The back ends are in `app/build.gradle.kts`. All values there are public; the app holds no secret.
- `-Prc.storePurchases=false` hides every price and buy button.
- The upload key: copy `signing.properties.example` to `signing.properties`. Without it, `staging` and `release` are signed with the debug key and run on test phones only.
- `-Prc.posthogKey=phc_… -Prc.posthogHost=https://…` switches the analytics on, for people who allow them. Without a key nothing is collected.
- Push: put `google-services.json` in `app/`. Without it the app runs and never gets a push.
- A compiler warning fails the build. While you work, `-Prc.werror=false` lets it pass.

Debug builds take extras. `-S` matters: a scenario is chosen once per process.

| Extra | Meaning |
|---|---|
| `rc_fixtures` | a scenario of `packages/native-fixtures`, or `offline`: a member who used the app yesterday and has no network now |
| `rc_socket` | only this socket script of the scenario; `review-progress` then starts by itself |
| `rc_store` | how Google Play of a scenario behaves: `notrial`, `pending`, `cancels`, `fails`, `empty`, `offline`, `slow`, `other` |
| `rc_route` | the web path to open |
| `rc_server` | `local`: the server on this Mac, `http://10.0.2.2:3100`, instead of dev. Accounts and data are the same |
| `rc_ticket` | a Clerk sign-in ticket of the development instance; `rig ticket <letter>` makes one, `run-emu.sh -t` passes it on |

`staging` knows one extra: `--ez rc_engine true` plays one engine move in the shrunk build and logs `Engine probe: move …`.

```
adb shell am start -S -n tech.playchess.app/tech.playchess.replaychess.MainActivity --es rc_fixtures member --es rc_route /train
```

## Against the dev site

`scripts/live-check.mjs` signs an E2E member in. The secret and the member's address come from `apps/web/.env.test` (or `RC_E2E_ENV_FILE`) and stay in the script.

```
scripts/live-check.mjs P                    # the API client on this computer
scripts/live-check.mjs P --phone            # Clerk and the API client on ANDROID_SERIAL
scripts/live-check.mjs P --app /train/bank  # starts the installed debug app, signed in
```

## Modules

`:app` holds the window, the tabs, navigation, links and push. `:core:*` holds everything shared. Each `:feature:*` holds the screens of one area; it sees all of `:core:*` and never another feature. A module's build file has one or two plugin lines; the rest is in `build-logic`.

### Add a screen

The route is in `AppRoute` already. Register its screen in the feature's `XxxScreens.kt`:

```kotlin
internal class TrainScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.MistakeBank> { route -> MistakeBankScreen(route) }
    }
}
```

Inside a screen: `LocalNavigator.current`, `LocalAppServices.current`, `LocalRcOverlays.current` for a toast, a dialog or a sheet, and `RcTopBarContent(title, actions)` for the bar above it. `AppRoute.chrome` decides whether a screen has the bars. A route nobody has registered shows a page that says so.

### Add a service

The interfaces are in `core/data/…/service`. The module that implements one binds it with Hilt, and nothing else changes:

```kotlin
@Binds @Singleton fun session(store: ClerkSessionStore): SessionStore
```

Until then `AppServices` throws an error that names the missing service.

## App icon

`app/src/main/res`: the adaptive icon (`mipmap-anydpi`, layers in `mipmap-*`), the one-colour picture for themed icons (`drawable/ic_launcher_monochrome`), flat pictures for tools that cannot draw an adaptive icon, and `drawable/ic_notification`. They are copies of `~/.config/replay-chess/build/native/assets/app-icon/android/res`, bitmaps as lossless WebP; change the drawing there (`src/rebuild.sh`), not here. The splash screen shows `brand_splash` of the design package.

## Do not edit

`core/designsystem/…/generated` and most of `core/designsystem/src/main/res` are written by `pnpm --filter @repo/native-design build`.
