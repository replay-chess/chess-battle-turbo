# 02 · Auth, session, entitlement, membership and account lifecycle (native clients)

Read from commit `d1837f2e` (2026-12-24). Paths are relative to the repo root; `web/` means `apps/web/`. "Live" means a read-only request made while this file was written. "Proposal" means not in the code today.

Related specs: onboarding screens, settings screens and the profile editor are in `11-profile-settings-onboarding.md`; colours, type and components are in `05-design-system.md`. This file owns the rules, contracts and copy for auth, billing and deletion.

## 0. The short version

1. **Bearer auth already works on every session route.** Send `Authorization: Bearer <Clerk session token>`. No CORS, CSRF, `azp` or cookie change is needed (§1).
2. **Production cannot serve native sign-in yet.** The Clerk production instance answers `400 native_api_disabled` to native requests (live). The development instance is ready for email+password, email code and Google (§3).
3. **Apple sign-in is off on both Clerk instances.** iOS needs it, because the app offers Google (App Store 4.8, §3.5).
4. **Gate the app on `GET /api/me`, never on token claims** (§4, §5).
5. **There is no in-app purchase support in the backend.** Billing is Polar web checkout with one provider per install. Selling in the apps needs new server work (§9).
6. **Delete accounts with `DELETE /api/me`, never the Clerk SDK's `user.delete()`** (§10).
7. Account features answer 404 while the `account-v3` flag is off for the viewer (§2.5).

## 1. How the server authenticates a request

### 1.1 The path of an API call

`web/middleware.ts` classifies the path first:

| Step | Rule | Native effect |
|---|---|---|
| Scanner | Matching paths answer 404 before Clerk (`middleware.ts:230-235`, regex `web/lib/auth/route-classes/index.ts:40-41`) | `/.well-known/assetlinks.json` is blocked today (§3.6) |
| Launch edge | Only when `NEXT_PUBLIC_LAUNCH_EDGE=on`: removed old endpoints answer 410 `gone`; a pre-launch host is gated (`middleware.ts:242-249`) | Treat 410 as "update the app" |
| No-Clerk class | Session-free APIs skip Clerk (`middleware.ts:273`), list below | Send no token; it is ignored |
| Cross-site check | 403 for some cookie mutations (`middleware.ts:276`, §1.3) | Never applies to a clean Bearer call |
| Clerk | `clerkMiddleware(async (auth, req) => …)` with **no options** (`middleware.ts:88`) | Reads the Bearer header |
| API class | "middleware never redirects; handlers answer 401/402/403" (`middleware.ts:151-152`) | You get JSON, never a sign-in redirect |

Then `route()` (`web/lib/api/route.ts:394-446`) reads the session, loads the viewer from the database, applies the rate limit, and checks membership or role.

### 1.2 Does `Authorization: Bearer` work on every API route? Yes

- Clerk's request parser accepts the header, and the header wins over cookies. A header-carried token never causes a handshake redirect or a `Set-Cookie` (`@clerk/backend` 2.18.3, `authenticateRequestWithTokenInHeader`).
- `authorizedParties` and `jwtKey` are not configured anywhere in the repo, so a native token without a web `azp` passes. If someone adds `authorizedParties` later, check native tokens first.
- `auth()`, `sessionClaims.md` and `has({ reverification })` behave the same for header tokens. Clock skew allowance is 5 s.
- Live, against dev with a deliberately invalid Bearer: `/api/me` and `/api/billing/membership` answered 401 JSON with `x-clerk-auth-reason: token-invalid` and `token-carrier=header`.
- The k6 suite calls the dev API with real Bearer session tokens for GET, POST, PATCH, DELETE and the coach stream (`perf/k6/src/lib/clerk-sessions.ts:1-80`).
- Not tested here: a signed-in call from a token minted by the iOS or Android SDK. The first native build should confirm it with one `GET /api/me`.

Two flows cannot use Bearer because a browser makes the request: Lichess linking (§11.1) and the export file download (§10.4, which has a simple workaround).

**APIs that skip Clerk** (never need a token): `/api/health`, `/api/healthcheck`, `/api/openings*`, `/api/legends`, `/api/positions*`, `/api/legacy/pickers`, `/api/players/search`, `/api/players/{username}` and its `/rating-history`, `/games`, `/stats`, `/milestones`, `/api/email/unsubscribe`, `/api/push/clicked`, `/api/search`, `/api/return-target`, `/api/system/notice`, `/api/tournaments`, `/api/tournaments/{slug}` with `/standings` and `/results`, `/api/tournament-invites/{code}`, `/api/webhook*`, `/api/cron*`. `/api/players/{username}/me` does need a session.

### 1.3 Request rules for native

| Do | Why |
|---|---|
| Send `Authorization: Bearer <token>` on every non-public call | §1.2 |
| Never send `Origin`, `Sec-Fetch-Site`, or a `__session` cookie | A non-GET with a `__session` cookie, or to `/api/contact`, `/api/consent` or `/api/feedback`, is refused with 403 `forbidden` "Cross-site request blocked" when those headers name another site (`web/lib/auth/route-classes/rules.ts:58-88`). "Bearer and cookieless calls are never blocked." |
| Disable the HTTP cookie store on the API client | Keeps web cookies out |
| Send `Idempotency-Key: <uuid>` on checkout, pause, payment-method and change-plan | Required there. A replay answers the first result with header `idempotency-replayed` |
| Send `If-None-Match` on `private-etag` GETs | Answers 304. The response is `Cache-Control: private, no-cache` |
| Keep JSON bodies at or under 16 KiB (512 bytes for `DELETE /api/me`) | Else 413 `payload_too_large` |
| Strip `Authorization` when following a redirect to another host | Presigned R2 URLs fail or leak the token otherwise |

Base URLs: dev `https://replay-chess-dev-replaychess007-1069.vercel.app` (not behind Vercel protection, live), production `https://www.playchess.tech` (critic: the apex answers 307 to `www`, and an HTTP client drops `Authorization` on the host change, so every call would be 401; `01` §1, `ARCHITECTURE.md` R15). An unknown `/api/…` path returns a 404 **HTML** page, so check `Content-Type` before decoding.

### 1.4 Response envelope and errors

Success: `{ "data": …, "meta"?: … }`. Failure (`packages/contracts/src/http/envelope.ts`):

```json
{ "error": { "code": "unauthorized", "message": "Sign in to continue.",
  "fields": {"path": "msg"}, "details": {}, "retryAfterSec": 12, "requestId": "…" } }
```

`fields`, `details` and `retryAfterSec` are optional. Codes and statuses (`packages/contracts/src/http/codes.ts`):

| Status | Codes |
|---|---|
| 400 | `invalid_json`, `validation_failed` |
| 401 | `unauthorized` |
| 402 | `subscription_required`, `payment_update_required` |
| 403 | `forbidden`, `reverification_required` |
| 404 / 410 | `not_found` / `gone` |
| 409 | `conflict`, `already_subscribed`, `in_flight` |
| 412 / 413 | `precondition_failed` / `payload_too_large` |
| 422 | `idempotency_key_reused`, `illegal_position`, `illegal_moves` |
| 429 | `rate_limited` (`details.bucket`), `fair_use_limit` |
| 500 / 502 | `internal` / `upstream_unavailable` |
| 503 | `maintenance` (`details.retryAt`, `details.notice`), `not_configured`, `unavailable` |

Decode an unknown code by its HTTP status.

**Legacy routes** answer a plain string, `{"error":"Unauthorized"}`: `matchmaking/*`, old `tournament/*`, `chess/create-game`, `chess/join`, `chess/cancel-game`, `analysis/[gameId]`, `user/sync`, `user/chess-com-profile`, `user/onboarding-skip`, `chess/game-by-ref`. They use `resolveUser` (`web/lib/auth/resolve-user.ts:107-131`), which does **not** create the user row. The error decoder must accept `error` as an object or a string.

### 1.5 What the client does with each error

Web behaviour is in `web/lib/api/errors.ts:468-541`. Native equivalent:

| Error | Native reaction |
|---|---|
| 401 | Force one token refresh and retry once. A second 401 within 10 s, or no session, opens the signed-out sheet (§2.4) |
| 402 `subscription_required` | Refetch `/api/me`, then show the paywall for `details.reason` (§8.1). In the coach, show the inline sheet instead |
| 402 `payment_update_required` | Refetch `/api/me`, open Membership at the payment row |
| 403 `reverification_required` | Step-up (§2.6), then retry once |
| 429 | Inline countdown from `retryAfterSec` on the control that caused it. Never a toast, never an automatic retry of a mutation |
| 503 `maintenance` | Banner from `details.notice`, else toast "Down for maintenance, back soon" |
| 5xx or network, on a mutation | Toast "{action copy} · Event {short request id}" with Retry |
| 5xx or network, on a read | Inline error state with "Try again" |
| 400, 403, 404, 409, 422 | The screen maps `code` and `details.reason` |

Default messages (`web/lib/api/api-error.ts`): "Sign in to continue.", "A ReplayChess membership is needed for this.", "Update your payment method to continue.", "You already have a membership.", "Too many requests. Try again shortly.", "A service we depend on is unavailable. Try again shortly.", "ReplayChess is down for maintenance. Try again shortly.", "This request is already being processed. Try again in a moment.", "Confirm it's you to continue.", "Something went wrong".

## 2. Session tokens

### 2.1 Token contents

The Clerk session token is customised in the dashboard (`docs/runbooks/accounts.md`, section A3):

```json
{ "md": "{{user.public_metadata}}", "ini": "{{user.first_name}}", "usn": "{{user.username}}" }
```

Call the SDK's `getToken()` with **no template**. `md` is `RcPublicMetadata` (`web/lib/auth/claims.ts:15-27`): `{ v: 1, onboarded, entitled, lapsed, trialUsed, role: "ADMIN" | "USER", paused? }`, where `lapsed = !entitled && !paused && (trialUsed || subscriptionId != null)` (`:71-86`).

These claims are hints for the web middleware only. Every API decides from the database. A missing or stale `md` cannot change an API answer, so native code must not read it.

### 2.2 Freshness

- Session tokens live 60 s. Web refreshes when under 10 s remain (`web/lib/auth/fresh-token.ts:23`).
- Ask the SDK for a token **per request**. It caches and refreshes. Do not store the token yourself.
- Force a refresh only after a step-up (the server reads the `fva` claim) and once after a 401. Ending onboarding or activating a membership needs a refetch of `/api/me`, not a new token.
- Long requests (coach stream, uploads) are checked once at the start, so an expiry in the middle is harmless. A reconnect needs a new token.
- The `rc_onb` and `rc_act` cookies (120 s) serve only the web middleware. Ignore them.

### 2.3 SDK calls

Read from the SDK sources, clerk-ios **1.8.2** and clerk-android **1.5.3** (both released 2026-12-18).

| | iOS | Android |
|---|---|---|
| Package | SPM `https://github.com/clerk/clerk-ios`, product `ClerkKit` (skip `ClerkKitUI`) | `com.clerk:clerk-android-api:1.5.3` (skip `clerk-android-ui`) |
| Minimum | iOS 17, Swift tools 6.2 | minSdk 24, Java 17, compileSdk 36 |
| Start | `Clerk.configure(publishableKey:)`, `.environment(Clerk.shared)` | `Clerk.initialize(this, publishableKey = …)` in `Application`, then wait `Clerk.isInitialized.first { it }` |
| Token | `try await Clerk.shared.auth.getToken()` | `Clerk.auth.getToken()` returns `ClerkResult<String, ClerkErrorResponse>` |
| Forced refresh | `getToken(.init(skipCache: true))` | `getToken(GetTokenOptions(skipCache = true))` |
| Current user | `Clerk.shared.user` | `Clerk.userFlow` |
| Sign out | `try await Clerk.shared.auth.signOut()` | `Clerk.auth.signOut()` |
| Token storage | Keychain, after first unlock, this device only | encrypted with an Android Keystore key |

The publishable key is public. Read it at build time from the env key `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (dev value for debug builds, production value for release). Never put `CLERK_SECRET_KEY` in an app.

Set `telemetryEnabled` off in both SDKs unless the store privacy forms declare it.

### 2.4 Signed-out sheet

Web logic: `web/components/system/session-guard.ts:23-33,452`; UI: `SessionExpiredModal.tsx:31-37`. It opens on a second 401 within 10 s of a recovery, or when the SDK reports no session for 1.5 s. It is held back during a live game, where the game shows its own reconnect state.

Bottom sheet with a lock icon. It cannot be dismissed.

- Title "You’ve Been Signed Out"
- Body "Your session expired. Sign in to continue where you left off; you’ll come back to this page."
- Line "Returns to {screen}"
- Primary "Sign In Again" (busy "Opening Sign-In…"); secondary "Use a Different Account" (signs out, then sign-in, then Play)

### 2.5 Feature flags

`GET /api/me` returns `flags: Record<string, boolean>`. For this subject: `account-v3`, `onboarding-v3`, `import-v3`, `coach`, `tournaments-v3`.

With `account-v3` **off**, `GET /api/me/deletion-preview`, `DELETE /api/me`, export, username, pause and payment-method answer 404; cancel, resume and change-plan fall back to legacy handlers with string errors (`web/lib/billing/account-v3-route.ts`). With `import-v3` off, Lichess linking answers 404. Production lists both flags as on only when `NEXT_PUBLIC_LAUNCH_EDGE=on` (`web/lib/flags/registry/p13.ts:63-110`); otherwise PostHog decides.

**A store build must not ship while `account-v3` is off for anyone**, because in-app deletion would 404.

### 2.6 Step-up ("Confirm it's you")

Needed for account deletion, and by Clerk itself for email and password changes. The server check is `has({ reverification: "strict" })`: a verification in the last 10 minutes (`web/lib/services/account-deletion.ts:547-575`). Failure is 403 `reverification_required` with `details.reverification: "strict"`. Clerk's own calls fail with the code `session_reverification_required`.

Flow (`web/components/auth/step-up-flow.ts:66-136`):

1. iOS `session.startVerification(level: .secondFactor)`, Android `session.startVerification(SessionVerification.Level.SECOND_FACTOR)`.
2. Offer the returned factors in this order: email code, phone code, password. Second stage: TOTP, phone code, backup code.
3. Email code: `sendEmailCode(emailAddressId:)` then `verifyWithEmailCode(code:)`. Password: `verifyWithPassword(_:)`.
4. On `complete`, call `getToken` with `skipCache`, then retry the API call once.

Copy: "Confirm It's You" / "To {action}, confirm it's you." / "We sent a 6-digit code to {x}." / "Confirm" ("Checking…") / "Send a New Code" / "Use Another Method". Errors: "That code isn't right. Check it and try again.", "That password isn't right.", "That code has expired. Send a new one.", "Too many tries. Wait a minute and try again.", "We couldn't confirm it's you. Try again.", "You didn't confirm it's you, so nothing changed.", "This account has no way to confirm it here. Sign out and sign in again, then try once more."

## 3. Sign-in methods and Clerk configuration

### 3.1 What the two instances allow (live, `GET https://<host>/v1/environment?_is_native=1`)

| | Development `loving-martin-7959.clerk.accounts.dev` | Production `clerk.playchess.tech` |
|---|---|---|
| Native request | 200 | **400 `native_api_disabled`** |
| `native_settings.api_enabled` | true | false |
| Sign-in factors | `email_code`, `oauth_google`, `password`, `reset_password_email_code`, `ticket` | the same plus `google_one_tap` (read from the web environment) |
| Google | on | on |
| Apple | **off** | **off** |
| Passkeys, phone, username, MFA | off | not offered |
| Sign-up mode | `public`; email and password required, email verified by code | sign-up works on the live site; mode not separately recorded |
| Password minimum | **15 characters** | Clerk default (8) |
| Breached-password check | on, also at sign-in | not recorded |
| Bot check (captcha) | off | on, for browsers |
| Lockout | 10 attempts, 60 min | 100 attempts, 60 min |
| Single-session mode | on | on |
| Reverification | on | on |
| User can delete self | on | not recorded |

- Single-session mode means one signed-in account per app install. It does not limit devices.
- Native requests skip Clerk's captcha challenge, by Clerk's design. Turning on the Native API therefore opens a sign-up path without a captcha.
- The dev password minimum (15) disagrees with the UI, the copy and production (8). Sign-ups with 8 to 14 characters fail on dev with `form_password_length_too_short`, although the hint says 8. Fix it in the Clerk dashboard, not in the app.

### 3.2 Sign in

Route after success: the saved destination if there is one, else §6.1.

| Step | iOS | Android |
|---|---|---|
| Password | `auth.signInWithPassword(identifier:password:)` | `Clerk.auth.signInWithPassword { identifier = …; password = … }` |
| `needsClientTrust` / `needsSecondFactor` | `signIn.sendMfaEmailCode()`, `signIn.verifyMfaCode(code, type: .emailCode)` | `sendMfaEmailCode()`, `verifyMfaCode(code, MfaType.EMAIL_CODE)` |
| Google | `auth.signInWithOAuth(provider: .google, unsafeMetadata:)` | `Clerk.auth.signInWithGoogleOneTap(unsafeMetadata = …)`, or `signInWithOAuth(OAuthProvider.GOOGLE)` |
| Apple | `auth.signInWithApple(unsafeMetadata:)` | hidden (see §3.5) |

- **A new device asks for an email code after the correct password** (Clerk Client Trust). Every fresh install meets this, so the code screen is part of the normal sign-in path. The web hands over to Clerk's prebuilt page here (`web/lib/auth/clerk-flows.ts:76-88`); native needs its own, using the verify layout in §3.3.
- OAuth calls are `transferable` by default: an unknown Google or Apple user becomes a sign-up. That is wanted. Pass the sign-up metadata from §3.3 on sign-in calls too.
- Email-code sign-in without a password is enabled in Clerk, but the web has no screen for it. Leave it out of version 1.
- An error of `session_exists` or `identifier_already_signed_in` means signed in: continue.

Copy, in order (board `V3iPhoneSignIn`; there is no Android sign-in board, so reuse it): H1 "Sign In"; "Welcome back. Your games and Mistake Bank are where you left them."; optional return note "Sign in to play **{title}**. You'll come back to it after."; provider buttons "Google", "Apple"; divider "or"; "Email"; "Password"; "Forgot password?"; primary "Continue" (busy "Signing in…"); "No account? Start a free trial"; "Sign-in secured by Clerk". Empty password: "Enter your password.". Cancelled Google: "Google sign-in was cancelled.". The board's "Keep me signed in" checkbox was dropped from the product (`SignInForm.tsx:6`); do not build it.

Layout, phone: 44 px bar (logo left, close X right), body padding 16/16/8, gap 16, H1 Instrument Serif 36, inputs and buttons 44 high (board draws the primary at 48), corner radius 0. Code boxes: 6 columns, gap 8, 52 high, mono 24. iPad portrait: 60 px bar, body padding 24/56, H1 52, controls 48, board card above the form (`web/components/auth/auth.css`).

### 3.3 Sign up and verify

1. iOS `auth.signUp(emailAddress:password:unsafeMetadata:)`; Android `Clerk.auth.signUp { email = …; password = …; unsafeMetadata = … }`.
2. `sendEmailCode()`, then iOS `verifyEmailCode(_:)`, Android `verifyCode(code, VerificationType.EMAIL)`.
3. `complete` → `GET /api/me` (creates the row) → onboarding.

`unsafeMetadata` must be `{ "signupSource": string | null, "planIntent": "monthly" | "yearly" | null, "v": 1 }`. Unknown sources are dropped by the server; `ios` and `android` are **not** in the allow-list today (`web/lib/auth/signup-source.ts:7-15`). Send `"other"` until §13 item 3 ships.

Copy (board `V3iPhoneSignUp`): H1 "Create Your Account"; "7 days free, then $5 a month or $50 a year. A card is needed at checkout; one trial per person." (**replace in store builds**, §9.6); ticks "Every Chess.com game analysed", "Your recurring mistakes, found and ranked", "Daily puzzles built from your mistakes"; providers; divider "or with email"; "Email"; "Password" with hint "8 or more characters."; "Create Account" (busy "Creating account…"); "By continuing you agree to the Terms and Privacy Policy."; "Already have an account? Sign in".

Verify: "Check Your Email"; "We sent a 6-digit code to {email}. It expires in 10 minutes."; six boxes labelled "Digit n of 6", submit on the sixth, one-time-code autofill; "Verify" (busy "Verifying…"); "Resend code", then "Code sent. Resend in m:ss" for 60 s; "Use a different email" (updates the same sign-up: `signUp.update`, then send again).

### 3.4 Reset password

`auth.signIn(email)` → `sendResetPasswordEmailCode()` (Android `sendResetPasswordCode { email = … }`) → `verifyCode(code)` → `resetPassword(newPassword:, signOutOfOtherSessions: true)`. If the code was accepted but the password refused, status stays `needsNewPassword`: retry only the password (`clerk-flows.ts:215-239`).

Copy: "Reset Password" / "Enter the email you signed up with. We'll send a code." / "Send Code" ("Sending code…"); then "Choose a New Password" / "Code sent to {email}." / "Code from the email" / "New password" / "Reset Password" ("Saving…") / "Didn't get it? Send again", "Code sent. Send again in m:ss"; empty code "Enter the code from the email."; done: chip "Password changed", "You're all set.", "You're signed in. Other devices have been signed out.", "Continue"; link "Back to sign in".

### 3.5 Apple and Google set-up

**App Store guideline 4.8** (read live): an app that uses a third-party login such as Google must also offer a login that collects only name and email, lets the user hide the email, and does not collect interactions for advertising without consent. Email and password does not meet the "hide the email" part. Sign in with Apple does. So the iOS app must show "Apple" beside "Google", with equal weight.

| Item | Where | State |
|---|---|---|
| Native API on | Clerk dashboard → Native applications | dev yes, **production no** |
| iOS app registered: App ID Prefix + Bundle ID | the same page, each instance | not done |
| Android app registered: package + SHA-256 of each signing certificate, including Play App Signing | the same page, each instance | not done |
| Apple connection enabled for sign-up and sign-in | Clerk → SSO connections, each instance | not done |
| Capability "Sign in with Apple"; associated domain `webcredentials:<Clerk Frontend API host>` | Xcode target and Apple identifier | not done |
| Google connection with **our own** Web client (Android passes its id to Credential Manager) | Google Cloud, Clerk | dev has no one-tap client id; check production |
| Google Cloud Android client: package + SHA-1 per certificate | Google Cloud | not done |
| OAuth return | iOS `{bundleId}://callback`; Android `clerk://{applicationId}.callback` and `.oauth`, both already in the SDK manifest | nothing to code |
| Email to hidden addresses | register the sending domain with Apple's private email relay | not done |

The native Apple flow does not need hosted Apple credentials in Clerk. On Android hide "Apple" (Google Play has no equivalent of 4.8). A person who made an account with a hidden Apple address on iOS can still reach it on Android by adding a password in Settings.

**Hidden Apple address risk.** The relay address becomes `users.email`. The relink rule matches by verified email (`web/lib/auth/provision-user.ts:99-130`), so someone with a Gmail account who picks "Hide My Email" gets a second, empty account and may use a second trial. Mitigation: on the first screen after an Apple sign-up that created an account, offer "Already have a ReplayChess account? Sign in with it instead", which signs out and returns to sign-in.

**Apple names.** Apple sends the name only on the first authorisation. Without a name the row is called "Anonymous User". The username step and Edit profile let the user fix it.

### 3.6 App links

Neither association file exists; both paths are 404 today (live).

- iOS: serve `/.well-known/apple-app-site-association` (`applinks`, and `webcredentials` for password autofill on `playchess.tech`). The scanner already lets it through.
- Android: serve `/.well-known/assetlinks.json`. The scanner blocks it (§13 item 2).
- `webcredentials` for Clerk's own host is served by Clerk once the app is registered.

### 3.7 Clerk error map

`web/lib/auth/clerk-errors.ts:48-230`. iOS throws `ClerkAPIError { code, message, longMessage, meta }`; Android returns `ClerkResult.Failure<ClerkErrorResponse>` with the same codes.

| Code | Shown on | Copy |
|---|---|---|
| `user_locked`, `too_many_requests`, `rate_limit_exceeded`, HTTP 429 | banner, controls disabled | "Too many attempts. Try again in {m:ss}, or reset your password." Seconds from `meta.lockout_expires_in_seconds` or `Retry-After`, else 30; display capped at 59:59 |
| `form_password_incorrect` | password | "That password isn't right. Try again or reset it." |
| `form_identifier_not_found` | email | "No account uses this email." + link "Sign up instead?" (reset: "Create one?") |
| `strategy_for_user_invalid` | password / reset email | "This account uses Google. Continue with Google." / "This account signs in with Google. No password to reset." |
| `form_identifier_exists` | email | "An account already uses this email." + link "Sign in instead." |
| `form_password_pwned`, `_length_too_short`, `_validation_failed`, `_size_in_bytes_exceeded`, `_not_strong_enough` | password | "Use 8 or more characters. Common passwords aren't allowed." |
| `form_param_nil`, `form_param_missing` | field in `meta.param_name` | "Enter your email address." / "Choose a password." |
| `form_code_incorrect` | code | "That code doesn't match. Check the latest email and try again." |
| `verification_expired` | code | "This code has expired. Send a new one below." |
| `verification_failed` | banner | "Too many attempts. Send a new code and try again." |
| network failure | banner | "Couldn't reach the sign-in service. Check your connection and try again." (web adds "or ad blocker") |
| `native_api_disabled` | banner | generic text; report to Sentry as a configuration fault |
| anything else | banner | "Something went wrong. Try again." |

With an Apple account and no password, `strategy_for_user_invalid` would wrongly name Google. If Apple ships, use "This account uses Google or Apple. Continue with one of them." (proposal; the web copy needs the same change).

## 4. How the user row is created

There is no sign-up endpoint of ours. The first authenticated request creates the row (`web/lib/auth/viewer.ts:641-662`):

1. `auth()` gives the Clerk user id. The row is read by `users."googleId"`, which holds the **Clerk user id** despite its name.
2. If missing, `provisionUser()` (`web/lib/auth/provision-user.ts:99-130`) loads the Clerk user and takes the **verified** primary email, trimmed and lower-cased.
3. A row with that email is relinked and reactivated. Otherwise `users` and `user_stats` rows are created, with a 6-character code from A–Z and 0–9.
4. Name: first and last name, else Clerk username, else "Anonymous User".
5. The claims are written to Clerk after the response.

The Clerk webhook does the same on `user.created`, updates name, picture and email on `user.updated`, and sets `isActive = false` on `user.deleted` (`web/lib/webhooks/clerk-events.ts:191-244`).

Native: right after sign-in call **`GET /api/me`** before anything else. The legacy routes in §1.4 do not create the row. Failures:

- 502 `upstream_unavailable` with `details.provider: "clerk"` and `details.kind`: `unverified_email` (send the user to verify the email), `clerk_user_missing` (sign out), `clerk_unavailable` (retry).
- 401 with a valid session: the row is inactive (deleted or suspended). Sign out and do not loop.

## 5. `GET /api/me`

`packages/contracts/src/http/me.ts:32-103`. Auth `user`, ETag. Fetch on launch, on return to the foreground, after sign-in, and after any 402 or billing action.

```
user:        ref, code, name (≤120), email, avatarUrl|null, role "user"|"admin", onboarded,
             ratingLabel|null ("Blitz 1184"), timeZone?
entitlement: state "member"|"trial"|"grace"|"cancelling"|"lapsed"|"none"|"paused",
             member, entitled, paywall : bool
             planKey "monthly"|"yearly"|"lifetime"|null, interval "month"|"year"|null, priceCents|null
             status "pending"|"active"|"on_hold"|"paused"|"cancelled"|"failed"|"expired"|"past_due"|null
             currentPeriodEnd|null, cancelAtPeriodEnd
             trial { active, used, endsAt|null, daysLeft (≥1)|null, eligible }
             paymentIssue { state "banner"|"last_day"|"expired", accessEndsAt, accessEndsAtLabel }|null
             hasBillingPortal
flags:       { [name]: bool }
buildId:     string
onboarding?: { step, done, ratingBand, ratingBandSource, initialRating, goals, dailyMinutes, onboardedAt }
accounts?:   ≤2 { provider "chesscom"|"lichess", username, status, lastSyncAt|null }
             status "linked"|"waiting_for_membership"|"queued"|"syncing"|"rate_limited"|"error"
import?:     { ref, provider, status, phase "reading"|"saving"|null, imported, total|null }|null
             status "waiting_for_membership"|"queued"|"running"|"done"|"failed"|"cancelled"
badges?:     { bankDue, trainDot, weaknessReady? }
```

**Gate features on `entitlement.member` only.** It is true for entitled users, admins, and everyone when the server's paywall switch is off. `entitled` is billing truth and only matters for billing UI. Ignore unknown fields and unknown enum values.

Identify the user to PostHog and Sentry with `user.ref`, never the email or Clerk id.

## 6. Onboarding and page gates

### 6.1 Where to go

In this order (`web/lib/auth/guards.ts:45-51`, `web/lib/onboarding/guard.ts:153-177`):

1. No session → sign-in. App Store 5.1.1(v) also asks for use without a login where features do not need an account, so keep public catalogue screens (openings, legends, positions, players, tournaments) open.
2. `user.onboarded == false` → onboarding at `onboarding.step`. Reachable anyway: Connected accounts, Account, Membership, sign-out.
3. `entitlement.member == false` → paywall. Reachable anyway: Settings root, Account, Connected accounts, Membership, Edit profile (`web/lib/auth/route-classes/p10.ts:112-120`). Paused members go to Membership.
4. Otherwise the saved destination, else Home.

### 6.2 Steps

`welcome → link → confirm → level → goals → plan → activating → done`. The server never moves a step backwards. Rules (`web/lib/onboarding/resolve.ts:82-158`):

- A step may be opened when it is at most one past the stored step.
- `link` with an active link goes to `level`. `confirm` is only for a Lichess link.
- A member skips `plan`.
- `activating` only within 30 minutes of a reported checkout, else `plan` with the notice "Checkout wasn't finished. Pick a plan to try again."
- Progress label: 1 Accounts, 2 Level, 3 Goals, 4 Plan: "Step N of 4 · Name". Welcome and "All set" have no number.
- Back: link → welcome, confirm and level → link, goals → level, plan → goals, activating → plan.

`PATCH /api/me/onboarding` (60 per 60 s), strict body, all optional (`packages/contracts/src/http/onboarding.ts`):

| Field | Values |
|---|---|
| `step` | any step except `done`; not together with `complete` |
| `ratingBand` | `new_to_chess`, `under_800`, `r800_1200`, `r1200_1600`, `r1600_2000`, `r2000_plus`, null |
| `ratingBandSource` | `self`, `chesscom:` + `bullet`, `blitz`, `rapid` or `daily`; `lichess:` + `bullet`, `blitz`, `rapid`, `classical` or `daily` |
| `initialRating` | integer 100 to 3000 |
| `goals` | unique values of `stop_blundering`, `learn_openings`, `improve_endgames`, `study_legends`, `play_friends` |
| `dailyMinutes` | 5, 10, 20 |
| `timeZone` | IANA name, ≤ 64 characters |
| `complete` | `true` |

Answer: `{ onboarding: {…}, timeZone }`. `complete` needs `entitlement.member`, else 409 `conflict` with `details.reason: "plan_required"`. So **onboarding cannot finish without a membership or trial**: the plan step is a hard gate, and store builds need a purchase path or an exit there (§9).

## 7. Entitlement rules

`web/lib/billing/entitlement-rules.ts:77-97`; the same rule in SQL is `packages/db/src/billing/entitled-sql.ts`.

| Stored status | Entitled |
|---|---|
| none, `pending`, `paused`, `failed`, `expired` | no |
| any, inside the pause window `[pausedFrom, pausedUntil)` | no |
| `active` | yes (a trial and a lifetime purchase are also `active`) |
| `cancelled` | only with `cancelAtPeriodEnd` and a period end in the future |
| `past_due`, `on_hold` | until `currentPeriodEnd` |

- **Trial**: 7 days, first charge on day 8, one per person, never for lifetime (`web/lib/billing/trial-rules.ts:10-27`). `trial.eligible` is false after any trial or subscription, or when the trial ledger knows the email or a linked chess handle.
- **`entitlement.state`** (`web/lib/auth/membership.ts:76-87`), first match: paused, trial, grace, cancelling, member, lapsed (trial or subscription once existed), none.
- **`paymentIssue`** (`web/lib/shell/shell-user.ts:66-93`): entitled and `past_due` or `on_hold` → `last_day` within 36 h of the end, else `banner`. Not entitled and `past_due`, `on_hold` or `failed` with the end at most 30 days ago → `expired`.

**Catalogue** (`web/lib/billing/plans.ts`): plan name "Coaching".

| Key | Web price | Notes |
|---|---|---|
| `monthly` | $5.00 | default; trial for eligible users |
| `yearly` | $50.00 | about $4.17 a month, "−17%"; trial for eligible users |
| `lifetime` | $200.00 once | never a trial; "Pay once. Yours for life." |

Socket event `entitlement:changed` carries `cause`: `snapshot`, `payment_failed`, `payment_succeeded`, `pause_start`, `pause_end`, `scheduled_change`. Refetch `/api/me` and the membership view.

## 8. Membership UI

### 8.1 Paywall by 402 reason

`details.reason` is one of the five below. Map it yourself; do not follow `details.upgradeUrl`. The two places that build the URL disagree for `paused` (`web/lib/api/route.ts:217-219` sends it to pricing, `web/lib/auth/membership.ts:189-193` to Membership).

Coach sheet copy (`web/components/billing/RenewSheet.tsx:20-55`):

| Reason | Heading | Body | Primary |
|---|---|---|---|
| `trial_available` | "Start your free trial" | "Ask the coach about every game for 7 days, free. Cancel any time." | "Start 7-day free trial" |
| `trial_used` | "Your membership has ended" | "Your free trial has been used. Renew to keep asking the coach; your games, reviews and Mistake Bank are saved." | "Renew membership · {price} / month" |
| `expired` | "Your membership has ended" | "Renew to keep asking the coach; your games, reviews and Mistake Bank are saved." | the same |
| `payment_failed` | "Your last payment didn’t go through" | "Update your payment method to keep asking the coach." | "Update payment method" |
| `paused` | "Your membership is paused" | "Resume your membership to keep asking the coach; your games, reviews and Mistake Bank are saved." | "Resume membership" |

Second row: "Not now" with "Your games and reviews are saved".

Full paywall banner (`web/app/(marketing)/pricing/_components/PricingBanner.tsx`): required "Coaching needs a membership." (from tournaments: "Tournaments need a membership.") plus "Start your 7-day free trial to keep going." or "Start your membership to keep going."; ended "Your membership ended on {d}. Renew to pick up where you left off."; failed checkout "Payment didn't go through. You weren't charged." + "Try Again"; payment issue "The last renewal payment failed. Update your payment method."; member "You're already a member." + "Continue".

Feature rows, phone form (`web/lib/billing/copy.ts`, `PLAN_FEATURE_ROWS`): "Chess.com games" Auto-analysed; "Coach review" Every game; "Mistake Bank" Every mistake; "Weakness Profile" All patterns; "Mistake puzzles" New set daily; "Ask the coach" Any move, fair use; "Legend lessons" Full library.

### 8.2 Membership view

`GET /api/billing/membership` (user, ETag) → `MembershipView` (`packages/contracts/src/http/billing.ts:183-219`):

```
state      free|trial|trial_cancelled|active|active_yearly|lifetime|cancelling|switching|past_due|paused|expired
plan       { key, name "Coaching"|"Coaching Lifetime", priceCents, currency "USD", interval }
periodEnd, cancelAtPeriodEnd, cancelledAt
trial      { active, used, startedAt, endsAt, day, daysLeft }
scheduledChange { planKey "monthly"|"yearly", effectiveAt } | null
pause      { phase "scheduled"|"active", from, until } | null
payment    { lastFailedAt, reason (≤200), nextRetryAt }
actions    { switchTo[], cancel, resume, keepYearly, pause, cancelPause, resumeNow, updatePayment, portal, renew, startTrial }
notes[]    admin_no_membership | paywall_off
summary    ≤80 chars, for the settings row
freshness  { source "db", subscriptionUpdatedAt }
```

State rules, first match (`web/lib/billing/membership-view.ts:86-121`): no subscription → expired if a trial was used, else free; `pending` → free; lifetime; paused; trial_cancelled; trial; past_due; cancelling; switching; not entitled → expired; active_yearly; active. The client adds `loading` and `error`.

Dates use the en-GB form in the member's time zone: short "12 Nov", long "12 Nov 2026". `accessEndsAtLabel` is ready-made in UTC, "Nov 12".

**Pill** (mono 11, uppercase, 1 px border at 50 % of the tone): light good `#4f6b3a`, warn `#8a5a12`, bad `#a3412e`; dark good `#8fae74`, warn `#d39b45`, bad `#e07b63` (`web/app/globals.css:362-364,481-483`).

**Plan card** (`web/features/membership/copy.ts:123-203`). Prices are the web prices; store purchases use the store's localised price.

| State | Pill | Title | Line | Sub |
|---|---|---|---|---|
| active | "Active" good | "Coaching" | "$5 a month" | "Renews on {long}". Period end already past: "We haven't been able to confirm your renewal yet. Your access continues." |
| active_yearly | "Active" good | "Coaching · yearly" | "$50 a year" | the same |
| lifetime | "Lifetime" good | "Coaching · lifetime" | "Paid once · yours for life" | "No renewals, nothing more to pay. Changed your mind? You can get your money back within 15 days of the first payment, once per person: write to hello@playchess.tech." |
| trial | "Trial" warn | "Coaching" | "Trial · {n} days left · first charge $5 on {d}" | "Cancel before {d} and you won't be charged. One free trial per person." |
| trial_cancelled | "Trial ends {d}" warn | "Coaching" | "Your trial ends on {d}" | "You won't be charged. Everything works until then." |
| cancelling | "Cancels {d}" warn | "Coaching" | "Ends on {long}" | "You cancelled on {d}. Everything stays until then; nothing more is charged." End past: "Ending now" / "Nothing more is charged." |
| switching | "Switching" warn | "Coaching · yearly" | "$50 a year until {long}" | "Then $5 a month. The switch happens at renewal." |
| past_due | "Payment issue" bad | "Coaching" | "Payment issue" | "Access until {long} while we retry" |
| paused, scheduled | "Paused" warn | "Coaching" | "Pause starts {d} · resumes {d}" | "Everything works until {d}. No charge in {month}." |
| paused, active | "Paused" warn | "Coaching" | "Paused until {d}" | "No charge in {month}. Everything resumes on {d}. Your games and Mistake Bank stay as they are." |
| expired | "Ended" neutral | "Coaching" | "Ended on {long}" | "[Your free trial has been used. ]Your games, reviews and Mistake Bank are all still here" |
| free | "Inactive" neutral | "No membership" | "Checkout not finished" or "Your free trial has been used" | "Start your 7-day free trial to analyse your games" or "Start a membership to analyse your games" |

Trial strip: 4 px bar, then mono 11 "DAY {n} OF 7 · FIRST CHARGE {D MON}" (cancelled: "· ENDS {D MON}"), accessible label "Day {n} of 7".

Past-due banner: "Your card was declined on {d}." or "Your last payment didn't go through."; then " We will retry on {d}." or " We're retrying it."; then " You keep your membership until {d}."

**Buttons, in order** (`copy.ts:241-303`; P primary, S secondary, T text):

| State | Buttons |
|---|---|
| active | P "Switch to yearly · save 17%", S "Get lifetime · $200", S "Manage billing", T "Cancel membership" |
| active_yearly | S "Switch to monthly", then as above |
| active, renewal unconfirmed | S "Manage billing", T "Cancel membership" |
| trial | P switch, S lifetime, S manage, T "Cancel trial" |
| trial_cancelled | P "Keep my trial", S manage |
| cancelling | P "Resume membership", S manage |
| switching | S "Keep yearly", S lifetime, S manage |
| past_due | P "Update payment", T "Get support" |
| paused | P "Cancel pause" (scheduled) or "Resume now" (active), S manage |
| expired | P "Renew · $5 a month", T "Billing history" |
| free | P "Start 7-day free trial" or "Start Coaching · $5 a month", T "See what's included" |
| lifetime | S "Manage billing", T "Billing history" |

"Manage billing" shows only when `actions.portal`. Which of these a store build may show is in §9.6.

**Below the card**: list title "Included in your membership" (tick) or, for free and expired, "Your membership includes" (plus): "Analysis of your Chess.com and Lichess games", "Your Weakness Profile and recurring mistakes", "Daily puzzles built from your mistakes", "Coach questions (fair use), lessons and tournaments". Then "Billing": card row, "Invoices", "No invoices yet". Phone order: plan card, included list, billing; gap 14, card padding 16, plan title Instrument Serif 32.

**Page strings**: load error "Couldn't load your membership. Request failed. Your plan is not affected." + "Try again"; "Your change was saved but we couldn't refresh it yet." + "Reload"; "Billing details are taking a while."; "Billing is not available right now."; admin "Admin access doesn't need a membership".

**Toasts**: "Trial kept. First charge $5 on {d}.", "Membership resumed. Renews {d}.", "You stay on yearly", "Pause cancelled. Renews {d}.", "Membership resumed. Your next charge stays on {d}."

### 8.3 Billing endpoints (all auth `user`)

| Call | Body → data | Limit |
|---|---|---|
| `GET /api/billing/details` | → `{ card { network, last4, expMonth, expYear, declined }\|null, invoices ≤12 [{ paymentId, date, description, amountCents, currency, status paid\|failed\|no_charge\|refunded, invoiceUrl }], degraded }` | |
| `GET /api/billing/invoices/{paymentId}` | the invoice, owner only | 30/h |
| `POST /api/billing/refresh` | `{}` → `{ entitlement, refreshed, scheduledChange?, membership?, legacy }` | 10/60 s |
| `POST /api/subscription/cancel` | `{ feedback, comment? ≤1000, offerShown }` → `{ membership, message }` | these six share 10/60 s |
| `POST /api/subscription/resume` | `{ what?: "cancellation" \| "pause" }` | shared |
| `POST /api/subscription/pause` | `{ months: 1 }`, key | shared |
| `POST /api/subscription/change-plan` | `{ plan }`, key → `{ membership, message, change "upgrade"\|"downgrade", paymentLink }` | shared |
| `POST /api/subscription/change-plan/preview` | `{ plan }` → `{ preview: null, change, estimate { amountCents, currency, effectiveAt }\|null }` | shared |
| `DELETE /api/subscription/change-plan` | undo a scheduled downgrade → `{ membership }` | shared |
| `POST /api/subscription/payment-method` | `{}`, key → `{ paymentLink, expiresOn }` | shared |
| `POST /api/billing/portal` | `{ returnPath? }` → `{ url }` | shared |
| `POST /api/checkout` | §9.2 | 6/60 s |
| `GET /api/billing/activation` | §9.2 | 40/60 s |

"key" means `Idempotency-Key` is required. A global budget of 250 provider calls per 60 s can also answer 429.

Errors (`web/lib/billing/membership-actions.server.ts`): 404 `not_found` reasons `no_subscription` "You do not have a membership yet." and `no_customer` "There is no billing account yet."; 409 `conflict` reasons `payment_declined` "The payment was declined. Nothing changed.", `lifetime_member` "A lifetime membership has no renewals to change.", `renewal_unconfirmed` "Plan changes open again once your renewal is confirmed.", `no_scheduled_change` "No plan change is scheduled.", `already_cancelling` "Your membership is already set to end.", `ended` "This membership has already ended.", plus `nothing_to_resume`, `same_plan`, and the pause reasons below; 402 `payment_update_required`; 502 "Our payment provider did not answer. Nothing changed." with `details.kind` `timeout`, `refresh` or `error`.

### 8.4 Cancel and pause

Opens only for trial, active and active_yearly (`membership-view.ts:352-362`).

1. Trial → "Cancel your trial?", "Step 1 of 2": "Your trial ends on {d}. You won't be charged. Your games and saved mistakes stay in your account. This is your one free trial, so you can't start another." Buttons "Keep my trial", "Continue to cancel".
2. Paid with an offer → "Before you cancel", "Step 1 of 2": "If you cancel, your membership stays until {d}. After that your games and {n} saved mistakes stay, but new games aren't analysed and puzzles and the coach stop." Offers: "Pause for a month" ("No charge in {month}. Everything resumes on {d}.", "Pause instead", busy "Pausing…") when `actions.pause`; "Yearly at $4.17 a month" ("$50 for the year, 17% less than monthly.", "Switch to yearly") for monthly members.
3. Reason → "Cancel membership" or "Cancel your trial", "Step 2 of 2" ("Step 1 of 1" with no offer). "What is the main reason?" (required), "Anything we should know?" (optional, placeholder "What would have kept you?", ≤ 1000).

| `feedback` | Label |
|---|---|
| `too_expensive` | Too expensive |
| `missing_features` | Missing features I need |
| `switched_service` | Switched to another service |
| `unused` | I don't use it enough |
| `customer_service` | Customer service |
| `low_quality` | Quality was not what I expected |
| `too_complex` | Too complicated |
| `other` | Other |

`offerShown` is `pause`, `yearly`, `both` or `none`. Note under the form: trial "Your trial ends on {d}. You won't be charged."; paid "You keep your membership until {long}. Nothing more is charged. A new membership can still get its money back within 15 days of the first payment, once per person: write to hello@playchess.tech."

Buttons "Keep Membership", "Confirm cancel" ("Cancelling…"). Error "Request failed. You are still a member and nothing changed." + "Try again".

Done: "Membership cancelled": "Your membership ends on {long}. Until then everything works as before. You can resume with one tap from Membership."; "Trial cancelled": "Your trial ends on {d}. You won't be charged. Until then everything works as before. Your one free trial is used; you can start a paid membership any time."; "Membership paused": "Paused until {d}." / "No charge in {month}. Your bank and history stay as they are." Then "Back to membership".

A pause runs from the period end for one calendar month, once per 365 days. Errors: `trial_active` "A trial can't be paused.", `already_cancelling` "Resume your membership before pausing it.", `already_paused` "Your membership is already paused.", `paused_recently` "You can pause once a year.", `not_active` "Only an active membership can be paused."

The switch-plan dialog's strings are in `web/features/membership/copy.ts:353-425`. Native should not build that dialog for web subscriptions, because the upgrade charges money outside the store (§9.6).

### 8.5 Payment banner across the app

`web/components/shell/ShellBanners.tsx:63-77`, from `entitlement.paymentIssue`:

| State | Copy | Action |
|---|---|---|
| `banner` | "Your last payment failed. You keep access until {label}." | "Update Payment"; dismissible for the session, toast "Hidden for this session. Membership shows the payment issue." with Undo |
| `last_day` | "Your last payment failed. Access ends {label} unless the card is updated." | "Update Payment", not dismissible |
| `expired` | "Your membership ended on {label} after the payment failed. Renew to get new reviews, puzzles and the coach back. Your saved games stay." | "Renew Membership" |

## 9. Buying a membership from the apps

### 9.1 What the stores allow

App Store guidelines, read live:

- **3.1.1** Unlocking features or subscriptions needs in-app purchase, with a way to restore purchases.
- **3.1.3(b)** An app may give access to subscriptions bought on its website **provided they are also sold as in-app purchases**.
- **3.1.3** Outside the United States storefront an app may not point users to another way to buy.
- **3.1.2(c)** Before purchase, say clearly what the user gets for the price.

Google Play also requires Play Billing for digital features, with regional exceptions. That policy was not re-read for this file; check the current text before submission.

So a Polar checkout inside the iOS app is not an option outside the US, and the plan step in onboarding is a hard gate. The recommended path is StoreKit 2 and Play Billing, with web members recognised after sign-in. This is an owner decision (§14).

### 9.2 What exists: Polar web checkout

`POST /api/checkout` (`web/lib/billing/checkout.ts`), key required: `{ plan "monthly"|"yearly"|"lifetime", source "pricing"|"onboarding"|"paywall"|"renew", returnPath? ≤512, theme? "dark"|"light"|"system" }` → `{ checkoutUrl, sessionId, plan, trial, chargeDate, priceCents, currency, interval }`.

- Already entitled → 409 `already_subscribed` (except buying lifetime). `past_due` or `on_hold` → 402 `payment_update_required`. Not configured → 503 "This plan is not available right now." An open session for the same plan is reused for 30 minutes.
- The success URL is always a web page on `BILLING_RETURN_ORIGIN` (`/checkout/activating` or `/onboarding/activating`, `web/lib/billing/return-url.ts:57-101`). There is no app return.
- `GET /api/billing/activation?checkout_id=&force=1` → `{ state pending|active|failed|not_found, reason declined|cancelled|already_member|unpaid|processing|null, resumeUrl, entitlement, trial, plan, emailMasked, reference, waitedMs }`. Polling: 2 s six times, 5 s twelve times, then 15 s; "taking longer" after 12 s; stop after 180 s (`activation-machine.ts:24-27`).

Use this only for a US external-link option, if the owner wants one.

### 9.3 Store purchases: server work (proposal)

Today one adapter serves the whole install (`web/lib/billing/providers/index.ts`, "the ONLY place that picks the adapter"), and one subscription lives on the `users` row: `subscriptionId` (unique), `subscriptionStatus`, `planInterval`, `currentPeriodEnd`, `cancelAtPeriodEnd`, `billingProvider` (≤ 16 characters), `subscriptionSourceAt` (`packages/db/prisma/schema.prisma:36-120`).

Keep that single-row model, so `isEntitled`, its SQL twin, the claims and the worker need no change:

1. **Provider ids** `app_store` and `google_play` in `users.billingProvider`. Status mapping:

   | Store state | `subscriptionStatus` |
   |---|---|
   | Subscribed, or free-trial period | `active` (trial columns set for a trial) |
   | Auto-renew off | `active` with `cancelAtPeriodEnd` |
   | Billing grace period | `past_due`, `currentPeriodEnd` = grace end |
   | Billing retry / account hold | `past_due` with the period end already past, so not entitled |
   | Expired | `expired` |
   | Refunded or revoked | `cancelled`, `cancelAtPeriodEnd` false |
   | Lifetime product owned | `active`, no period end, lifetime interval |

2. **New table** `store_purchases` (migration file, applied with `prisma migrate deploy`): user id, store, product id, original transaction id or a hash of the purchase token (unique), environment, last signed payload time, raw status. The unique key stops one store purchase unlocking two accounts.
3. **`POST /api/billing/iap/apple`** `{ signedTransaction }` and **`POST /api/billing/iap/google`** `{ productId, purchaseToken }`, auth `user`, idempotent. Verify with the App Store Server API or Play Developer API, write through the same compare-and-set as `web/lib/billing/webhook-apply.ts`, answer `{ entitlement, membership }`. If the purchase belongs to another user: 409 `conflict`, reason `purchase_in_use`.
4. **`POST /api/webhook/app-store`** (Server Notifications V2, signed JWS) and **`POST /api/webhook/google-play`** (Pub/Sub push with an OIDC token). The `/api/webhook*` class already skips Clerk.
5. **Account link**: StoreKit's `appAccountToken` must be a UUID, but `users.referenceId` is a cuid (`packages/contracts/src/http/common.ts:4`). Return a stable UUID per user from `/api/me` (new field `user.storeToken`, for example UUIDv5 of the ref). On Google Play use it as `obfuscatedAccountId`.
6. **`MembershipView.managedBy`**: `"web" | "app_store" | "google_play" | null`, and the matching `actions` set to false for store-managed rows. Without it, cancel, pause, switch and portal would call Polar for an Apple subscription. Both the web and the apps need this.
7. **Guards**: `POST /api/checkout` must answer `already_subscribed` for a live store subscription (it does if the row is entitled); the IAP endpoints must refuse, or record and flag, a purchase while a live web subscription exists. The apps hide purchase buttons when `entitlement.entitled` is true.
8. **Reconcile**: `web/lib/cron/tasks/membership-reconcile.ts` must skip or route rows by `billingProvider`.
9. **Trial ledger**: a store trial must write the ledger, so the web does not give a second one.

### 9.4 Store purchases: client work

- Products: `monthly` and `yearly` in one subscription group, `lifetime` as a non-consumable. The trial is an introductory offer (Apple) or a free-trial offer (Google). **The store decides trial eligibility by store account, not by our ledger.** When `trial.eligible` is false but the store still offers a trial, Android can choose the base plan without the offer; on iOS use separate products without an intro offer, or accept the difference (owner).
- iOS: `product.purchase(options: [.appAccountToken(uuid)])` → send `jwsRepresentation` to the server → `transaction.finish()` only after a 2xx. Listen to `Transaction.updates` from launch. Restore: `AppStore.sync()`, then post `Transaction.currentEntitlements`. Manage: `AppStore.showManageSubscriptions(in:)`. Refund: `beginRefundRequest(in:)`.
- Android: `launchBillingFlow` with `obfuscatedAccountId` → post the token → the server acknowledges within 3 days, or Google refunds. Restore: `queryPurchasesAsync` on every launch. Manage: `https://play.google.com/store/account/subscriptions?sku={id}&package={applicationId}`.
- Unlock from the server's answer, then refetch `/api/me`. If the server cannot be reached after a purchase, keep the transaction unfinished and show "Your payment went through. We're activating your membership." with "Check Again".

### 9.5 States the purchase screen needs

Loading products; ready (trial or no trial); purchasing; pending approval (Ask to Buy, slow cards): "Waiting for approval. Your membership starts once it's approved."; cancelled by the user (stay, no error); failed: "Payment didn't go through. You weren't charged."; activating; active (reuse "Your free trial has started." and "Your membership is active."); already a member; purchase in use: "This purchase belongs to another ReplayChess account."; products unavailable: "This plan is not available right now."; restoring; nothing to restore: "No purchases to restore.".

### 9.6 Web copy and actions that must change in store builds

| Web | Store build |
|---|---|
| "$5", "$50", "$200", "Prices in USD, tax included." | The store's localised price string. Never hard-code |
| "A card is needed now; nothing is charged today." | "Nothing is charged today. Your {store} account is charged {price} on {date} unless you cancel at least a day before." |
| "Secure checkout by …", "Card on file with our payment provider", invoices, "Update payment" | Hide for store subscriptions; show "Managed by the App Store" or "Managed by Google Play" and "Manage subscription" |
| 15-day money-back guarantee | Apple and Google decide refunds. Show the store's refund route |
| "Get lifetime … unused days are refunded" | Buying lifetime does not stop a store subscription. Tell the user to cancel it, and open the manage screen |
| "Start Coaching", "Renew", "Switch to yearly", "Update payment" leading to a web page | Not on iOS outside the US |

For a membership **bought on the web**, seen in the app: show the plan card and state; cancel, resume, keep-yearly and pause may run through our API (no purchase happens); hide the switch-to-yearly, lifetime, portal and payment-method buttons on iOS. For a payment problem show the banner text without a purchase link. This split is a reading of the guidelines, not a ruling from Apple.

The purchase screen must show the name, length, price, trial terms, renewal terms, "Restore Purchases", Terms and Privacy Policy.

## 10. Account actions

### 10.1 Sign out

Web order: `web/lib/auth/sign-out.ts:182-202`. Native order:

1. Delete the push token on the server, while the session still works.
2. Send queued offline attempts, 3 s at most, then clear the queue.
3. Disconnect the socket.
4. Clear the database, HTTP cache, image cache and preferences of this user.
5. Reset PostHog, clear the Sentry user.
6. `Clerk…auth.signOut()`, then the sign-in screen.

Every step must run even if an earlier one fails. `POST /api/session/clear` (204, `Clear-Site-Data: "cache"`) is for browsers; skip it.

On iOS the keychain survives an uninstall. On first launch after an install (no marker in `UserDefaults`), sign out any restored session, so a new owner of the device does not inherit it.

### 10.2 Email, password, username

Clerk SDK calls, each may ask for a step-up (`web/features/account/clerk-flows.ts`, copy `web/features/account/copy.ts:34-123`):

- **Email**: `user.createEmailAddress` → send code → verify → set as primary → delete the old address. Resend after 45 s. Copy: "New email address", "Send code", "We sent a 6-digit code to {x}", "Your old address keeps working until you confirm.", "Email changed to {masked}". Errors: "Enter an email address like name@example.com.", "That email is already used by another account.", "That is already your email.", "That code didn't work. Check it or resend.", "Couldn't change your email. Try again."
- **Password**: `user.updatePassword` with `signOutOfOtherSessions: true`; the current password only when one is set. Row: "Signs you in with your email address", "Not set. You sign in with Google.", "Not set. You sign in with a code we email you." Dialog: "Change password" or "Set a password", "Current password", "New password", "Repeat the new password", "At least 8 characters. Signing in elsewhere ends on your other devices.", "Save password", "Password saved". Errors: "Use at least 8 characters.", "The two passwords don't match.", "That isn't your current password.", "Choose a stronger password: that one has appeared in a data breach or is too common.", "Couldn't save your password. Try again."
- **Username**: `GET /api/usernames/availability?u=` (30/60 s) → `{ available, reason? invalid|reserved|taken|cooldown, suggestion?, nextChangeAt? }`, debounce 300 ms; `PATCH /api/me/username` (5/h). Rule `^[A-Za-z0-9][A-Za-z0-9_]{2,19}$`, once per 30 days (`packages/contracts/src/http/profile.rules.ts`). The username lives in our database, not in Clerk.
- **Google**: the row shows "Signed in with {masked}" and "Connected". The web has no disconnect button. App Store 5.1.1(v) also asks for a way to revoke social credentials inside the app, so add a disconnect action when the user has a password or another provider (Clerk external account `destroy`). Chess.com and Lichess already have one: `DELETE /api/accounts/{provider}`.

### 10.3 Delete the account

App Store **5.1.1(v)**: an app that lets people create an account must let them delete it inside the app. Google Play asks for the same, plus a web address where deletion can be requested. Entry: Settings → Account → "Your data" → "Delete account" ("Removes your games, Mistake Bank and linked accounts").

**Never call the Clerk SDK's `user.delete()`**, although the instance allows it. It only reaches our server as a webhook that sets `isActive = false`: the data stays and the Polar subscription keeps charging.

1. `GET /api/me/deletion-preview` → `{ username, emailMasked, counts { games, mistakes, linkedAccounts }, membership { active, inTrial, periodEnd }, blockers [in_game|last_admin|hosting_tournament] }`.
2. The user types the username exactly.
3. Step-up (§2.6), then `DELETE /api/me` with a **JSON body** `{ "confirm": "<username>" }` (`web/app/api/me/route.ts:43-85`; strict schema, ≤ 20 characters). Limit 5 per hour. Check that the HTTP client sends a body with DELETE: OkHttp does through `.delete(body)`, URLSession does through `httpBody`.
4. 200 `{ deleted: true, emailMasked }` → hold the final message 2 s → sign out locally (§10.1; the Clerk user may already be gone, so ignore errors).

| Answer | UI |
|---|---|
| 403 `reverification_required` | step-up, retry once |
| 400 `validation_failed`, `confirm_mismatch` | "Doesn't match yet. It is case-sensitive." |
| 409 `conflict`, `details.reason`, `details.blockers` | the blocker text below |
| 404 | `account-v3` is off: hide the row and report it |

Copy (`web/features/account/copy.ts:125-162`): "Can't be undone" / "Delete your account?" / "This deletes {u} and everything in it:" / "{n} games and their coach reviews" / "{n} positions in your Mistake Bank and your weakness profile" / "Links to Chess.com and Lichess (your accounts there are untouched)" / "Download your data first". Member: "**Your membership is active.** Deleting cancels it now. Paid in the last 15 days? Ask hello@playchess.tech for a refund first." Trial: "**Your trial ends now** and you won't be charged." Blockers: "Finish or resign your game first.", "You are the last admin. Make someone else an admin first.", "You host an upcoming tournament. Cancel it or hand it over first." Field "Type {username} to confirm"; hints "Case-sensitive, exactly as shown.", "Doesn't match yet. It is case-sensitive.", "Matches. The button is now active." Buttons "Keep my account", "Delete account" ("Deleting…"). Errors "Something went wrong and nothing was deleted. Try again, or contact support.", "Couldn't load what your account holds. Try again." Done: "Account deleted" / "Your account is deleted. We have emailed a confirmation to {masked}. Backups clear within 30 days."

After the answer the server runs seven steps from an outbox: `billing_cancel`, `billing_customer_delete`, `clerk_delete`, `lichess_revoke`, `r2_delete`, `posthog_delete`, `confirmation_email` (`packages/contracts/src/http/account.ts:73`). The username is free again after 90 days. The trial ledger is kept, so a new account gets no second trial.

**Two gaps for store builds:**

- **Store subscriptions.** Apple gives developers no API to cancel a user's subscription. The Play Developer API has a cancel call, so the server can do it for Google (confirm both against the current store docs). With an App Store subscription, or if the Google cancel fails, show: "Deleting your account doesn't stop your {App Store|Google Play} subscription. Cancel it there first." and a "Manage subscription" button. `billing_cancel` today records a subscription that has no customer at the current provider as `retired_provider` and leaves the deletion open for the owner (`web/lib/services/account-deletion.ts:800-816`), so it needs a store branch.
- **Apple sign-in.** Apple asks apps with Sign in with Apple to revoke the user's Apple token at deletion. The Clerk iOS SDK sends Apple's identity token only; its source has no authorisation-code handling, so no refresh token exists to revoke. Proposal: at deletion the app asks Apple for a fresh `authorizationCode`, sends it as `appleAuthorizationCode`, and the server exchanges and revokes it with Apple's `/auth/token` and `/auth/revoke`. Ask Clerk support first whether `clerk_delete` already covers it.

### 10.4 Export

- `POST /api/me/export` → 202. One per 24 h: 409 `in_flight`, or 429 with reason `export_daily_limit` and `details.nextAllowedAt`.
- `GET /api/me/export` → `{ ref, status none|queued|running|ready|failed|expired, requestedAt, readyAt, expiresAt, nextAllowedAt }`. Poll 10 s six times, then 30 s, stop after 30 min. Socket event `export:ready { jobRef, expiresAt }`.
- `GET /api/me/export/download` (20/h) → 302 to an R2 URL valid for 10 minutes. Call it with Bearer and **redirects off**, read `Location`, download that URL **without** the Authorization header, then open the share sheet. The file is ready for 7 days. 404 or 410 when gone.
- ZIP: `games.pgn`, `reviews.json`, `mistake-bank.json`, `training-history.json`, `coach.json`, `settings.json`, `profile.json`, `README.txt`.
- Copy: "Download your data" / "Games as PGN, reviews and settings as JSON" / "Request export" / "Preparing…" / "Preparing a ZIP of your games (PGN) and settings. We will email a link within an hour." / "Your export is ready · Download (expires {d})" / "Your last export didn't finish." / "Your last export expired." / "You can request another export on {d}" / "Couldn't request the export. Try again."

## 11. Flows around sign-in that native cannot use as they are

### 11.1 Lichess linking

`GET /api/accounts/lichess/start` and `/callback` are browser redirects. They need the Clerk session **cookie** and an HttpOnly PKCE cookie `rc_lichess_pkce` (10 min, `web/lib/accounts/lichess-oauth.ts:28-105`). A system browser sheet has neither, so linking fails today.

(critic) **Superseded.** The binding design is `POST /api/accounts/lichess/exchange {code, codeVerifier, redirectUri, context}` (`ARCHITECTURE.md` R8, detail in `11` §4.3): the app does PKCE and keeps `state` itself. Do not build the start/finish pair below; it stays only as the rejected alternative.

Rejected proposal:

- `POST /api/accounts/lichess/native/start` (user, 5/60 s) → `{ authorizeUrl, state }`. The server keeps the PKCE verifier, encrypted in `state` or in a short-lived row, bound to the user id.
- The app opens `authorizeUrl` in `ASWebAuthenticationSession` or a Custom Tab. The redirect URI is an app link, `https://playchess.tech/app/lichess`, with a custom scheme as the fallback.
- `POST /api/accounts/lichess/native/finish` `{ code, state }` (user) → the linked account. It reuses the token exchange, account read and link code of `finishLichessLink`.

Reasons to show: `state`, `upstream`, `linked_elsewhere`, `already_linked`, `rate_limited`; denied: "Lichess sign-in was cancelled, so nothing was linked. You can try again."

Chess.com linking is a plain `POST /api/accounts/chesscom` and works today. Username `^[A-Za-z0-9_-]{3,25}$`; trim and drop a leading "@".

### 11.2 Push tokens

`PushSubscription` stores Web Push only (`endpoint`, `p256dh`, `auth`; platforms `web`, `ios_pwa`, `android`, `desktop`: `packages/contracts/src/http/notifications.plain.ts:70`). There is no APNs or FCM token storage or sender.

### 11.3 Socket

`GET /api/socket-token` (user) → `{ token, expiresAt }`, `expiresAt` in unix **seconds**. The socket server accepts connections without an `Origin` header (`apps/web-socket/src/config/env.ts:220-224`). Do not send one.

## 12. Tests and store review

### 12.1 How the web suite signs in

`web/e2e/fixtures/auth.ts:220-260`:

1. `clerkSetup()` gets a Clerk testing token; `setupClerkTestingToken({ page })` attaches it.
2. The page opens `/pricing` and waits for Clerk.
3. `clerk.signIn({ page, emailAddress })` mints a **sign-in ticket** through the Backend API and signs in with it. No password is used, so Client Trust never interrupts.
4. `ensureViewer` calls `GET /api/me`, which creates the row, and retries on 429 and 5xx.

Users (`web/e2e/fixtures/users.ts`); names of the env keys only, in the untracked `apps/web/.env.test`:

| Users | Keys | Use |
|---|---|---|
| A–P | `E2E_USER_<L>_EMAIL`, `E2E_USER_<L>_PASSWORD` | shared members, onboarded |
| Q | the same | trial used; read only |
| R | the same | never had a trial, not a member; read only |
| S | `E2E_USER_S_EMAIL` | payment states; ticket only |
| Admin | `E2E_ADMIN_EMAIL` | admin screens |
| Pool 01–24 | `E2E_POOL_<NN>_EMAIL` | resettable, ticket only |
| Throwaway | `e2e-<flow>-<runId>+clerk_test@…` | deletion and sign-up; swept after 2 h |

On the development instance any `+clerk_test` address gets no email and accepts the code **424242** (`web/e2e/personas/p11.ts:24-25`). Users are created with `E2E_LETTERS=… npx tsx e2e/scripts/provision-test-users.ts [--entitle]`, which refuses live keys and databases other than dev.

### 12.2 Native UI tests

- **Normal tests: ticket.** A script on the test machine (never in the app) calls `POST https://api.clerk.com/v1/sign_in_tokens` `{ "user_id": … }` with the development secret and passes only the ticket to the app: an XCUITest launch environment value or an instrumentation argument. A debug-only hook calls `auth.signInWithTicket(ticket)`. Compile the hook out of release builds. Tickets are single use, so mint one per launch.
- **Auth screen tests: real UI.** Email, password, then 424242 on the new-device code. Sign-up: a throwaway `+clerk_test` address and 424242.
- No testing token is needed for native calls on dev (captcha is off there).
- Give the native suites their own pool users. The web suite resets pool rows, and shared letters collide with parallel runs. Never delete A–S; deletion tests use throwaways.
- Lockout is 10 wrong passwords per hour on dev. Test the wrong-password state once, on a throwaway.

### 12.3 The reviewer's account

Both stores need sign-in details that work at any time without a code. Clerk has a setting for this, **App review account** (user → Settings → User permissions, or `"app_review_account": true` in the Backend API). It makes password the only method for that user and skips the new-device code. It needs the Native API on in production.

The account also needs: onboarding finished, a membership without a store purchase, some reviewed games, and a working step-up by password, because Apple often tests deletion. The setting does not bypass the step-up. Prepare a replacement, since a reviewer may really delete it. Prefer a non-member second account for testing the purchase.

## 13. Backend changes

| # | Change | Files |
|---|---|---|
| 1 | Serve the iOS association file as `application/json`, no redirect | new `web/app/.well-known/apple-app-site-association/route.ts`; name the path in the static list of `web/lib/auth/route-classes/p11.ts`, because an unlisted real route is classed `signed_in` and would redirect to sign-in (`route-classes/index.ts:136-138`) |
| 2 | Allow and serve `assetlinks.json` | regex at `web/lib/auth/route-classes/index.ts:41` (add `assetlinks\.json`), `p11.test.ts`, new `web/app/.well-known/assetlinks.json/route.ts`, listed as static like item 1 |
| 3 | Sign-up sources `ios`, `android` | `web/lib/auth/signup-source.ts:7-31`, `packages/analytics/src/events/auth.ts` (source enum) |
| 4 | Lichess native link. (critic) `POST /api/accounts/lichess/exchange`, not start and finish (R8) | `web/app/api/accounts/lichess/exchange/route.ts`, `web/lib/accounts/lichess-oauth.ts`, contracts and registry entries |
| 5 | APNs and FCM tokens | new model and migration in `packages/db/prisma/schema.prisma`; `packages/contracts/src/http/notifications.plain.ts:70` and `notifications.ts`; new `web/app/api/me/push-devices/route.ts` (critic: a separate route, R9; `push-subscriptions` stays for browsers); worker senders |
| 6 | Store purchases | §9.3: `web/lib/billing/providers/{index,types}.ts`, `web/lib/billing/{webhook-apply,entitlement,checkout,refresh,membership-view}.ts`, `membership-actions.server.ts`, `web/lib/cron/tasks/membership-reconcile.ts`, new `web/app/api/billing/iap/{apple,google}/route.ts` and `web/app/api/webhook/{app-store,google-play}/route.ts`, new table |
| 7 | `managedBy` in the membership view and in `/api/me` | `packages/contracts/src/http/billing.ts:183`, `me.ts`, `web/features/membership/*` |
| 8 | Deletion: store subscription branch, Apple token revocation | `web/lib/services/account-deletion.ts:793-821`, `packages/contracts/src/http/account.ts:89` (the body is strict, so the new field must be added there), `web/app/api/me/route.ts:43-85` |
| 9 | `paused` upgrade URL disagrees | `web/lib/api/route.ts:217-219` should answer `/settings/membership` |
| 10 | Minimum app version. (critic) Settled by R10: header `x-rc-client`, 426 `client_upgrade_required`, `clients` in `GET /api/system/notice`; not in `/api/me`. Clerk has its own check, but only for its SDK calls | `01` §11.1 A1 |

**Not needed:** CORS, CSRF, `authorizedParties`, cookie or middleware changes for Bearer calls.

**Clerk dashboard:** production Native API on; both apps registered on both instances; Apple connection on both; dev password minimum 15 → 8; confirm that production's session token has `md`, `ini` and `usn`.

## 14. Owner decisions

1. Sell inside the apps (recommended), or ship without purchases and accept the review risk.
2. Store prices, whether lifetime is sold in the apps, and joining the reduced-commission programmes.
3. Whether a store trial may differ from our "one trial per person" ledger.
4. Bundle ID and package name. They are permanent, and Clerk, Apple, Google, app links and push all depend on them.
5. Apple Developer Program and Google Play Console accounts (cards and identity checks).
6. Turn on the Clerk production Native API and the Apple connection.
7. `account-v3` and `import-v3` on for everyone in production before the first store build.

## 15. Build checklist

- [ ] One API client: Bearer per request, no cookies, envelope and legacy error decoding, one 401 retry with a forced refresh.
- [ ] First call after sign-in is `GET /api/me`; the four 502 and 401 cases of §4 are handled.
- [ ] The new-device code screen exists on password sign-in.
- [ ] Apple and Google shown together on iOS.
- [ ] Every membership state in §8.2 has a preview from fixtures (`web/features/membership/fixtures.ts`).
- [ ] No hard-coded prices in a store build; "Restore Purchases" present.
- [ ] Deletion works end to end with a throwaway user, including step-up.
- [ ] Sign-out leaves no user data on the device; the first launch after a reinstall starts signed out.
