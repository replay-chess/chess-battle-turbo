# 12 · Toolchain, SDK versions and store rules (iOS and Android)

Code read from commit `d1837f2e`. Web sources read on **2026-12-24**; every version is the newest stable on that day. `web/` means `apps/web/`. "Proposal" means not in the code today.

This file owns versions, compatibility, SDK choice, store rules, store assets and the owner's list. It does not repeat:
- auth, Clerk settings per instance, billing contracts and account deletion: `02-auth-account-billing.md`
- the socket protocol: `03-realtime-game.md`

**Not tested:** no project has been compiled with this version set yet. The first scaffold must prove it (§10).

## 0. The short version

1. **iOS:** Xcode 27.3, iOS 27.3 SDK, minimum iOS 17.0, Swift 6 language mode, SwiftUI.
2. **Android:** AGP 9.4.1, Gradle 9.8.1, Kotlin 2.5.0, Compose BOM 2026.12.00, compileSdk 37, targetSdk 36, minSdk 26, JDK 21 to build. AGP 9.5.3 exists but is outside Kotlin 2.5.0's tested range.
3. **Clerk has native SDKs for both** (iOS 1.8.2, Android 1.5.3) with ready UI, passkeys and step-up.
4. **Do not use the stock Socket.IO clients.** Write a small one on each platform (§4).
5. **iOS must sell the membership with in-app purchase.** Guideline 3.1.3(b) lets web members use the app only if the same thing is also sold in the app. Android may launch with no purchase at all.
6. **Stockfish is GPL-3.0.** Do not link it into a closed-source app binary (§6.9). (critic) Settled: the apps ship a fork of the MIT engine Chal (`ARCHITECTURE.md` R6, `04` option E); reviews are still analysed on the server.
7. **The game sounds and piece images have no recorded licence.** Replace or document them before any store build (§6.10; critic: decided, sounds replaced, pieces kept and to be documented).
8. A new **personal** Google Play account needs 12 testers opted in for 14 days in a row before production. Start this early.

## 1. Apple toolchain

| Item | Value | Source |
|---|---|---|
| Xcode | **27.3** (27C47), 14 Dec 2026. Needs macOS 26.6 or later (this Mac runs 27.2.1) | developer.apple.com/support/xcode/ |
| SDK / compiler | iOS 27.3 SDK; Swift 6.4 compiler; language modes 6, 5, 4.2, 4 | same |
| Deployment targets the SDK allows | iOS 15 to 27 | same |
| Current iOS | 27.3.1 (21 Dec 2026); 27.4 is in beta | developer.apple.com/news/releases/ |
| Upload rule | since 28 Apr 2026: built with Xcode 26 or later and the iOS 26 SDK or later | developer.apple.com/news/upcoming-requirements/ |
| Minimum target rule | since 9 Sep 2026: must target iOS 13 or later | same |

**Project settings (recommended)**

| Setting | Value | Why |
|---|---|---|
| `IPHONEOS_DEPLOYMENT_TARGET` | `17.0` | Clerk's floor. Gives `@Observable` and modern SwiftUI. Put Liquid Glass behind `if #available(iOS 26, *)` |
| `SWIFT_VERSION` | `6.0` | strict concurrency from the first line |
| `TARGETED_DEVICE_FAMILY` | `1,2` or `1` | architect's choice. Including iPad adds a layout and 13" screenshots (§7) |
| Project file | XcodeGen 2.49.1 (`project.yml`), `.xcodeproj` not committed | several builders can work without merge conflicts |
| Icon | one `AppIcon.icon` from Icon Composer | §7 |

**Swift packages**

| Need | Package | Version | Note |
|---|---|---|---|
| Auth | `https://github.com/clerk/clerk-ios` (`ClerkKit`, `ClerkKitUI`) | 1.8.2 | pulls Nuke, PhoneNumberKit 5 |
| Images | Nuke | 14.0.2 | already a Clerk dependency (`13.0.6 ..< 15.0.0`); do not add Kingfisher as well |
| Crashes | sentry-cocoa | 9.38.0 | |
| Analytics | posthog-ios | 4.8.0 | only after consent, as on web |
| Animation, if needed | lottie-ios | 4.6.1 | on Apple's privacy manifest list |
| Local database, if needed | GRDB | 7.12.1 | |
| Snapshot tests | swift-snapshot-testing | 1.19.7 | test target only |

Use the system for the rest: `URLSession`, `URLSessionWebSocketTask`, StoreKit 2, UserNotifications, Keychain.

**Foldable iPhone:** iPhone Duo went on sale on 23 Oct 2026. Lay screens out from the size they are given, never from a device name. Screenshots for it become mandatory in April 2027 (§7).

## 2. Android toolchain

### 2.1 Which versions work together

| Fact | Source |
|---|---|
| Kotlin 2.5.0 is fully supported with Gradle 8.14 to **9.8.1** and AGP 8.8.2 to **9.4.1** | kotlinlang.org/docs/gradle-configure-project.html |
| AGP 9.4 and 9.5 need Gradle 9.6.0 or later, JDK 17 or later, build-tools 36.0.0; default NDK 28.2.13676358 | developer.android.com/build/releases/about-agp |
| compileSdk 37.0 needs AGP 9.1.1; 37.1 needs 9.3.1; 37.2 needs 9.4.0 | same |
| Compose UI 1.13.1, Material3 1.5.0, core 1.20.0, Navigation 2.10.2, Lifecycle 2.11.1, Coil 3.7.0 and OkHttp 5.5.1 all need **compileSdk 37 and AGP 9.1.0 or later** | AAR metadata of each artifact on Google Maven / Maven Central |
| AGP 9 has Kotlin built in. **Do not apply `org.jetbrains.kotlin.android`; the build fails.** AGP 9.0 to 9.5 bring Kotlin 2.2.10 unless you name a newer plugin | developer.android.com/build/migrate-to-built-in-kotlin |
| Android Studio Rabbit 3 (2026.2.3 Patch 1) is the stable IDE; Rabbit 2 and 3 open AGP 7.1 to 9.5 | developer.android.com/studio/releases |

**Choice:** AGP 9.4.1 + Gradle 9.8.1 + Kotlin 2.5.0. It is the newest set inside every tested range. clerk-android itself builds with AGP 9.5.3, Gradle 9.9.4 and Kotlin 2.5.0, so moving up later is low risk.

### 2.2 SDK levels

| Setting | Value | Why |
|---|---|---|
| `compileSdk` | 37 | required by the libraries above |
| `targetSdk` | 36 | Google Play's minimum since 31 Aug 2026. 37 adds runtime changes (local network permission, background audio, certificate transparency by default). Move to 37 after launch; expect Play to require it in 2027 |
| `minSdk` | 26 | the libraries allow 24. 26 gives notification channels and adaptive icons with no fallback |
| Build JDK | 21 (`/opt/homebrew/opt/openjdk@21`) | JDK 27 is also installed on this Mac: set `org.gradle.java.home` or a toolchain, do not use the default |
| Bytecode | Java 17 | Clerk needs 17 |

Source for the Play rule: developer.android.com/google/play/requirements/target-sdk.

### 2.3 `gradle/libs.versions.toml`

```toml
[versions]
agp = "9.4.1"
kotlin = "2.5.0"
ksp = "2.3.16"
composeBom = "2026.12.00"          # ui, foundation, animation, runtime 1.13.1; material3 1.5.0; adaptive 1.3.0
activityCompose = "1.13.1"
coreKtx = "1.20.0"
splashscreen = "1.2.0"
lifecycle = "2.11.1"
navigation3 = "1.2.2"              # or navigationCompose = "2.10.2"
datastore = "1.3.0"
room = "2.8.5"
work = "2.12.0"
credentials = "1.6.0"
googleid = "1.2.1"
browser = "1.10.0"
clerk = "1.5.3"
hilt = "2.61"
hiltNavigationCompose = "1.4.0"
coroutines = "1.11.0"
serializationJson = "1.13.0"
datetime = "0.9.1"
collectionsImmutable = "0.5.2"
okhttp = "5.5.1"
retrofit = "3.0.0"
coil = "3.7.0"
billing = "9.2.1"
playReview = "2.0.2"
playAppUpdate = "2.1.0"
playIntegrity = "1.7.0"
firebaseBom = "35.3.0"             # messaging 26.0.3
googleServices = "4.6.0"
sentry = "8.69.1"
posthog = "4.7.0"
profileinstaller = "1.4.1"
baselineprofile = "1.5.0"
# tests
junit = "4.13.2"
androidxJunit = "1.3.0"
espresso = "3.7.0"
testRunner = "1.7.0"
turbine = "1.2.1"
mockk = "1.14.13"
robolectric = "4.18.1"             # knows Android 16 and 17; needs JDK 21
roborazzi = "1.83.0"

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
kotlin-serialization = { id = "org.jetbrains.kotlin.plugin.serialization", version.ref = "kotlin" }
ksp = { id = "com.google.devtools.ksp", version.ref = "ksp" }
hilt = { id = "com.google.dagger.hilt.android", version.ref = "hilt" }
google-services = { id = "com.google.gms.google-services", version.ref = "googleServices" }
baselineprofile = { id = "androidx.baselineprofile", version.ref = "baselineprofile" }
```

Root `build.gradle.kts` must raise the built-in Kotlin to the version of the Compose plugin:

```kotlin
buildscript {
    dependencies { classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0") }
}
```

`gradle-wrapper.properties`: `gradle-9.8.1-bin.zip`, `distributionSha256Sum=dce76f55f8e251a3a1f130eb120f30b3d271de2b76c9b0729d316b5a1b6dc01f` (services.gradle.org/versions/all).

### 2.4 Library choices

| Need | Use | Why |
|---|---|---|
| HTTP | OkHttp + Retrofit 3 with `converter-kotlinx-serialization` 3.0.0 | Clerk already ships both, and OkHttp also carries the socket. Ktor 3.6.3 would add a second stack |
| JSON | kotlinx.serialization, `ignoreUnknownKeys = true` | |
| Navigation | Navigation 3 (stable 1.2.2) | Clerk UI already depends on it. Navigation Compose 2.10.2 is the safe older choice |
| Settings | DataStore 1.3.0 | Clerk owns session storage; do not store tokens yourself |
| Database | Room 2.8.5 only if a screen needs offline data | Room 3 (3.0.3) is a new package aimed at multiplatform |
| Icons | own vector drawables | `material-icons-extended` is frozen at 1.7.8 |

Clerk UI 1.5.3 was built against Material3 1.4.0, Lifecycle 2.10.0 and Coil 3.5.0. Gradle will raise them to our versions, so open every Clerk screen once in the first build.

### 2.5 Store-quality build rules

- **R8 full mode and resource shrinking on in release.** Play's product requirements, in force from 15 Feb 2027, ask apps with more than 10 MB of DEX code for at least 25% R8 coverage. They also set memory limits (90th percentile, foreground / background): 4 GB phone 2 / 1 GB, 6 GB 2.25 / 1.25, 8 GB 2.25 / 1.5, 12 GB 3.25 / 1.75, 16 GB 4.25 / 2. Penalties go from warnings to removal. Source: support.google.com/googleplay/android-developer/answer/18852573 and /18948494.
- **16 KB memory pages.** From 1 Feb 2027 updates without support cannot be released. AGP 8.5.1+ and NDK r28+ do it by default. `.so` files come from DataStore, `graphics-path`, bundled SQLite, Sentry and any engine we add. Check:
  - `zipalign -v -c -P 16 4 app-release.apk`
  - `bundletool dump config --bundle=app.aab | grep alignment` must say `PAGE_ALIGNMENT_16K`
  - run once on a 16 KB emulator image: `adb shell getconf PAGE_SIZE` must say `16384`

  Source: developer.android.com/guide/practices/page-sizes.
- Ship an `.aab`, a baseline profile, and upload the R8 mapping file.

### 2.6 State of this Mac (2026-12-24, 23:23)

Blender and `openjdk@21` are installed. Xcode is still downloading (`/Applications/Xcode.appdownload`). Android command-line tools are at `/opt/homebrew/share/android-commandlinetools`; `~/Library/Android/sdk` has just been created. Android Studio is not installed. Packages needed: `platform-tools`, `emulator`, `platforms;android-37.0`, `build-tools;36.0.0`, one phone image and one 16 KB image (take exact names from `sdkmanager --list`).

## 3. Clerk native SDKs

The settings of each Clerk instance and the sign-in screens are in `02` §3. This is what the SDKs offer.

| | iOS | Android |
|---|---|---|
| Version | clerk-ios **1.8.2** (18 Dec 2026) | `com.clerk:clerk-android-api` and `clerk-android-ui` **1.5.3** (18 Dec 2026). The old `clerk-android` 0.1.x is dead |
| Minimum | iOS 17, Xcode 26, Swift 6.2 tools | API 24, Java 17 |
| Start | `Clerk.configure(publishableKey:)` in the `App`, then `.environment(Clerk.shared)` | `Clerk.initialize(this, publishableKey = …)` in `Application` |
| State | `@Environment(Clerk.self)`, `clerk.user` | `Clerk.isInitialized`, `Clerk.userFlow` |
| Ready UI | `AuthView`, `UserButton`, `UserProfileView`, `ClerkTheme` | `AuthView()`, `UserButton()` |
| Own screens | `clerk.auth.signInWithPassword`, `signInWithEmailCode`, `signInWithOAuth(provider: .google)`, `signInWithApple()`, `signInWithPasskey`, `signUp(…)` | `SignIn` / `SignUp` create, prepare, attempt; Google through Credential Manager |
| Token for our API | `try await clerk.auth.getToken()` | `Clerk.auth.getToken()` |
| Step-up | `try await clerk.reverify(.strict)` shows the sheet | `Clerk.reverify { … }`, or `session.startVerification` with own UI |

Rules for the builders:

1. **Step-up for account deletion.** `DELETE /api/me` answers 403 `reverification_required` with `details.reverification = "strict"` (`web/lib/services/account-deletion.ts:552-573`). That is our own error envelope, not Clerk's. So on Android make the network layer throw `ReverificationRequiredException` for that code, or `Clerk.reverify` will not react. On iOS call `clerk.reverify(.strict)` first. After it, fetch a **new** token (skip the cache) before the retry.
2. **Do not use Clerk's profile screens for deletion.** They call `user.delete()`, which skips our billing and data steps (`02` §10.3).
3. **Pro or Business Clerk plan needed in production** for two optional features: "Minimum app version" and "Native to Web SSO" (opens a web page already signed in). Both are free in development. Do not depend on them until the owner confirms the plan.
4. **Google on Android** needs a Google Cloud *Web* client (its id and secret go into Clerk) and an *Android* client for each signing certificate: debug, upload and Play App Signing. A missing Play certificate is the usual reason sign-in works in debug and fails from the store.
5. **Sign in with Apple** does not work with a free Apple personal team. It needs the paid programme.

Sources: clerk.com/docs/ios/getting-started/quickstart, /docs/android/getting-started/quickstart, /docs/ios/guides/development/native-to-web, /docs/ios/guides/development/minimum-app-version, and the two GitHub repositories.

## 4. Socket.IO clients

The server is socket.io **4.8.1** (`apps/web-socket/package.json`), protocol v5 over Engine.IO v4.

| Client | State | Problem with our server |
|---|---|---|
| `socket.io-client-swift` 16.1.1 | last release and commit 1 Oct 2024; about 260 open issues; not Swift 6 clean; depends on Starscream 4.0.8 | Starscream adds an `Origin` header when none is set, and the server refuses origins outside its list (`apps/web-socket/src/config/env.ts:220-224`) |
| `io.socket:socket.io-client` 2.1.2 (Java) | released 18 Feb 2025; last commit Aug 2025; built on OkHttp 3.12 | `IO.Options.auth` is `Map<String, String>`, so `proto` goes out as `"2"`. The server needs the number 2 (`apps/web-socket/src/server/handshake.ts:82`) and answers `upgrade_required` |

Unofficial 17.x forks of the Swift client exist; the upstream pull request (#1527) is still open. Do not depend on them.

**Decision to follow: a small own client**, WebSocket only, on `URLSessionWebSocketTask` (iOS) and OkHttp `WebSocket` (Android). Frames, limits and reconnect rules are in `03` §3. It needs no server change.

## 5. HTTP from a native app

- Send `Authorization: Bearer <Clerk token>`. No middleware change is needed (`02` §1).
- Send **no cookies and no `Origin`**. The cross-site block acts on requests that carry a `__session` cookie (`web/lib/auth/route-classes/rules.ts:44-88`). iOS: a session with `httpShouldSetCookies = false` and `httpCookieStorage = nil`. Android: OkHttp has no cookie jar by default; leave it so.

## 6. Store rules

Apple quotes are from the App Review Guidelines, "Last Updated: October 16, 2026" (developer.apple.com/app-store/review/guidelines/). Play quotes are from support.google.com/googleplay/android-developer/answer/{id}.

### 6.1 Selling the membership: Apple

| Rule | Text | What it means for us |
|---|---|---|
| 3.1.1 | "If you want to unlock features or functionality within your app" … "you must use in-app purchase" | coaching inside the app is sold through StoreKit, with Restore Purchases |
| 3.1.3(b) | web subscriptions may be used in the app "provided those items are also available as in-app purchases within the app" | an iOS app that only lets web members sign in does **not** comply |
| 3.1.3(a), (f) | reader apps are "magazines, newspapers, books, audio, music, and video"; free companions are "VoIP, Cloud Storage, Email Services, or Web Hosting" | chess coaching fits neither |
| 3.1.3 | "Apps in this section cannot, within the app, encourage users to use a purchasing method other than in-app purchase, except for apps on the United States storefront" | no "cheaper on our website" text or link outside the US |
| 3.1.1(a) | link entitlements "are not required for developers to include buttons, external links, or other calls to action in their United States storefront apps" | a US-only link to the Polar checkout is allowed |
| 3.1.2(a), (c) | subscriptions last at least seven days; say what the user gets before asking | plan card shows price, period, trial end, renewal, links to Terms and Privacy |
| 2.1(b) | purchases must be "complete, up-to-date, visible to the reviewer and functional" | submit the products with the first build |

**US link, status:** Apple may charge no commission on US web links today, but this is in court. The Supreme Court took the case on 30 Jun 2026 and a ruling is expected by June 2027; Apple has asked for 5 to 15%. This comes from press reports, not from Apple. If it is built later, show it only when StoreKit's `Storefront` country is `USA`, never by locale or IP address.

**EU:** other payment methods are possible under separate terms, in force since 1 Oct 2026. In-app purchase costs 26% (15% on the small business rate); a payment in the app by another provider 20% (10%); a link out 15% (10%). The choice is locked for 12 months and needs monthly reports. Not worth it for version 1. Source: developer.apple.com/support/communication-and-promotion-of-offers-on-the-app-store-in-the-eu/.

**Commission:** the App Store Small Business Program is 15% for developers with proceeds up to 1 million USD a year. The Account Holder must enrol.

### 6.2 Selling the membership: Google Play

- Payments policy (9858738): digital features sold in the app must use Play Billing, and "apps may not lead users to a payment method other than Google Play's billing system" outside the listed programmes. This covers web views, buttons, links, messages and sign-up flows.
- **Consumption-only is allowed** (10281818): "Google Play allows any app to be consumption-only, even if it is part of a paid service." The app may state, without a direct link, that the membership is bought on the website.
- Service fee (112622): in the new structure subscriptions pay 10% plus a 5% billing fee; elsewhere 15%.
- Alternative billing and external links have separate programmes: US (15582165, 16470497, 16497028), UK and EEA since 30 Jun 2026, Australia and Japan since 30 Sep 2026, South Africa, South Korea and Turkey from 31 Dec 2026 (17161464). They need enrolment, extra APIs and fee reports. Skip for version 1.
- Subscriptions policy (9900533): show the full terms and when a trial turns into a paid plan. Do not present the yearly price mainly as a monthly price. The dismiss button must be visible.

### 6.3 Recommended launch shape

| | iOS | Android |
|---|---|---|
| Version 1 | StoreKit 2: monthly and yearly in one group, lifetime as a non-consumable | Play Billing 9.2.1 with the same products |
| If the server work is late | cannot ship a member app without it | ship consumption-only |

Web prices today are $5 a month, $50 a year and $200 for lifetime, with a 7-day trial on the subscriptions (`web/lib/billing/plans.ts`). Server design for store purchases: `02` §9.3. In a consumption-only Android build the onboarding plan step (a hard gate on web) must become a plain message with no link.

### 6.4 Sign-in and accounts

| Rule | Text or fact | Action |
|---|---|---|
| Apple 4.8 | an app with Google sign-in must also offer a login that "allows users to keep their email address private" | Sign in with Apple beside Google on iOS |
| Apple 5.1.1(v) | "If your app supports account creation, you must also offer account deletion within the app" | Settings → Delete account, using `DELETE /api/me` |
| Apple 5.1.1(v) | "If your app doesn't include significant account-based features, let people use it without a login" | ours are account-based (games, mistakes, training). Letting visitors browse the public openings and legends signed out lowers the risk |
| Apple deletion help page | apps with Sign in with Apple "should use the Sign in with Apple REST API to revoke user tokens"; say that an Apple subscription keeps billing | `02` §10.3 |
| Play 13327111 | deletion needs a path in the app **and** a public web link that names the app or developer | no public page exists: new page (§8, item 4) |
| Apple 2.1(a) | "include demo account info (and turn on your back-end service!)" | reviewer account, `02` §12.3 |
| Play 9859455 | give sign-in details for restricted parts | same account in App content → Sign-in details |

`account-v3` must be on for everyone, or `DELETE /api/me` answers 404 and both apps fail review.

### 6.5 Content made by users

What other people can see: usernames, names, avatars, bios (160 characters), notes on shared links, tournament names and descriptions. There is no player chat.

Apple 1.2 asks for four things. Play (9876937) asks for the same, plus accepting the terms before posting.

| Asked for | We have | Gap |
|---|---|---|
| Filter | `web/lib/profile/blocked-words.ts`, `reserved.ts` | none known |
| Report, with timely answers | `POST /api/reports` for users and games (`packages/contracts/src/http/reports.ts:44-70`) | put "Report" on every opponent and profile screen; the owner must read reports |
| Block | `/api/me/blocks`, `UserBlock` (`packages/db/prisma/schema.prisma:2471`) | put "Block" on the same screens |
| Contact details | `/contact`, support email | link from Settings |
| Terms accepted | the line "By continuing you agree to the …" with a link to the terms (`web/components/auth/SignUpForm.tsx:257`) | show the same line on native sign-up, including the Google and Apple buttons |

### 6.6 The AI coach

| Rule | Text | Action |
|---|---|---|
| Apple 5.1.2(i) | "You must clearly disclose where personal data will be shared with third parties, including with third-party AI, and obtain explicit permission before doing so." | a one-time sheet before the first question: what is sent, to whom, Allow / Not now. Without Allow, no request leaves for the model |
| Play 13985936 | apps that generate content with AI "must contain in-app user reporting or flagging features that allow users to report or flag offensive content to developers without needing to exit the app" | "Report this answer" on each coach message |

- Today the privacy policy names only "An AI model provider" (`web/content/legal/privacy.ts:30`). It must name the provider before submission.
- `POST /api/coach/messages/{ref}/feedback` rates an answer (`packages/contracts/src/http/registry/coach.ts:148-159`), but there is no report target for one. The database enum already has `COACH_MESSAGE` (`packages/db/prisma/schema.prisma:1590`), so no migration is needed.
- Review text written in the background also uses the model. The same permission must cover it.

### 6.7 Privacy forms

**Apple.** Two separate things: the App Privacy answers in App Store Connect, and `PrivacyInfo.xcprivacy` in the app.
- Our own manifest must list the reason for each covered API we call, at least `UserDefaults` (`CA92.1`), and disk space, file timestamps or boot time if used.
- SDKs on Apple's list need their own manifest: Lottie, Kingfisher, Starscream, SnapKit and all Firebase and Google modules are on it (developer.apple.com/support/third-party-SDK-requirements/). Clerk is not on it but ships one.
- No tracking as Apple defines it, so no tracking prompt, as long as no advertising SDK is added.

**Google.** The Data safety form (10787469) covers our code and every SDK. It is also required for closed tests.

Draft answers for both forms (check again against the final SDK list):

| Data | Collected by | Purpose | Linked to the user | Optional |
|---|---|---|---|---|
| Name, email, user ID | Clerk, our API | account | yes | no |
| Photo (avatar) | our API | profile | yes | yes |
| Games, moves, training, ratings | our API | app function | yes | no |
| Coach questions | our API, then the AI provider | app function | yes | yes |
| Purchase history | store, our API | membership | yes | no |
| Push token | our API, APNs / FCM | notifications | yes | yes |
| Crash data | Sentry | diagnostics | no (sent without name or email) | no |
| Product usage | PostHog | analytics | random id | yes, after consent |

Also: encrypted in transit yes; users can ask for deletion yes, with the public link. Clerk's iOS manifest also declares coarse location (from the IP address) and phone number.

### 6.8 Age

**Ratings.**
- **Apple** asks a questionnaire; ratings are 4+, 9+, 13+, 16+ and 18+. Contests are "Events that allow users to compete with one another for rankings, rewards, or the achievement of personal goals". Ranked play and tournaments match. *Frequent* contests give **13+**, infrequent ones 4+. Expect 13+. User-generated content: yes. Messaging and chat: no. Unrestricted web access: **no**, so keep web views on our own domain (a yes means 16+). The new Shared Location and Dating questions (both "no") must be answered by **12 January 2027**.
- **Google** uses the IARC questionnaire in Play Console (9859655). Answer yes to users interacting and to digital purchases; no to violence, gambling and location sharing.
- **Our terms say 16** or a guardian's consent (`web/content/legal/terms.ts:41`). In Play's target audience pick 16-17 and 18+. Do not pick any group under 13, or the Families policy applies.

**Age laws in the US and Brazil.** Apple shares an age category through the Declared Age Range API; Google through Play Age Signals (`com.google.android.play:age-signals` 0.0.6, beta). Texas applies to Apple Accounts created since 4 June 2026 (iOS 27.4 or later), and California to those created from 1 January 2027. Apple says developers in those regions "must check the age of the people using your app". Secondary sources put Utah at 6 May 2027 and Louisiana at 1 July 2027. Plan one small check at first launch on both platforms; what to do with a minor is a legal question for the owner. Source: developer.apple.com/support/age-assurance/.

### 6.9 Stockfish and the GPL

The web runs Stockfish 18 (GPL-3.0) as a separate program in a Web Worker (`web/content/legal/licenses.ts:84-90`). Linking it into a native app is different: the combined app would have to be offered under the GPL, and the App Store's terms are widely seen as incompatible with it. **This is a legal reading, not something I could verify; the owner needs advice before it ships.**

| Option | Note |
|---|---|
| A. Analyse on the server (the analysis worker already runs there) | no licence problem in the app; needs a connection; adds load |
| B. Run the existing Stockfish.js in a hidden web view, bundled with the app | closest to the web; still distributes a GPL program, so ship the notice and source link |
| C. Link native Stockfish and publish the app source under the GPL | cleanest under the GPL, still an App Store question |

(critic) **None of the three:** the apps link a fork of Chal (MIT) for bots, hints and practice (`ARCHITECTURE.md` R6, `packages/native-engine`), and ship its licence text. Stockfish stays on the server and the web.

Never download engine code at run time: 2.5.2 forbids code "which introduces or changes features or functionality of the app". A neural network data file is a grey area, so bundle it.

### 6.10 Rights to sounds and pieces

`web/content/legal/licenses.ts:67-70` lists all game sounds and `public/chess-icons/*.png` as "Unknown". Apple 5.2.1: "Don't use protected third-party material such as trademarks, copyrighted works, or patented ideas in your app without permission". Use new or clearly licensed files in the native apps. (critic) Decided on 2026-12-25: a new sound set (R13); the repo's piece images stay (R17), so their origin must be recorded in this file before submission. The move-quality icons in `public/board_icons` are the owner's own work. The sounds are `.webm`; ship `.caf` or `.m4a` on iOS and `.ogg` on Android rather than relying on WebM support.

### 6.11 Other review points

- 2.5.19: no hidden features. Do not ship screens that are switched off by a flag without saying so in the review notes.
- 4.2: more than a repackaged website. Native board, haptics, push and offline screens answer this.
- 4.5.4: push must not be needed to use the app. Promotional push needs opt-in and an opt-out.
- 2.3.9 and 2.3.3: screenshots use invented account data and show the app in use.
- 5.1.1(i): privacy policy link in the store listing and inside the app. Play wants the same, as a normal page that needs no login.
- Real people: legends' names and photos need the right to use them. Do not use a living player's name in the title, keywords or screenshots.

## 7. Store listing assets

| Asset | Apple | Google |
|---|---|---|
| Icon | Icon Composer `.icon` file in the Xcode project. Square layers, no rounded corners; the system masks them. Background solid or gradient; foreground as SVG or PDF with text turned into outlines; check Default, Dark and Mono. The mono version is tinted by the system | listing: 512×512 32-bit PNG, up to 1024 KB, full square, no shadow or rounding. App: adaptive icon, three layers of 108×108 dp (foreground, background, **monochrome**), logo inside the central 66×66 dp, `res/mipmap-anydpi-v26/ic_launcher.xml` |
| Phone screenshots | 1 to 10, JPEG or PNG, no alpha. Large iPhone 1260×2736, 1290×2796 or **1320×2868** (use this) and the medium Dynamic Island size 1179×2556 or 1206×2622 | 2 to 8, up to 8 MB, sides 320 to 3840 px, 9:16 or 16:9. Supply at least 4 of 1080×1920 or larger to qualify for promotion |
| Tablet | 13" iPad 2064×2752 or 2048×2732, required if the app runs on iPad | at least 4 to be shown well on tablets, sides 1080 to 7680 px |
| Foldable | iPhone Duo: outer 1398×2034, inner 2007×2853. Required from **April 2027** for apps built with the iOS 27.1 SDK or later | 3 to 8, optional |
| Banner | none | feature graphic 1024×500, JPEG or 24-bit PNG, no alpha: required |
| Text | name 30, subtitle 30, keywords 100 characters | title 30, short description 80, full description 4000 characters |

The Apple and Google text limits other than Google's 80 are from general knowledge; the consoles enforce them. Sources: App Store Connect Help "Screenshot specifications"; HIG "App icons"; support.google.com/googleplay/android-developer/answer/9866151; developer.android.com/develop/ui/views/launch/icon_design_adaptive.

There is no layered source for the app icon in the repository, only flat PNGs (`web/public/icons/`, largest 512 px). A vector version has to be made.

**Testing tracks**

| | Rule |
|---|---|
| TestFlight | 100 internal testers; 10,000 external; 30 devices each. The first external build goes through review |
| Play internal test | can start at once; does not count towards the 14 days |
| Play closed test | personal accounts made after 13 Nov 2023: "a minimum of 12 testers who have been opted in continuously for at least 14 days", then apply for production access (14151465) |

## 8. Backend changes this file needs

Items marked `02` are specified there; here only the reason from the store side.

| # | Change | Files |
|---|---|---|
| 1 | Report a coach answer: add a `coach_answer` branch with reasons such as `offensive`, `wrong`, `other`, stored as `COACH_MESSAGE`. No migration | `packages/contracts/src/http/reports.ts:44-75`, `web/lib/reports/reports.server.ts`, `web/app/api/reports/route.ts` |
| 2 | AI permission: keep the date and version of the answer in the member's preferences (`UserSettings.prefs` is JSON, `packages/db/prisma/schema.prisma:2300`, so no migration). The coach message route and the review-text job refuse to call the model without it. Decide whether web members are asked too; one rule for all is simpler, because reviews of the same account are shared by web and app | `packages/contracts/src/http/preferences.ts` and `preferences.plain.ts`, `web/lib/prefs/`, `web/app/api/me/preferences/route.ts`, `web/app/api/coach/messages/`, `apps/analysis-worker/src/jobs/review-text.ts` |
| 3 | Name the AI provider; add Apple and Google as processors (push, purchases); describe data the apps collect | `web/content/legal/privacy.ts:20-33` |
| 4 | Public account-deletion page: names the app, gives the steps, what is deleted and kept, and an email route. Must open signed out | new `web/app/(marketing)/delete-account/page.tsx`; add the path to the public list in `web/lib/auth/route-classes/` |
| 5 | Terms: Sign in with Apple, store purchases, store refunds, cancelling in the store | `web/content/legal/terms.ts:38`, `:53-59` |
| 6 | Native push. (critic) No new table: new columns on `push_subscriptions` and the route `/api/me/push-devices` (R9, `10` §9.5). Originally: new table for tokens (token, platform `ios_app` / `android_app`, environment, user, failures, disabled date) by migration file; register and remove endpoints; a second sender beside Web Push. Send to APNs directly for iOS and FCM HTTP v1 for Android, so the iOS app needs no Firebase | `packages/db/prisma/schema.prisma:2484-2503` (Web Push only today), `packages/contracts/src/http/notifications.plain.ts:70`, `notifications.ts:22-29`, `web/lib/notify/subscriptions.server.ts`, `web/app/api/me/push-subscriptions/`, `apps/analysis-worker/src/notify/dispatcher.ts:160-166`, new sender next to `src/notify/webpush.ts` using its `PushSender` interface, `src/jobs/notify/dispatch.ts:9`, new key names in `src/config/env.ts:353-361` |
| 7 | `02`: Apple and Android association files (`/.well-known/`). `assetlinks.json` is blocked today by `web/lib/auth/route-classes/index.ts:41` | `02` §13 items 1, 2 |
| 8 | `02`: store purchases, `managedBy`, deletion with a live store subscription, Apple token revocation | `02` §13 items 6, 7, 8 |
| 9 | Oldest supported build per platform, so a broken version can be stopped without Clerk's paid feature (critic: 426 `client_upgrade_required`, R10) | `01` §11.1 A1 |

**No change needed** for auth headers, CORS, cookies or the socket handshake.

**CI.** Android can run on the existing Blacksmith Linux runners. iOS needs a macOS runner or Xcode Cloud; I did not check price or availability, and it is an owner cost. Until then, archive on this Mac.

## 9. What only the owner can do

**Apple**
1. Join the Apple Developer Program: 99 USD a year, Apple Account with two-factor sign-in, legal name. An individual account shows the person's name as the seller. A company needs a legal entity, a D-U-N-S number and a website.
2. Accept the current licence agreement and the **Paid Apps** agreement; enter bank and tax details. Do this early: store products cannot be tested properly without it.
3. Enrol in the Small Business Program (15%).
4. Declare trader status for the EU. Without it the app is not sold there. A trader's address, phone and email are public.
5. Choose the **bundle ID** (permanent) and reserve the app name.
6. Create the Sign in with Apple capability, an APNs key, an App Store Connect API key and an in-app purchase key. Each `.p8` file downloads once: store it safely.
7. Answer the age, privacy and export-compliance questions.

**Google**
1. Open a Play Console account: 25 USD once, with an identity check. Personal: legal name and country are shown, and the full address if the app earns money; the 12-tester test applies. Organization: D-U-N-S number (free, up to 30 days), website, public address and phone.
2. Set up the payments profile. Complete Android developer verification.
3. Choose the **package name** (permanent). Use Play App Signing and keep the upload key and its password in a safe place.
4. If the account is personal: find at least 12 people for a 14-day closed test. Invite more: the rule counts people who stay opted in for all 14 days.
5. Create the Firebase project (push) and the Google Cloud OAuth clients.
6. Fill in App content: privacy policy, ads (no), sign-in details, target audience, content rating, data safety, account deletion link.

**Decisions**
1. Personal or company account at each store. This decides the public seller name, and whether the 12-tester rule applies.
2. Sell in both apps at launch, or Android without purchases first. Store prices, and whether lifetime is sold there.
3. ~~Stockfish: which option in §6.9.~~ (critic) Closed: Chal fork, MIT (R6).
4. iPad and Android tablets in version 1 or later.
5. Replacement sounds and pieces.
6. What the app does when a store says the user is a minor.
7. Clerk plan in production, if "Minimum app version" or "Native to Web SSO" is wanted.

## 10. Checklist and dates

**First scaffold**
- [ ] Android release build with R8 on: launch, sign in with Clerk UI, load one image, open the socket.
- [ ] `zipalign` and `bundletool` 16 KB checks pass.
- [ ] iOS builds with Swift 6 mode and no warnings; Clerk sign-in works on a simulator.
- [ ] A socket connects from both platforms with `proto: 2` as a number and no `Origin`.

**Before submission**
- [ ] Buy, restore, renew, cancel and refund tested in both store sandboxes.
- [ ] Google and Apple sign-in tested on a build **downloaded from TestFlight and Play**, not from the IDE.
- [ ] Delete account works with the reviewer login, step-up included.
- [ ] AI permission sheet, report on coach answers, report and block on players.
- [ ] Privacy policy, terms and the deletion page open without login.
- [ ] Production flags `account-v3` and `import-v3` on; Clerk production has the Native API on.
- [ ] No text or link to the web checkout in the iOS build outside the US storefront.

| Date | What |
|---|---|
| 12 Jan 2027 | Apple: new age questions answered |
| 27 Jan 2027 | Play: updated contacts, location and subscription-discount rules |
| 1 Feb 2027 | Play: no updates without 16 KB page support |
| 15 Feb 2027 | Play: memory and R8 requirements in force |
| April 2027 | Apple: iPhone Duo screenshots required |
| by June 2027 | expected US ruling on fees for web links |
| Aug 2027 | Play normally raises the target level then; expect API 37 |

## 11. Weak points in this research

- US web-link fees and the Utah and Louisiana dates come from press and blogs. Check them before relying on them.
- Runners and prices for iOS CI were not researched.
- Apple's Developer Program License Agreement was not read in full; 3.1.2(c) points to its Schedule 2 for subscription wording.
- Versions move weekly. Check patch releases again at scaffold time, but keep to the ranges in §2.1.
