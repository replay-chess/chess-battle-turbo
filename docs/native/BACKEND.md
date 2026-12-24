# The backend for the native apps

State: 25 December 2026, branch `native-apps`, not deployed.

1. [The local server](#1-the-local-server): address, sign-in, what it can and cannot do
2. [New endpoints](#2-new-endpoints)
3. [Old endpoints that changed](#3-old-endpoints-that-changed)
4. [Environment names](#4-environment-names) and what is off without them
5. [Deploy order](#5-deploy-order)
6. [Tests](#6-tests)

More detail: `docs/runbooks/store-billing.md` (purchases), `BACKEND-COMPLIANCE.md` (consent, AI permission, legal texts, reports), `docs/api/openapi.json` (every field).

## 1. The local server

One server for all teams on this Mac. It serves the web app **of this worktree** (production build, about 0.7 GB) with everything the apps need switched on. The database is the Neon `dev` branch, sign-in is the Clerk development instance, live games run on the deployed dev game server.

| From | Address |
|---|---|
| iOS simulator, this Mac | `http://localhost:3100` |
| Android emulator | `http://10.0.2.2:3100`, or `http://localhost:3100` after `adb reverse tcp:3100 tcp:3100` |

```sh
scripts/native/dev-server.sh status     # running? healthy? which build? memory
scripts/native/dev-server.sh start      # detached; refuses to start twice
scripts/native/dev-server.sh logs       # one line per API call, and errors (add "build" for the build log)
scripts/native/dev-server.sh rebuild    # after a change in apps/web or packages/*: the old build serves until the new one is ready
scripts/native/dev-server.sh restart
scripts/native/dev-server.sh stop
```

Do not stop or rebuild it without a reason: the other teams use the same one. It is plain HTTP, so a debug build needs an exception for `localhost` (iOS: `NSAllowsLocalNetworking`; Android: a debug network security config for `localhost` and `10.0.2.2`). Never put that into a release build.

### Sign-in and calls

Send `Authorization: Bearer <Clerk session token>` and `x-rc-client: ios/1.0.0 (1)` or `android/1.0.0 (1)`. No cookies, no `Origin`. A token lives 60 seconds: take a fresh one from the Clerk SDK for each call.

```sh
scripts/native/rig/rig --local api D GET /api/me       # any rig command works with --local
scripts/native/rig/rig ticket D                        # sign-in ticket for a debug build
```

`x-rc-client: ios/0.0.1 (1)` gives 426 `client_upgrade_required` on this server, so you can test the "Update the app" screen.

Check the server after a rebuild, or when something looks wrong:

```sh
scripts/native/rig/rig --local smoke              # every new endpoint and the most used old ones, against their contracts
scripts/native/rig/rig --local live-check O N     # one full live game between two scripted players
```

### What runs where

| | |
|---|---|
| Every API call, page and flag | this server, code of this worktree |
| Live games, matchmaking, clocks | the deployed dev game server, `wss://ws-dev.80-225-200-210.sslip.io` |
| Game analysis, imports, exports, notifications | the deployed dev worker |
| A few calls that need the dev servers' keys | passed on to the deployed dev site with your own token. The answer has the header `x-rc-served-by: dev-site`; all others have `local` |

Passed on: `GET /api/socket-token`, accepting and declining a challenge, joining, leaving, starting and ending a tournament, `POST /api/games/{ref}/complete`, starting and polling a review (`analyse`, `retry`, `legend/compute`, `status`, `review-batch`), `POST /api/train/weakness/recompute`, starting and extending a training session, linking and syncing Chess.com, `GET /api/import/status`, `POST /api/import/{ref}/retry`, `POST /api/me/avatar/upload-url`. The list is `FORWARDED` in `scripts/native/dev-server/front.mjs`. These calls run the code that is deployed on dev, not this branch.

### What this server cannot do

- **Coach answers are canned.** `COACH_LLM_PROVIDER=mock`, the rule of this repo for local runs. Streaming, limits, stop and retry work as in dev. For real answers call the dev site (`rig api` without `--local`).
- **No purchase goes through.** The server accepts only transactions that Apple signed (sandbox or production). A local StoreKit file in Xcode signs with its own certificate, and there is no switch for that: `POST /api/billing/iap/apple` answers 400 `purchase_invalid`. Google Play is not configured: 503 `not_configured`. For screens after a purchase use a member (A to P).
- **Push messages do not arrive.** Registering a device works; the deployed worker has no APNs or FCM keys yet.
- **Changes on one device do not reach a second one at once** when they go through the web server (preferences, profile): the game server refuses this server's key. A reload shows them.
- **Online status of other players stays empty.** The ticket in `GET /api/players/{username}/me` is signed with this server's key, and the dev game server drops tickets it cannot verify: `presence:watch` answers `ok: true` with no states. That is the set-up, not a fault in the app. Check the status dot in fixture mode with the socket script; the full path is proven against the repo's own game server (`apps/ios`, `local-check.mts`). On the deployed dev site it needs the flag `account-v3`.
- **A Lichess link** (`POST /api/accounts/lichess/exchange`) is stored here, but this server cannot wake the import worker. The import starts when the app polls `GET /api/import/status`: that call is passed on to the dev site, which wakes the worker for every import that has waited for more than 30 seconds.
- Links in answers (shares, invitations) point to the dev site, which the app links cover. Associated domains cannot be verified on this server: the Apple team id is a placeholder (`LOCALTEAM0`). Test links with `xcrun simctl openurl` or `adb shell am start`.
- Limits per address (10 lookups a minute and so on) are shared by all callers on this Mac.

## 2. New endpoints

All answers have the usual envelope (`{ data, meta? }` or `{ error }`). "User" is every signed-in person, "member" needs a trial or a membership (402 `membership_required` without one). Rate limits are per person unless the table says otherwise; an endpoint without one has none.

### For the apps

| Endpoint | Who | Limit | What it gives |
|---|---|---|---|
| `GET /api/play/hub` | member | | What the Play screen needs: legend positions, position of the day, ratings, the open game. 404 while the flag `play-hub-v3` is off |
| `GET /api/play/legend/{slug}/resume` | member | | `gameRef` of the unfinished practice game of this position, or `null` |
| `GET /api/review/{ref}/complete` | user (a player of the game; same rule as the review) | | The page after "Finish Review". 409 `analysis_not_done` before the review exists |
| `GET /api/learn/lessons/{slug}` | member | | The whole lesson and the person's progress |
| `GET /api/train/prefs` | member | | The six training settings (`PATCH` writes them, as before) |
| `GET /api/me/profile/overview` | user | | The own profile page, private parts included. 404 `no_username` until there is one |
| `GET /api/me/blocks?cursor=&limit=` | user | 60 a minute | The people this person has blocked |
| `GET /api/accounts/{provider}/preview?username=` | user | 10 a minute, 30 a minute per address | Profile card and newest rated games before linking. `username` is needed for Chess.com only |
| `POST /api/accounts/lichess/exchange` | user | 5 a minute | Finishes the Lichess login that the app started (PKCE): `code`, `codeVerifier`, `redirectUri` (`https://<site>/native/lichess` forms or `tech.playchess.app:/lichess`), `context`. A code that Lichess refuses is a 502 `upstream_unavailable` |
| `POST /api/me/push-devices` | user | 10 an hour | Registers this install for push messages. 400 for an app id the server does not know, 503 `not_configured` while `NATIVE_APP_IDS` is empty |
| `DELETE /api/me/push-devices?deviceId=` | user | 30 an hour | Always 204. Call it before signing out |
| `POST /api/billing/iap/apple` | user | 20 a minute | `signedTransaction` (StoreKit 2 `jwsRepresentation`). Every 2xx means: recorded, finish the transaction |
| `POST /api/billing/iap/google` | user | 20 a minute | `productId`, `purchaseToken`. The server acknowledges the purchase |

`purchase.result` of the two purchase calls: `applied` (it is the membership now), `beside_web` or `beside_store` (valid, but another membership is running: tell the person that they pay twice), `pending`, `not_active`. The refusals are in `docs/runbooks/store-billing.md`, "Answers the apps get".

### Public, without sign-in, cached

| Endpoint | What it gives |
|---|---|
| `GET /api/catalog/legends/{slug}[?v=]` | A legend with lessons, positions and articles |
| `GET /api/catalog/lessons[?v=]` | The learning path and all lessons as rows |
| `GET /api/share/{code}` | A shared review as data. 404 unknown, 410 stopped or expired |
| `GET /api/help[?platform=ios\|android]` | The help center; the billing answers name the right store |
| `GET /api/content/legal/{id}[?audience=app\|web][&platform=ios\|android]` | `terms`, `privacy`, `cookies`, `licenses`, `delete-account` as sections |

`v` is `catalogVersion` from `GET /api/me`: send it, so that a new catalogue is not read from an old cache.

### Pages and files outside `/api`

| Address | What it is |
|---|---|
| `/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json` | Link files. 404 until the ids of section 4 are set. The list of paths is `apps/web/lib/native/association.ts` |
| `/native/lichess` | Where Lichess sends the phone back when the app does not open by itself: a button "Open ReplayChess" |
| `/delete-account` | The page Google asks for |

### Admin and stores

| Endpoint | Who | What it does |
|---|---|---|
| `POST /api/admin/users/{ref}/clear-profile` | admin | Clears a reported name, bio or photo |
| `POST /api/admin/shares/{code}/take-down` | admin | Switches a reported shared position off for everybody. `takenDown: false` when it was off already. In the admin area: Reports, "Take Down" |
| `POST /api/webhook/app-store` | signature of Apple | App Store Server Notifications V2 |
| `POST /api/webhook/google-play` | signed token of Google | Pub/Sub messages about purchases |

Both admin calls write an audit row. An unsigned or forged store message gets 401 and changes nothing.

## 3. Old endpoints that changed

Nothing was removed or renamed. Old web clients keep working: every difference is an extra field, an extra value or an extra answer.

| Endpoint | New |
|---|---|
| `GET /api/me` | `user.storeToken` (give it to the store as `appAccountToken` or `obfuscatedAccountId` with every purchase), `catalogVersion`, `entitlement.managedBy` |
| `GET /api/billing/membership`, `/activation`, `/refresh`, `/api/subscription/*`, `/api/me/deletion-preview` | `managedBy`: who bills. `web`, `app_store`, `google_play` or `null` for nobody; inside `entitlement` it is there only for a store. A store membership can only be changed in that store: the web's cancel, change and pause calls answer 409 |
| `DELETE /api/me` | takes `appleAuthorizationCode`, to end Sign in with Apple |
| `GET` and `PATCH /api/me/preferences` | `sound.haptics`; `ai` (permission for the coach) |
| `GET` and `PUT /api/consent` | `source: "app"` |
| `POST /api/coach/messages` and `/retry` | 403 with `reason: "ai_permission_required"` until the person allows the coach |
| `GET /api/coach/context` | `?view=1`: the position at which the page opens |
| `POST /api/reports` | open to every signed-in person; new kinds `coach_answer` and `shared_position`. Mistakes and puzzles still need a membership (402) |
| `POST /api/contact` | a signed-in app call skips the browser bot check; five messages per person instead |
| `GET /api/me/push-subscriptions` | platforms `ios_app` and `android_app` |
| `GET /api/games/{ref}` | `pairCapped`, `positionSlug`, `ratings` |
| `GET /api/openings/{slug}` | `ref`, `line`, `prose`, `legends` |
| `GET /api/positions`, `/{slug}` | `title`; `articles` |
| `GET /api/review/{ref}` | `share.imageUrl` |
| `GET /api/tournaments/{slug}/me` and the answer to joining | `accessCode`, only for an invite-only arena and only for people who are in it, its host and admins |
| `GET /api/home`, `/api/train/bank`, `/api/train/today` | `serverNow` |
| `GET /api/train/weakness` | `noun` |
| `POST /api/learn/lessons/{slug}/progress` | `from` |
| `GET /api/system/notice` | `clients`: oldest and newest app version, and the store page |

**Every endpoint:** a call with `x-rc-client: ios/x.y.z (build)` below the oldest allowed version gets 426 `client_upgrade_required` with `minVersion` and `storeUrl`. The notice, health, contact, feedback, the push click and `DELETE /api/me/push-devices` still answer. Without the header nothing changes.

## 4. Environment names

Everything is optional. **Without these names the server behaves as before**, except for the changes of `BACKEND-COMPLIANCE.md` (analytics only with consent, new legal texts), which have no switch. All names are in `ops/env/manifest.ts`, the `.env.example` files and `turbo.json`. Where the values come from: `store/owner-steps.md`, step 23.

| Name | Where | Off or empty means |
|---|---|---|
| `NATIVE_APP_IDS` | web | registering for push answers 503 |
| `IOS_APP_ID` | web | no Apple link file (404) |
| `ANDROID_PACKAGE`, `ANDROID_CERT_SHA256` | web | no Google link file (404) |
| `IOS_APP_STORE_ID` | web | no store link in the update notice |
| `NATIVE_IOS_MIN_VERSION`, `NATIVE_IOS_LATEST_VERSION`, `NATIVE_ANDROID_MIN_VERSION`, `NATIVE_ANDROID_LATEST_VERSION` | web | no version check. The Edge Config key `clients` wins over them and needs no deploy |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY` | worker | no push to iPhones. All three or none, or the worker does not start |
| `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` | worker | no push to Android. All three or none |
| `BILLING_STORE_PURCHASES` | web | `on` takes purchases. Off: both purchase calls answer 503, and `storeToken` is missing. **Never switch it off again once somebody has bought** |
| `APP_STORE_*`, `GOOGLE_PLAY_*`, `IAP_SANDBOX_USER_REFS` | web | that store answers 503. List in `docs/runbooks/store-billing.md` |
| `APPLE_SIGNIN_CLIENT_ID`, `_TEAM_ID`, `_KEY_ID`, `_PRIVATE_KEY` | web | deleting an account does not end Sign in with Apple. All four or none |
| `COACH_AI_PERMISSION` | web **and** worker, same value | `native` (default): only app calls need the permission. `everyone`: the website asks too |

`HASH_PEPPER` and `ACCOUNT_DATA_KEYS` exist already and are needed for purchases. The pepper must never change: every `storeToken` comes from it.

### Flags

No new flag. The new endpoints of section 2 look at these old ones and answer 404 while they are off: `account-v3` (push devices, profile overview, blocks), `play-hub-v3` (Play), `learn-v3` (lessons, resuming a legend game) and `import-v3` (account preview, Lichess). Every other screen of the apps needs the flag that its web page needs, so the apps need all launch flags on for everybody. The local server has all flags on. The deployed dev site had `account-v3` and `launch-edge` off when this was written.

## 5. Deploy order

The order matters in two places, marked **must**.

1. **The owner reads the texts** in `BACKEND-COMPLIANCE.md`, section 7. They are live with the deploy.
2. **Migrations** with `prisma migrate deploy`, never another command:
   - `20261225100000_native_push_tokens`: new columns in `push_subscriptions`
   - `20261225110000_store_purchases`: new table. **Must** run before the web: deleting an account reads the table even while purchases are off

   Both only widen the schema, no data is touched. They are on the Neon `dev` branch already, on production not.
3. **Roles**, as the owner of the database: `packages/db/scripts/roles/replay_worker.p14.sql` and `packages/db/scripts/roles/socket.p14.sql`. **Neither has been run on Neon yet, not even on `dev`.** Without them players notice nothing, but the worker and the game server send no analytics about anybody. In production both are part of `packages/db/sql/production/order.json`. Then run `scripts/db/check-grants.ts`.
4. **Worker and game server.** The worker **must** be out before the web: an old worker takes an app's push token for a dead browser and deletes it.
5. **Web.**
6. **The values of section 4**, `BILLING_STORE_PURCHASES=on` last. Then deploy again.
7. **`COACH_AI_PERMISSION=everyone`** on web and worker, before the apps are sent to the stores.

A push to `dev` or `main` deploys web, worker and game server at the same time, so step 4 cannot be kept by git alone. It is still safe, because `NATIVE_APP_IDS` is empty at that moment and no push token can be stored. Set it after the worker runs.

**Going back:** the old web and the old worker run with both migrations. Before an old worker is started again, empty `NATIVE_APP_IDS` and expect the push tokens to be lost; the apps register again at the next start.

## 6. Tests

```sh
pnpm --filter @repo/contracts test          # contracts; "openapi" writes docs/api/openapi.json
pnpm --filter web test:unit                 # needs node apps/web/scripts/build-engine-assets.mjs once
pnpm --filter analysis-worker test
pnpm --filter web-socket test
```

The integration tests (`test:int`) need a throwaway PostgreSQL 17 with all migrations and role files, as in `.github/workflows/ci.yml`. Never point them at Neon.

Two things to know before the first CI run of this branch:

- `apps/web/content/legal/api.test.ts` compares the licence text with `packages/native-engine/LICENSE`, so that package must be committed too.
- `features/coach/hedge.test.ts` and `test/api/coach/bank-explain.int.test.ts` measure real time. On a very busy machine they fail now and then, also with the code from before this branch.
