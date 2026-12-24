# 01 · The HTTP API as a native client sees it

Read against commit `d1837f2e` (branch `native-apps`) on 2026-12-24. Paths: `web/` = `apps/web/`, `CT/` = `packages/contracts/src/http/`. A route `GET /api/x/{y}` lives in `web/app/api/x/[y]/route.ts`. "Live" marks something checked against the dev deployment with a non-browser client.

Contents: 0 Verdicts · 1 Hosts and transport · 2 Envelope · 3 Errors · 4 Pagination · 5 Headers, idempotency, caching · 6 Limits, formats, flags · 7 Endpoints by feature · 8 Coach stream (SSE) · 9 Client policy · 10 Code generation or hand-written models · 11 Backend changes · 12 Risks and owner decisions · 13 What was checked · Appendix A Type dictionary

---

## 0. Verdicts

1. **The API works for native clients as it is.** Send `Authorization: Bearer <Clerk session JWT>`, no cookies, no `Origin`. No mutating route rejects a request because it has no `Origin` header.
2. **One route refuses a non-browser client: `POST /api/contact`** (Vercel BotID). Two more flows cannot work natively as built: Lichess linking (cookie-bound browser redirect) and push registration (Web Push only).
3. **Do not generate models from `openapi.json`.** The Swift generator drops 289 of 291 nullable fields without failing. The Kotlin generator merges union variants into one class that cannot decode. Write `Codable` and `kotlinx.serialization` models by hand from Appendix A (section 10).
4. **`openapi.json` does not mention `Idempotency-Key`**, which 12 consumer endpoints require. Section 5.3 has the list.
5. **Some screens have no JSON at all**: lesson content, legend detail, the Play hub's live game, training settings (section 11).
6. **There is no minimum-app-version gate on HTTP.** Add one before the first store release (change A1).

---

## 1. Hosts and transport

| | dev | production |
|---|---|---|
| Base URL | `https://replay-chess-dev-replaychess007-1069.vercel.app` | **`https://www.playchess.tech`** (`ops/env/manifest.ts:217`) |
| Clerk | development instance | production instance |

- **Use the `www` host.** `https://playchess.tech` answers 307 to `www` (live). An HTTP client that drops `Authorization` on a host change, as it should, then gets 401 on every call.
- HTTPS, HTTP/2, region `iad1` (`web/vercel.json`). Compression: send `Accept-Encoding: br, gzip` (the opening index is 145 KB raw, 27 KB compressed; live).
- Every API answer is JSON except: PGN downloads (`text/x-chess-pgn; charset=utf-8`), the coach stream (`text/event-stream`), 204, 302.
- An unknown `/api/*` path answers an **HTML** 404 page, not the envelope (live). Treat a non-JSON body as code `not_found` for 404, `internal` otherwise.
- API routes are never redirected to sign-in by the middleware; a missing or bad token is a 401 envelope.
- Redirects to follow: 308 on a renamed player (same host), 302 on invoice and export download (other host). **Drop `Authorization` when the host changes.** `URLSession` and OkHttp must not forward it to Polar or R2.

**Rules for the native HTTP client**

| Rule | Why |
|---|---|
| Turn cookie storage off (`httpShouldSetCookies = false`, OkHttp `CookieJar.NO_COOKIES`) | A `__session` cookie switches the CSRF check on and can shadow the Bearer |
| Never send `Origin`, `Referer` or `Sec-Fetch-*` | Not needed; `Origin` can only cause a 403 |
| Send no `Authorization` on routes marked `public` in section 7 | With it the Vercel CDN answers `x-vercel-cache: BYPASS`; without it `HIT` (live). It is slower and costs a function run |
| Never call the old routes: `/api/chess/*`, `/api/matchmaking/*`, `/api/tournament/*` (singular), `/api/user/*`, `/api/analysis`, `/api/position`, `/api/chess-positions`, `/api/legends/{id}`, `/api/legends/search` | Most answer 410 `gone` in production once the launch flags are on; the others stay only for old web pages (`web/lib/launch/legacy-tombstones.ts:22-84`). They do not use the envelope |

### 1.1 Does any mutating route reject a native client?

**CSRF.** The middleware refuses a mutation with 403 `forbidden` "Cross-site request blocked" only when both hold (`web/lib/auth/route-classes/rules.ts:79-88`, called at `web/middleware.ts:186`):

1. the request carries a Clerk session **cookie**, or the path takes anonymous writes (`/api/contact`, `/api/consent`, `/api/feedback`); and
2. `Sec-Fetch-Site` is present and not `same-origin`, or `Origin` is present and is neither the request's origin nor `NEXT_PUBLIC_SITE_URL`.

The code comment states it: "Bearer and cookieless calls are never blocked here" (`rules.ts:60`). `clerkMiddleware` sets no `authorizedParties`, so a token minted by a native SDK is accepted. The k6 scripts already post with Bearer only (`perf/k6/src/scenarios/learn-writes.ts:86`, `coach-sse.ts:122`).

**User agent.** No route looks at `User-Agent`. There is no `isbot` check in `web/app/api` or `web/lib/api`.

**The one refusal.** `POST /api/contact` runs Vercel BotID `checkBotId()` when `VERCEL=1` (`web/lib/support/contact-deps.server.ts:21-26`). BotID needs a browser challenge script, so an app gets 403 `forbidden` "Your message didn't send." (`web/app/api/contact/route.ts:45-47`). Change B1.

**Bad tokens.** An expired or unknown-key JWT is a clean 401 envelope. A string with two dots that is not base64 JSON makes the middleware crash: **500 `text/plain` `MIDDLEWARE_INVOCATION_FAILED`** (live). Only send tokens that come straight from the Clerk SDK.

---

## 2. Envelope

Success (`CT/envelope.ts:26`, `web/lib/api/respond.ts`):

```json
{ "data": <T>, "meta": { "nextCursor": "djEuMS4…", "total": 3149 } }
```

- `data` is always there on 200, 201 and 202. `meta` only on lists. Key order is not fixed (live: `meta` can come first).
- 204 has no body.
- `null` is written out; `undefined` is left out. So **absent and null are both possible** and mean the same to a client, except in a `play` preferences patch, where `null` resets the leaf (`CT/preferences.ts:190`).
- Unknown fields may appear in any response at any time: ignore them.
- **Request bodies are strict** where Appendix A says `strict`: one unknown key is a 400. Leave optional keys out instead of sending `null`, unless the type says `|null`.
- 402 bodies repeat `code` and `upgradeUrl` at top level. Read `data` and `error` only.

---

## 3. Errors

```json
{ "error": { "code": "conflict", "message": "…", "fields": {}, "details": { "reason": "already_started" }, "retryAfterSec": 2, "requestId": "…" } }
```

`fields`, `details`, `retryAfterSec` are optional. `message` is one safe English sentence. All errors are `Cache-Control: private, no-store`. `Retry-After` equals `retryAfterSec` (`respond.ts:50-78`).

### 3.1 Every code

Source `CT/codes.ts:8-43`; default messages `web/lib/api/api-error.ts:11-41`.

| Status | Code | When | Client does |
|---|---|---|---|
| 400 | `invalid_json` | body is not JSON | bug: log it |
| 400 | `validation_failed` | `fields` = path → message (`"a.b"`, `_` for the whole body); `details.issues[] {path, code, message}`; sometimes `details.reason` | show on the field |
| 401 | `unauthorized` | no token, or a bad one | fetch a fresh token, retry once, then sign-in |
| 402 | `subscription_required` | `details.reason`, `details.upgradeUrl` | refetch `/api/me`, open the paywall |
| 402 | `payment_update_required` | plan change or pause while past due | open "update payment" |
| 403 | `forbidden` | `details.reason`: `cooldown`, `profile_private`, `invite_required`, `not_host`, `not_participant`, `self` | by reason |
| 403 | `reverification_required` | delete account; `details.reverification: "strict"` | Clerk step-up, fresh token, retry once |
| 404 | `not_found` | missing, not yours, or **the feature flag is off** | empty state |
| 409 | `conflict` | `details.reason`, 3.2 | by reason |
| 409 | `already_subscribed` | checkout | refresh entitlement |
| 409 | `in_flight` | same Idempotency-Key still running, or one coach answer or export at a time | wait `retryAfterSec` (2 for keys), repeat with the same key |
| 410 | `gone` | `details.reason`: `expired`, `cancelled`, `declined`, `creator_unavailable`, `revoked` | final state |
| 412 | `precondition_failed` | reserved; no consumer route sends it | treat as `conflict` |
| 413 | `payload_too_large` | body over the route's cap (default 16,384 B, `web/lib/api/route.ts:41`) | bug |
| 422 | `idempotency_key_reused` | same key, other body or route | new key |
| 422 | `illegal_position` | FEN not legal | show |
| 422 | `illegal_moves` | moves not legal, or `reason: "claim_mismatch"` | resync |
| 429 | `rate_limited` | `details.bucket`, or `details.reason`: `daily_puzzle_limit`, `session_limit`, `report_limit`, `challenge_daily_limit`, `share_daily_limit`, `export_daily_limit` | countdown from `retryAfterSec`, no toast |
| 429 | `fair_use_limit` | coach quota; `details {resetsAt, scope: day, month, trial or cost}` | quota card |
| 500 | `internal` | | retry reads |
| 502 | `upstream_unavailable` | Chess.com, Lichess, Polar | retry once |
| 503 | `maintenance` | `details {retryAt, notice}` or `{affects, retryAt?}` | banner; section 6.4 |
| 503 | `not_configured` | server missing a key | generic error |
| 503 | `unavailable` | temporary; `reason: "invoice_pending"` on invoices | retry |

Add client-side codes, as the web does (`web/lib/api/errors.ts`): `network`, `timeout`, `offline`, `aborted`, `contract_mismatch`. An unknown server code maps to `internal`; a bare 400 to `validation_failed`; a bare 503 or 504 to `unavailable`.

### 3.2 Reasons

- `subscription_required`: `trial_available`, `trial_used`, `expired`, `payment_failed`, `paused`. `upgradeUrl` is a **web** path: ignore it and route by reason. `trial_available` shows the "required" paywall, the others "ended".
- `validation_failed`: `mode_not_available`, `illegal_position`, `cursor_filter_mismatch`, `new_per_day_above_cap`, `reserved`, `invalid`, `self`, `confirm_mismatch`.
- `conflict` (`CT/codes.ts:69-144`): `already_started`, `already_completed`, `not_bot_game`, `not_finished`, `rev_gap`, `skipped`, `already_running`, `not_failed`, `analysis_not_done`, `not_bankable` (critic: `PATCH /api/review/{ref}/moments/{ply}` on a ply that cannot be banked, `web/lib/train/links.server.ts:117`; it is not in `codes.ts`), `already_ready`, `linked_elsewhere`, `already_linked`, `sync_running`, `plan_required`, `profile_closed`, `session_ended`, `content_version_mismatch`, `drill_not_available`, `own_link`, `live_game`, `already_in_game`, `username_taken`, `in_game`, `last_admin`, `hosting_tournament`, `already_paused`, `paused_recently`, `trial_active`, `not_active`, `same_plan`, `already_cancelling`, `nothing_to_resume`, `ended`, `no_scheduled_change`, `subscription_disabled`, `avatar_missing`, `payment_declined`, `not_retryable`, `tournament_full`, `registration_closed`, `already_joined`, `not_enough_players`, `already_ended`, `fen_taken`, `slug_taken`, `name_taken`, `already_resolved`, `lifetime_member`, `renewal_unconfirmed`. `already_started` and `already_in_game` carry `details.gameRef`.

Keep every reason a **string with known constants**, never a closed enum.

### 3.3 Order of checks

route.ts runs: gate and maintenance (404, 503) → 401 → 402 → 403 admin → flag 404 → 429 → 413 → 400 → owner 404 → 304 → handler. So a signed-out request never learns that its body was wrong, and a rate-limited one is not validated. A request that fails validation still uses up the limit.

---

## 4. Pagination

Cursors are opaque (`^[A-Za-z0-9_-]+$`, up to 256): never parse, build or keep them across launches. Pass `cursor=<meta.nextCursor>` with the same filters; `nextCursor: null` ends the list. A bad cursor is 400 with `fields.cursor`: restart from page 1. `limit` defaults to 20, max 50, unless section 7 says otherwise. `meta.total` comes only on page 1 or with `limit=0`.

| Endpoint | Difference |
|---|---|
| `GET /api/me/games` | page 30. `meta` is `GamesPageMeta`: `filteredTotal`, `counts {all, replay, chesscom, lichess}`, `selected` (only with `sel=`). No `total` (`web/app/api/me/games/route.ts:33-36`) |
| `GET /api/positions` | `meta` adds `themes [{key, count}]` and optional `hint` |
| `GET /api/openings` | page 48; cursor tied to the catalogue version |
| `GET /api/train/bank` | page 1 `BankPage`, later pages `{ rows }`; `meta.complete` |
| `GET /api/tournaments` | `data = { items, counts? }`, cursor still in `meta.nextCursor` |
| `GET /api/tournaments/{slug}/standings` | `after` = last rank; `data {rows, total, version}`, no cursor |
| `GET /api/coach/threads/{ref}/messages` | parameter `before`; `nextCursor` inside `data`; default 20, max 30 |

---

## 5. Headers, idempotency, caching

### 5.1 Request headers

| Header | Send | Notes |
|---|---|---|
| `Authorization: Bearer <jwt>` | every non-public route | Clerk tokens live about 60 s: ask the SDK per request |
| `Accept: application/json` | always; `text/event-stream` for the coach | never `text/html`: Clerk then tries a browser handshake |
| `Content-Type: application/json` | with a body | the server parses JSON whatever the type |
| `Idempotency-Key` | 5.3 | UUID **v4** |
| `x-request-id` | optional | `^[A-Za-z0-9._:-]{8,128}$`; it is echoed and becomes `requestId` and the Sentry tag (`web/lib/api/request-id.ts`). Send one per attempt |
| `If-None-Match` | ETag routes | weak form accepted (live) |
| `x-rc-client: ios/1.2.0 (123)` | always, from the first build | new; nothing reads it until change A1. The web's `x-rc-build` is not read by any HTTP route |

`x-rc-attempt: 2` marks a hedged second attempt (section 9). Never send `x-rc-fault*`, `x-rc-now`, `x-e2e-token`: test hooks.

### 5.2 Response headers

`x-request-id` (missing on 200 and 304 of public cached routes), `Retry-After`, `ETag`, `Idempotent-Replayed: true`, `Date`. `Server-Timing` only outside production.

### 5.3 Idempotency keys

**Required** (missing or malformed: 400 `fields["Idempotency-Key"]`): `POST /api/games`, `/api/challenges`, `/api/shared-positions`, `/api/checkout`, `/api/accounts/chesscom`, `/api/train/sessions`, `/api/reports`, `/api/me/games/review-batch`, `/api/subscription/change-plan`, `/api/subscription/pause`, `/api/subscription/payment-method`, `/api/contact`. **Optional**: `POST /api/review/{ref}/share`.

Server (`web/lib/api/idempotency.ts`):

| Case | Answer |
|---|---|
| first use | runs |
| repeat after success | same status and body + `Idempotent-Replayed: true`. If the resource has since closed (a finished game), it runs again |
| repeat while running (under 60 s) | 409 `in_flight`, `retryAfterSec: 2` |
| same key, other body or route | 422 `idempotency_key_reused` |
| first answer was 4xx | the same 4xx again, `details.replayed: true` |
| first answer was 5xx | key is free again |
| after 24 h | forgotten |

Client (`web/lib/api/intent-key.ts`): make one key per user press, keep it across network retries of that press, throw it away on **any** final answer, 4xx included. Otherwise a corrected retry replays the old error.

**Idempotent by body instead** (safe to resend unchanged): coach `clientId`; training `clientAttemptId`; opening drill `clientAttemptId`; lesson `runId` + `seq`; game checkpoint and complete `rev`.

### 5.4 Caching

| Tier | `Cache-Control` | Meaning for the app |
|---|---|---|
| `public-static` | `public, max-age=0, must-revalidate` + ETag | revalidate; a 304 comes from the CDN |
| `public-immutable` | `public, max-age=31536000, immutable` + ETag | catalogue routes when `?v=` equals the current version |
| `public-short` | `public, max-age=0`, no ETag | CDN 15 s |
| `private-etag` | `private, no-cache` + ETag | revalidate each time |
| `no-store` | `private, no-store` | never write to disk by HTTP cache |
| `sse` | `no-cache, no-transform` | stream |

- **Clear the HTTP cache on sign-out and on every account switch.** Two ETags do not name the user. The games list is `"g<gamesVersion>-<hash of filters>"` (`web/lib/services/analysis/archive.ts:120-130`) and preferences is `"<prefsVersion>"` (`web/app/api/me/preferences/route.ts:42`); both versions are small per-user counters. If user B signs in on a phone that still caches user A's list, the server can answer 304 and the app shows **A's games to B**. Safer: `urlCache = nil` / no OkHttp cache for authenticated calls, and an own store keyed by `user.ref`.
- The catalogue version for `?v=` is not in any JSON answer (the web gets it as a page prop). Leave `v` out and rely on ETags, or take change B8.

---

## 6. Limits, formats, flags

### 6.1 Rate limits

Fixed windows in Postgres (`web/lib/rate-limit-db.ts`), written `limit/seconds` in section 7. `user` is the Clerk user id, `ip` the first hop of `x-forwarded-for`. The limiter fails open. Two limits sit in the Vercel firewall, by IP: 60 per minute on `/api/search` and on `/api/return-target`. Phones behind one carrier address share IP limits.

Coach (`CT/../limits.ts`): burst 5 per 60 s; members 30 a day and 150 a month; trial 10 a day and 40 in total; "low" from 5 left; question up to 500 characters. Read the numbers from `CoachQuota`, do not hard-code them.

### 6.2 Formats

| Kind | Format |
|---|---|
| Instants in HTTP DTOs | RFC 3339 UTC with `Z`, fraction optional. `ISO8601DateFormatter` needs two formatters (with and without `.withFractionalSeconds`); Kotlin `Instant.parse` takes both |
| **Exception: game state** | `GameSnapshot` and `GameState` use epoch **milliseconds** (integers): `serverNow`, `updatedAt`, `staleAt`, `clocks.at`, `deadlineAt`, `endsAt`, `endedAt`, `expiresAt`, `graceEndsAt`, `frozen.since`. Also `tournaments.get` and `tournaments.invite` `serverNow`, and `topBoardHint.clocks.at` |
| **Exception: socket token** | `expiresAt` in unix **seconds** |
| Day keys | `YYYY-MM-DD` in the member's training zone |
| Durations | the unit is in the name: `…Ms`, `…Sec`, `…Seconds`, `durationMinutes` |
| Money | integer cents, USD: `priceCents`, `amountCents` |
| Percent | 0..100. `winBefore` and `winAfter` are decimals |
| Refs | cuid `^c[a-z0-9]{20,31}$`: strings. No database id is ever sent |
| Codes | challenge codes upper-case Crockford, 8 characters; share codes the same alphabet in **lower case** |
| Moves | UCI, lower-case promotion (`e7e8q`); `moves` is one space-separated string; `san` lists too |
| FEN | the two counters may be missing (`FenLoose`) |
| Integers | all fit 32 bits except epoch ms: use `Int64` / `Long` |

Labels such as `whenLabel`, `playedAtLabel` and `dueLabel` are finished English text in the **stored** time zone. The server learns the zone only from `timeZone` in `PATCH /api/me/onboarding`, `PATCH /api/train/prefs` and `PATCH /api/accounts/{provider}`. Compare `me.user.timeZone` with the device at launch and offer the change.

### 6.3 Web paths inside answers

These fields hold web paths (`/review/…`, `/train/bank/session?…`). Send them through the app's deep-link router, with the web page as the fallback:

`LegendCompareDTO.practice.href`, `PracticeContextDTO.backHref`, `PracticeContextDTO.compareHref`, `TrainToday.plan.cta.href`, `TrainToday.allTraining.weakness.href`, `TrainToday.keepGoing.href`, `SessionSummary.next.puzzles.href`, `PlayerPublic.overview.strengths.href`, `PlayerViewer.h2h.last.href`, `HomeStartHere.href`, `LegendSummaryDTO.compareHref`, `LegendSummaryDTO.replayHref`, `ReviewGame.legend.compareHref`, `PlanStep.href`, `LessonCard.href`, `WeekPlanRow.href`, `MilestoneItem.href`, `SearchResult.href`.

### 6.4 Flags and maintenance

- `GET /api/me` → `data.flags` is a map of name → bool. The ones a consumer app reads: `game-v3`, `live-protocol-v2`, `review-v3`, `review-share`, `import-v3`, `onboarding-v3`, `train`, `home`, `weakness`, `bank-remove`, `coach`, `coach-feedback`, `coach-voice`, `coach-legend-chip`, `learn-v3`, `play-hub-v3`, `online-legend-pool`, `account-v3`, `tournaments-v3`, `public-v3`, `consent` (`web/lib/flags/registry/*.ts`). A missing key means off.
- Most defaults are **off in code** and PostHog turns them on. If PostHog fails on the server, routes behind a flag answer 404. So a 404 on a whole feature right after launch means "refetch `/api/me`", not "deleted".
- Maintenance areas: `import` (`/api/accounts`, `/api/import`), `online` (challenges, tournament join and start), `coach` (`/api/coach`), or `all` (`web/lib/api/maintenance.ts:38-55`). Always open: health, system notice, contact, feedback, consent, search, return-target.

---

## 7. Endpoints by feature

How to read the tables. **Auth**: `public` = send no token; `optional` = token if there is one; `user` = signed in; `user+m` = signed in, and the handler itself answers 402 to a non-member; `member` = active membership, else 402; `owner` = signed in and yours, else 404. **Success**: status, then the type of `data` (Appendix A). **Codes** lists what the route adds; every route can also answer `internal`, `unavailable` and `maintenance`; signed-in ones 401; `member` ones 402; those with a body 400 and 413; those with a limit 429. Source lines are in `CT/registry/`. `=x` after a parameter is its default.

Left out on purpose: admin, internal, cron, webhook, dev and legacy routes, plus `/api/session/clear` (browser cache only) and `/api/email/unsubscribe` (mail clients).

### 7.1 Session and app status

Call order at launch: `system.notice` and `me.get`; then `socket-token.get` before each socket connection.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/me`<br>me.get · me.ts:7 | user | — | 200 MeData | upstream_unavailable; private-etag | The boot call: user, entitlement, flags, badges, onboarding, linked accounts, import. Creates the user row on the first call of a new Clerk user. |
| `PATCH /api/me/onboarding`<br>me.onboarding · onboarding.ts:14 | user | body: PatchOnboardingBody<br>≤2048 B | 200 PatchOnboardingData | conflict; 60/60s per user (onboarding); no-store | The step never moves backwards. `complete: true` needs entitlement in the DB, else 409 `plan_required`. Also the first writer of the user's time zone: always send `timeZone` (IANA). Sets an `rc_onb` cookie: ignore it. |
| `GET /api/health`<br>health.get · system.ts:7 | public | query: deep?: "1" | 200 HealthData | unavailable; 6/60s per ip (health-deep); no-store | `deep=1` also pings the DB (that is the only limited form). Use the plain form as the reachability probe. |
| `GET /api/system/notice`<br>system.notice · system-notice.ts:13 | public | — | 200 NoticeResponse | public-static | Current maintenance notice or null. CDN 30 s. Public, no auth needed: call at launch and when any 503 `maintenance` arrives. |
| `GET /api/socket-token`<br>socket-token.get · realtime.ts:7 | user | — | 200 SocketTokenData | not_configured; no-store | Token for the socket.io `auth` handshake. `expiresAt` is unix **seconds**. The body repeats `token` and `expiresAt` at top level (legacy mirror): read `data`. 503 `not_configured` if the server has no signing key. |
| `GET /api/return-target`<br>returnTarget.get · return-target.ts:12 | public | query: path: str 1..512 | 200 ReturnTarget | public-static | Web sign-in helper: label and board for a return path; 204 (no body) when the path is unknown or unsafe. A native app can use it to preview a deep link. |

### 7.2 Linked accounts and import

Flag `import-v3`.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/accounts`<br>accounts.list · accounts.ts:33 | user | — | 200 AccountsData | maintenance; private-etag | Both providers' links with their newest run. |
| `POST /api/accounts/chesscom/lookup`<br>accounts.chesscom.lookup · accounts.ts:45 | user | body: LookupBody<br>≤1024 B | 200 LookupData | not_found, conflict, upstream_unavailable, maintenance; 10/60s per user (lookup), 30/60s per ip (lookup-ip); no-store | Checks that a username exists before linking. Cached 600 s on the server, `not_found` included. |
| `POST /api/accounts/chesscom`<br>accounts.chesscom.link · accounts.ts:60 | user | body: LinkChessComBody<br>≤1024 B | 201 LinkData | not_found, conflict, upstream_unavailable, idempotency_key_reused, maintenance; 5/60s per user (link); no-store | **Idempotency-Key required.** 201 new link, 200 when the same account is already linked. 409 `linked_elsewhere` / `already_linked`. |
| `GET /api/accounts/lichess/start`<br>accounts.lichess.start · accounts.ts:76 | optional | query: returnTo?: "/onboarding/link"\|"/settings/connected"="/settings/connected" | 302 | 5/60s per user (link); no-store | 302 browser flow bound to a cookie. **Not usable from a native app today** (section 11, change B2). |
| `GET /api/accounts/lichess/callback`<br>accounts.lichess.callback · accounts.ts:91 | optional | query: { code: str 1..512; state: str 16..128 } \| { error: str≤64; state?: str≤128; error_description?: str≤300 } \| {  } | 302 | no-store | 302 back to `returnTo?lichess=linked` or `denied` or `error&reason=state\|upstream\|linked_elsewhere\|already_linked\|rate_limited`. |
| `POST /api/accounts/{provider}/sync`<br>accounts.sync · accounts.ts:104 | member | path: provider: ProviderSlug<br>body: SyncBody<br>≤1024 B | 202 SyncData | conflict, rate_limited, maintenance; no-store | 202 with the queued run. 409 `sync_running`; 429 from the limit or while `nextAllowedSyncAt` is in the future. |
| `PATCH /api/accounts/{provider}`<br>accounts.update · accounts.ts:120 | user | path: provider: ProviderSlug<br>body: PatchAccountBody<br>≤1024 B | 200 LinkedAccountView | maintenance; 30/60s per user (settings); no-store | Daily auto-import switch. Send `timeZone` when the device zone differs from `me.user.timeZone`. |
| `DELETE /api/accounts/{provider}`<br>accounts.unlink · accounts.ts:136 | user | path: provider: ProviderSlug<br>query: deleteGames?: "0"\|"1"="0" | 200 UnlinkData | maintenance; 5/60s per user (link); no-store | `deleteGames=1` also queues deletion of that provider's imported games. |
| `GET /api/import/status`<br>import.status · import.ts:12 | user | — | 200 ImportStatusData | maintenance; private-etag | Read-only status of the newest runs and the first review. Poll only when the socket is down: 5 s, then 3 s x10, then every 10 s; stop after 10 min (lib/realtime/fallback-interval.ts:20). |
| `POST /api/import/{ref}/retry`<br>import.retry · import.ts:25 | member | path: ref: Ref<br>body: RetryImportBody<br>≤1024 B | 202 RetryImportData | conflict, rate_limited, maintenance; no-store | A FAILED run goes back to QUEUED. 409 `not_failed` / `sync_running`. |

### 7.3 Home

Flag `home`.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/home`<br>home.get · home.ts:12 | member | — | 200 HomeData | no-store | The whole landing screen in one call. |
| `GET /api/me/badges`<br>me.badges · home.ts:23 | member | — | 200 Badges | no-store | Mistake Bank due count and the Train dot; the same shape is inside `GET /api/me` as `badges`. |

### 7.4 Play: bot games, invites, shared positions, preferences

Online, friend and tournament games are played over the socket, not HTTP; HTTP gives the snapshot. Flags `game-v3`, `play-hub-v3`.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `POST /api/games`<br>games.create · games.ts:17 | member | body: GameCreateBody<br>≤4096 B | 201 GameCreateResponse | not_found, in_flight, illegal_position, idempotency_key_reused; 20/600s per user (create-game); no-store | **Idempotency-Key required.** Creates a bot game (`mode` BOT or LEGEND_BOT). Bot moves are computed **on the client**; the server stores checkpoints and adjudicates the end. 422 `illegal_position` for a bad start. |
| `GET /api/games/{ref}`<br>games.detail · games.ts:37 | user+m | path: ref: Ref | 200 GameDetailResponse | subscription_required; private-etag | Role-aware snapshot (player or spectator). A lapsed member may still load an IN_PROGRESS game they play; otherwise 402. Live games answer `no-store`; finished ones carry an ETag. |
| `POST /api/games/{ref}/checkpoint`<br>games.checkpoint · games.ts:50 | user | path: ref: Ref<br>body: CheckpointBody<br>≤8192 B | 204 | forbidden, conflict, illegal_moves; 60/60s per user (bot-checkpoint); no-store | Bot-game journal, `rev` strictly increasing. 409 `rev_gap` / `already_completed`. Not blocked when membership lapses. |
| `POST /api/games/{ref}/complete`<br>games.complete · games.ts:66 | user | path: ref: Ref<br>body: CompleteBody<br>≤16384 B | 200 CompleteResponse | forbidden, conflict, illegal_moves; no-store | The server adjudicates the claimed result. 409 `rev_gap` / `already_completed`; 422 `illegal_moves` with `reason: "claim_mismatch"`. Safe to repeat. |
| `GET /api/games/{ref}/pgn`<br>games.pgn · games.ts:81 | member | path: ref: Ref | 200 raw bytes | conflict; no-store | `text/x-chess-pgn; charset=utf-8`, attachment `replaychess-<ref>.pgn`. 409 `not_finished` while live. |
| `POST /api/challenges`<br>challenges.create · play.ts:42 | member | body: ChallengeCreateBody<br>≤1024 B | 201 ChallengeCreateData | not_found, conflict, illegal_position, idempotency_key_reused, in_flight; 10/60s per user (challenge-create); no-store | **Idempotency-Key required.** Open link, any opponent. The 6th open link cancels the oldest. 409 `already_in_game` + `gameRef`; 429 `challenge_daily_limit` (50 per 24 h). |
| `GET /api/challenges/{code}`<br>challenges.get · play.ts:59 | public | path: code: ChallengeCode | 200 ChallengePublic | public-static | Public card for the invite screen; expiry is derived on read. Compare `creator.ref` with the viewer to know `isOwn`. |
| `POST /api/challenges/{code}/accept`<br>challenges.accept · play.ts:76 | member | path: code: ChallengeCode<br>≤256 B | 200 ChallengeAcceptData | conflict, gone; 10/60s per user (challenge-accept); no-store | Repeat by the same user: 200, same `gameRef`. 409 `already_started` (+`gameRef`), `own_link`, `already_in_game` (+`gameRef`); 410 `expired`, `cancelled`, `declined`, `creator_unavailable`. |
| `POST /api/challenges/{code}/decline`<br>challenges.decline · play.ts:91 | user | path: code: ChallengeCode<br>≤256 B | 204 | conflict, gone; 30/60s per user (play-write); no-store | Needs a session only. A repeat is 204. |
| `DELETE /api/challenges/{code}`<br>challenges.cancel · play.ts:109 | user | path: code: ChallengeCode | 204 | forbidden, conflict; 30/60s per user (play-write); no-store | Creator only (403 `forbidden` otherwise). 409 `already_started` + `gameRef`. |
| `POST /api/shared-positions`<br>shared-positions.create · play.ts:126 | member | body: SharePositionCreateBody<br>≤2048 B | 201 SharePositionCreateData | forbidden, not_found, conflict, illegal_position, idempotency_key_reused, in_flight; 5/60s per user (share-burst); no-store | **Idempotency-Key required.** One source: practice slug, raw FEN, or own finished game + ply. 409 `live_game`; 422 `illegal_position`; 429 `share_daily_limit` (20 per 24 h). |
| `GET /api/shared-positions/{code}`<br>shared-positions.get · play.ts:142 | public | path: code: ShareCode | 200 SharePublic | gone; public-static | 404 unknown; 410 `revoked`. |
| `DELETE /api/shared-positions/{code}`<br>shared-positions.revoke · play.ts:156 | user | path: code: ShareCode | 204 | forbidden; 30/60s per user (play-write); no-store | Owner only (403). A repeat is 204. |
| `GET /api/me/preferences`<br>me.preferences.get · play.ts:170 | user | — | 200 PrefsData | private-etag | Zod defaults when the user has no row yet. ETag is only the version number: see 5.4. |
| `PATCH /api/me/preferences`<br>me.preferences.update · play.ts:181 | user | body: PrefsPatchBody<br>≤4096 B | 200 PrefsData | 120/60s per user (prefs); no-store | `{ baseVersion, patch }`: deep merge per leaf, last write wins (never 412). Send only changed leaves. Unknown keys are dropped silently. |

### 7.5 Games archive, review, share, practice

Flag `review-v3`.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/me/games`<br>me.games · archive.ts:15 | user+m | query: q?: str≤40; result?: str≤40; tc?: str≤60; moments?: str; cursor?: CursorParam; limit?: int 0..30=30; source?: GameSourceWire; src?: str /^(replay\|chesscom\|lichess)(,(replay\|chesscom\|lichess))*$/≤30; legend?: str; tournament?: slug≤80; sel?: str /^[a-z0-9]{1,64}$/ | 200 GamesListResponse | subscription_required; private-etag | The archive (Replay, Chess.com, Lichess). 30 per page. `limit=0` returns only `meta.filteredTotal` and `meta.counts` (the "Show N Games" button). See 4 for the extra meta keys. |
| `POST /api/me/games/review-batch`<br>me.games.reviewBatch · account.ts:449 | member | body: ReviewBatchBody<br>≤4096 B | 200 ReviewBatchData | idempotency_key_reused; 10/3600s per user (review-batch); no-store | **Idempotency-Key required.** Queues analysis for up to the listed games in one call. |
| `GET /api/me/games/export.pgn`<br>me.games.exportPgn · account.ts:464 | member | query: refs?: str≤16500; all?: "1" | 200 raw bytes | 20/3600s per user (export-pgn); no-store | PGN stream. `refs` up to 500, or `all=1` capped at 2,000 games. |
| `GET /api/review/{ref}`<br>review.get · review.ts:49 | user+m | path: ref: Ref | 200 ReviewDTO | subscription_required; private-etag | Full review payload. `analysis`/`review` are null until `status` is `done`. |
| `GET /api/review/{ref}/status`<br>review.status · review.ts:63 | user+m | path: ref: Ref | 200 ReviewStatusDTO | subscription_required; private-etag | Small status shape. Poll only when the socket is down: 2, 4, 8, 15 s, then every 15 s; stop after 180 s (plain.ts:14-16). |
| `POST /api/review/{ref}/analyse`<br>review.analyse · review.ts:77 | member | path: ref: Ref<br>body: AnalyseBody<br>≤1024 B | 202 AnalyseResponse | conflict, gone; 10/60s per user (review-analyse); no-store | 202 queued. 409 `skipped` (under the minimum length, aborted or unfinished: final) or `already_running`; 410 when attempts are used up. |
| `POST /api/review/{ref}/retry`<br>review.retry · review.ts:94 | member | path: ref: Ref<br>body: RetryBody<br>≤1024 B | 202 RetryResponse | conflict, gone; 10/60s per user (review-analyse); no-store | 409 `not_failed`; 410 when attempts are used up. |
| `PATCH /api/review/{ref}/progress`<br>review.progress · review.ts:111 | member | path: ref: Ref<br>body: ProgressBody<br>≤8192 B | 204 | conflict; 120/60s per user (review-write); no-store | Walkthrough position, merged monotonically on the server. Fire and forget, also when leaving the screen. |
| `PATCH /api/review/{ref}/moments/{ply}`<br>review.moment · review.ts:127 | member | path: ref: Ref; ply: int 0..1200<br>body: MomentBankBody<br>≤1024 B | 200 MomentBankResponse | conflict; 120/60s per user (review-write); no-store | Put a key moment in or out of the Mistake Bank (set semantics). 409 `analysis_not_done`. |
| `POST /api/review/{ref}/complete`<br>review.complete · review.ts:143 | member | path: ref: Ref<br>body: RetryBody<br>≤1024 B | 200 CompleteOut | conflict; 120/60s per user (review-write); no-store | Finish Review. A repeat returns the same body. |
| `GET /api/review/{ref}/pgn`<br>review.pgn · review.ts:159 | user+m | path: ref: Ref | 200 raw bytes | subscription_required, conflict; no-store | Annotated PGN, attachment, `text/x-chess-pgn`. |
| `GET /api/review/{ref}/legend`<br>review.legend · review.ts:173 | user+m | path: ref: Ref<br>query: include?: "explanation" | 200 LegendCompareDTO | subscription_required; private-etag | Your line against the legend's line. Never queues work by itself. |
| `POST /api/review/{ref}/legend/compute`<br>review.legend.compute · review.ts:188 | member | path: ref: Ref<br>body: LegendComputeBody<br>≤1024 B | 202 LegendComputeResponse | conflict, gone; 10/60s per user (review-analyse); no-store | Queues the comparison; at most 3 attempts, then 410. 409 `already_ready`. |
| `POST /api/review/{ref}/share`<br>share.create · share.ts:22 | member | path: ref: Ref<br>body: ShareCreateBody<br>≤1024 B | 201 ShareDTO | conflict, idempotency_key_reused, in_flight; 5/60s per user (share-create); no-store | **Idempotency-Key optional.** 201 new link, 200 when an identical live link exists. 429 `share_daily_limit` (20 per day). |
| `PATCH /api/share/{code}`<br>share.update · share.ts:43 | user | path: code: ShareCode<br>body: ShareUpdateBody<br>≤1024 B | 200 ShareDTO | gone; 10/60s per user (share-edit); no-store | Show or hide the username. Works for an owner whose membership lapsed. 410 `revoked`. |
| `DELETE /api/share/{code}`<br>share.revoke · share.ts:59 | user | path: code: ShareCode | 204 | 10/60s per user (share-edit); no-store | A repeat is 204. |
| `GET /api/practice/context`<br>practice.context · practice.ts:11 | member | query: game?: Ref; ply?: int 0..1200; position?: Ref; fen?: FenLoose | 200 PracticeContextDTO | not_found; private-etag | Everything the practice screen needs for one game ply or one position. |

### 7.6 Train

Flags `train`, `weakness`.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/train/today`<br>train.today · train.ts:54 | member | — | 200 TrainToday | no-store | The Train hub. Creates today's plan on the first call of the day. |
| `GET /api/train/bank`<br>train.bank · train.ts:69 | member | query: view?: "due"\|"all"="all"; theme?: ThemeKey; phase?: PhaseW; source?: BankSourceW; cursor?: CursorParam; limit?: int 1..50=50 | 200 BankPage \| BankNextPage | no-store | First request: `BankPage` + `meta {nextCursor, complete}`. With `cursor`: only `{ rows }` + `meta {nextCursor}`. A cursor made for other filters: 400, reason `cursor_filter_mismatch`. |
| `GET /api/train/themes`<br>train.themes · train.ts:81 | member | — | 200 ThemesResult | no-store | Theme picker options (also embedded in a puzzle session). |
| `POST /api/train/sessions`<br>train.sessions.create · train.ts:95 | member | body: SessionCreate<br>≤16384 B | 201 SessionPayload | not_found, idempotency_key_reused, rate_limited, upstream_unavailable; 20/60s per user (train-session-burst); no-store | **Idempotency-Key required.** 201 new; 200 when an active session of the same kind and filter younger than 2 h is reused, or on a replayed key. 429 `session_limit` (30 per hour) or `daily_puzzle_limit`. |
| `GET /api/train/sessions/{ref}`<br>train.sessions.get · train.ts:111 | member | path: ref: Ref<br>query: include?: "items"\|"summary"="items" | 200 SessionGetResult | no-store | `include=items` (default) returns SessionPayload; `include=summary` returns SessionSummary. The body has no tag: decode by the parameter you sent. |
| `POST /api/train/sessions/{ref}/extend`<br>train.sessions.extend · train.ts:124 | member | path: ref: Ref<br>body: ExtendBody<br>≤4096 B | 200 ExtendResult | conflict, upstream_unavailable; 120/60s per user (train-write); no-store | Appends 10 puzzles. A repeat with the same `after` returns the same items. 409 `session_ended`. |
| `POST /api/train/sessions/{ref}/end`<br>train.sessions.end · train.ts:140 | member | path: ref: Ref<br>body: EndBody<br>≤1024 B | 200 SessionSummary | no-store | Returns the summary. A repeat returns the same one. |
| `POST /api/train/attempts`<br>train.attempts · train.ts:157 | member | body: AttemptsBody<br>≤65536 B | 200 AttemptsResult | 120/60s per user (train-write); no-store | Batch 1..50. Each result has its own `status`; HTTP is 200 even when items are `conflict` or `rejected`. Idempotent by `clientAttemptId`: queue offline and resend. A 402 rejects the whole batch. |
| `POST /api/train/cards/{ref}/skip`<br>train.cards.skip · train.ts:171 | member | path: ref: ItemKey<br>body: SkipBody<br>≤1024 B | 200 SkipResult | 120/60s per user (train-write); no-store | Hides the card until tomorrow's release. |
| `DELETE /api/train/cards/{ref}`<br>train.cards.remove · train.ts:186 | member | path: ref: ItemKey | 204 | 120/60s per user (train-write); no-store | Deletes the card and hides the mistake. A repeat is 204. |
| `PATCH /api/train/prefs`<br>train.prefs · train.ts:199 | member | body: TrainPrefsPatch<br>≤1024 B | 200 TrainPrefs | 120/60s per user (train-write); no-store | `newPerDay` above `bankDailyCap`: 400, reason `new_per_day_above_cap`. |
| `GET /api/train/weakness`<br>train.weakness.get · train.ts:218 | member | — | 200 WeaknessPayload | not_found; private-etag | Latest profile and progress. 404 when the `weakness` flag is off. Fallback poll while `status="computing"` or `updating` is set: 5 s, then 3 s x20, then 10 s; stop after 15 min (lib/api/queries/weakness.ts:33). |
| `POST /api/train/weakness/recompute`<br>train.weakness.recompute · train.ts:235 | member | body: RecomputeBody<br>≤1024 B | 202 RecomputeResponse | validation_failed, rate_limited, not_found, payload_too_large; 5/60s per user (weakness-recompute-burst); no-store | 1 per 600 s per member; the 429 carries `retryAfterSec`. |
| `POST /api/train/weakness/seen`<br>train.weakness.seen · train.ts:251 | member | body: SeenBody<br>≤256 B | 204 | validation_failed, not_found; 120/60s per user (train-write); no-store | Clears the Train dot. |

### 7.7 AI coach

Flag `coach` (404 when off).

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/coach/context`<br>coach.context · coach.ts:51 | member | query: scope?: CoachScope="game"; gameRef?: Ref; ply?: int 0..1000; explain?: "0"\|"1" | 200 CoachContext | not_found; no-store | First thread page, quota, game and analysis state. `ply` adds `plyView`. |
| `GET /api/coach/threads/{ref}/messages`<br>coach.threads.messages · coach.ts:64 | member | path: ref: Ref<br>query: before?: CursorParam; limit?: int 1..30=20 | 200 CoachThreadPage | no-store | Older messages. Cursor parameter is `before`; `nextCursor` is inside `data`; items run oldest to newest. |
| `POST /api/coach/messages`<br>coach.messages.create · coach.ts:82 | member | body: CoachAsk<br>≤32768 B | 200 CoachStreamEvent | not_found, conflict, in_flight, illegal_moves, fair_use_limit, unavailable; 5/60s per user (coach-burst); sse | SSE, section 8. Idempotent by `clientId` in the body, no Idempotency-Key. |
| `POST /api/coach/messages/{ref}/retry`<br>coach.messages.retry · coach.ts:101 | member | path: ref: Ref<br>body: CoachRetryBody<br>≤1024 B | 200 CoachStreamEvent | conflict, in_flight, fair_use_limit, unavailable; 5/60s per user (coach-burst); sse | SSE. Body `{}`. Regenerates in place (same coachMessageRef). 409 `already_completed`, `not_retryable`, `in_flight`. |
| `GET /api/coach/messages/{ref}`<br>coach.messages.get · coach.ts:117 | member | path: ref: Ref | 200 CoachMessageView | no-store | Recovery after a dropped stream. |
| `POST /api/coach/messages/{ref}/stop`<br>coach.messages.stop · coach.ts:178 | owner | path: ref: Ref \| UUID<br>≤256 B | 204 | 20/60s per user (coach-stop); no-store | Empty body. `ref` = coach message ref, or the ask's `clientId` before `meta` arrived. No-op when not streaming. |
| `POST /api/coach/messages/{ref}/feedback`<br>coach.messages.feedback · coach.ts:148 | member | path: ref: Ref<br>body: CoachFeedback<br>≤1024 B | 204 | 10/60s per user (coach-feedback); no-store | Thumbs, last write wins. |
| `POST /api/coach/hint`<br>coach.hint · coach.ts:133 | member | body: CoachHint<br>≤1024 B | 200 CoachHintResponse | illegal_position, illegal_moves; 30/60s per user (coach-hint); no-store | Hint wording for practice and training. 422 `illegal_position` / `illegal_moves`. |
| `GET /api/coach/suggestions`<br>coach.suggestions · coach.ts:163 | member | query: scope?: "general"="general" | 200 CoachSuggestions | private-etag | The Ask chips. |

### 7.8 Learn and catalogue

Flag `learn-v3`. There is **no JSON endpoint for a lesson's content or a legend's detail page**: they are server-rendered pages (section 11, change B6).

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/learn/progress`<br>learn.progress · learn.ts:23 | member | query: { legend: Slug } \| { scope: "all" } | 200 LessonProgressSummary | not_found; no-store | Progress for all lessons, or one legend with `legend=<slug>` (404 if unknown). |
| `POST /api/learn/lessons/{slug}/progress`<br>learn.lessons.progress · learn.ts:39 | member | path: slug: Slug<br>body: LessonProgressBody<br>≤8192 B | 200 LessonProgressOut | not_found, conflict; 120/60s per user (train-write); no-store | Idempotent by `runId` + `seq`. 409 `content_version_mismatch` with `details.contentVersion`: reload the lesson. |
| `POST /api/learn/openings/{slug}/drill`<br>learn.openings.drill · learn.ts:58 | member | path: slug: Slug<br>body: DrillCompleteBody<br>≤4096 B | 200 DrillCompleteOut | not_found, conflict; 120/60s per user (train-write); no-store | Idempotent by `clientAttemptId`. 409 `drill_not_available` for a line under 4 plies. |
| `GET /api/legends`<br>catalog.legends · catalog.ts:36 | public | query: v?: CatalogVersion | 200 LegendsData | public-static | At most 60 slim cards. Send `v` for a one-year immutable answer (section 5). |
| `GET /api/openings`<br>catalog.openings.list · catalog.ts:72 | public | query: q?: CatalogQueryText; family?: Letter; cursor?: CursorParam; limit?: int 1..48=48; v?: CatalogVersion | 200 OpeningsData | public-static | Browse (no `q`): 48 per page, cursor bound to the catalogue version (stale cursor: 400 `fields.cursor`, restart from page 1). Search (`q` 2..64): best 48, `nextCursor` null. |
| `GET /api/openings/index`<br>catalog.openings.index · catalog.ts:87 | public | query: family: Letter; v?: CatalogVersion | 200 OpeningIndexData | public-static | One ECO letter (**lower case** a..e) as `[slug, eco, name, ref]` tuples. |
| `GET /api/openings/{slug}`<br>catalog.openings.get · catalog.ts:51 | public | path: slug: Slug<br>query: v?: CatalogVersion | 200 OpeningDetail | not_found; public-static | 404 for an unknown slug. |
| `GET /api/positions`<br>catalog.positions.list · catalog.ts:138 | public | query: collection: PositionCollection; theme?: PositionTheme; q?: CatalogQueryText; cursor?: CursorParam; limit?: int 1..50=20; v?: CatalogVersion | 200 PositionsData | not_found; public-static | `collection` is required: `legend-practice`, `featured` or `legend:<slug>`. meta adds `themes` and optional `hint`. With `q` the answer is `public-short`. |
| `GET /api/positions/{slug}`<br>catalog.positions.get · catalog.ts:118 | public | path: slug: Slug<br>query: v?: CatalogVersion | 200 PositionDetail | not_found; public-static | 404 when unknown, inactive or unverified. |

### 7.9 Tournaments

Flag `tournaments-v3`.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/tournaments`<br>tournaments.list · tournaments.ts:67 | public | query: tab: "live"\|"upcoming"\|"finished"; cursor?: CursorParam; limit?: int 1..20=20<br>≤16384 B | 200 ListTournamentsData | public-short | `data = { items, counts? }`, `counts` on page 1 only; cursor in `meta.nextCursor`. Invite-only and cancelled events are not listed. |
| `GET /api/tournaments/{slug}`<br>tournaments.get · tournaments.ts:81 | public | path: slug: Slug<br>≤16384 B | 200 TournamentSnapshot | not_found; public-static | 404 for an unknown slug or one cancelled more than 24 h ago. `data.serverNow` and `topBoardHint.clocks.at` are epoch **ms**; the other times are ISO. |
| `GET /api/tournaments/{slug}/participants`<br>tournaments.participants · tournaments.ts:96 | public | path: slug: Slug<br>query: q?: str 2..32; cursor?: CursorParam; limit?: int 1..50=50<br>≤16384 B | 200 ParticipantsData | not_found; 30/60s per ip (tournament-search); public-static | Ordered by seed. `q` matches name or username. |
| `GET /api/tournaments/{slug}/standings`<br>tournaments.standings · tournaments.ts:148 | public | path: slug: Slug<br>query: after?: int 0..256; limit?: int 1..50=50; minVersion?: int≥0<br>≤16384 B | 200 StandingsData | not_found; public-static | Rank cursor: `after` (last rank seen) + `limit`; no `nextCursor`. Send `minVersion` from the socket's standings event to bypass the cache. |
| `GET /api/tournaments/{slug}/me`<br>tournaments.me · tournaments.ts:164 | user | path: slug: Slug<br>≤16384 B | 200 MyTournamentState | not_found; no-store | The viewer's seed, live row, current game, invite URL, entitlement. |
| `POST /api/tournaments/{slug}/participants`<br>tournaments.join · tournaments.ts:116 | member | path: slug: Slug<br>body: JoinBody<br>≤16384 B | 201 JoinData | conflict, forbidden, not_found, maintenance; 10/60s per user (tournament-join); no-store | 201 joined, 200 already in. 409 `tournament_full` / `registration_closed`; 403 `invite_required`: send the invite code in the body. |
| `DELETE /api/tournaments/{slug}/participants/me`<br>tournaments.leave · tournaments.ts:133 | user | path: slug: Slug<br>≤16384 B | 204 | conflict, not_found; 10/60s per user (tournament-join); no-store | Lobby only: 409 `already_started`. A repeat is 204. |
| `POST /api/tournaments/{slug}/start`<br>tournaments.start · tournaments.ts:178 | user | path: slug: Slug<br>body: EmptyBody<br>≤16384 B | 200 StartTournamentData | conflict, forbidden, not_found, maintenance; no-store | Host or admin (403 `not_host`). 409 `already_started` / `not_enough_players`. |
| `POST /api/tournaments/{slug}/end`<br>tournaments.end · tournaments.ts:193 | user | path: slug: Slug<br>body: EmptyBody<br>≤16384 B | 200 EndTournamentData | conflict, forbidden, not_found; no-store | Host or admin. Running games finish and count. 409 `already_ended`. |
| `GET /api/tournaments/{slug}/results`<br>tournaments.results · tournaments.ts:208 | public | path: slug: Slug<br>≤16384 B | 200 ResultsData | not_found, conflict; public-static | Frozen standings. 409 `not_finished` before the end. |
| `GET /api/tournaments/{slug}/results/me`<br>tournaments.results.me · tournaments.ts:223 | user | path: slug: Slug<br>≤16384 B | 200 MyResults | not_found; no-store | The viewer's games, points and analysis progress. |
| `GET /api/tournament-invites/{code}`<br>tournaments.invite · tournaments.ts:237 | public | path: code: InviteCode<br>query: i?: InviterTag<br>≤16384 B | 200 InviteData | not_found; public-static | Invite preview. A wrong `i` tag only drops the inviter line; an unknown code is 404. |
| `GET /api/me/tournaments`<br>me.tournaments · tournaments.ts:253 | user | query: status?: str≤40; limit?: int 1..50=50<br>≤16384 B | 200 MyTournamentsData | no-store | At most 50; `card` only for invite-only events. |

### 7.10 Players, profile, moderation

Flag `account-v3` (404 when off). The public `players.*` routes evaluate the flag for an anonymous visitor, so they can be 404 while the signed-in ones work (seen on dev, 2026-12-24).

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/players/{username}`<br>players.get · account.ts:120 | public | path: username: ReplayUsername | 200 PlayerPublic | public-static | A renamed handle answers **308** to the new path: allow same-host redirects. A private player returns the limited projection. |
| `GET /api/players/{username}/me`<br>players.viewer · account.ts:206 | user | path: username: ReplayUsername | 200 PlayerViewer | 120/60s per user (player-viewer); no-store | Relation to the viewer (blocks, canChallenge, head to head) and the socket presence ticket. |
| `GET /api/players/{username}/stats`<br>players.stats · account.ts:163 | public | path: username: ReplayUsername<br>query: pool?: Pool | 200 PlayerStatsDTO | forbidden; public-static | Private: 403 `profile_private`. |
| `GET /api/players/{username}/rating-history`<br>players.ratingHistory · account.ts:133 | public | path: username: ReplayUsername<br>query: pool?: Pool | 200 RatingHistory | forbidden; public-static | Private: 403 `profile_private`. |
| `GET /api/players/{username}/milestones`<br>players.milestones · account.ts:178 | public | path: username: ReplayUsername | 200 MilestonesData | forbidden; public-static | Private: 403 `profile_private`. |
| `GET /api/players/{username}/games`<br>players.games · account.ts:148 | public | path: username: ReplayUsername<br>query: result?: "win"\|"loss"\|"draw"; src?: str /^(replay\|chesscom\|lichess)(,(replay\|chesscom\|lichess))*$/; legend?: str; q?: str 2..40; pool?: Pool; cursor?: CursorParam; limit?: int 0..30=30 | 200 PlayerGamesData | forbidden; public-static | Replay games only. Private: 403 `profile_private`. `meta.total` on page 1 or `limit=0`. |
| `GET /api/players/search`<br>players.search · account.ts:192 | public | query: q: str 2..40; limit?: int 1..8=5 | 200 PlayerSearchData | 30/60s per ip (player-search-ip); public-static | Prefix search, exact handle first. No session read. |
| `GET /api/me/players/search`<br>me.players.search · account.ts:219 | user | query: q: str 2..40; limit?: int 1..8=5 | 200 PlayerSearchData | 30/60s per user (player-search); no-store | Same as players.search minus users who blocked the viewer. Use this one when signed in. |
| `GET /api/me/profile`<br>me.profile.get · account.ts:264 | user | — | 200 MyProfile | no-store | The viewer's editable profile |
| `PATCH /api/me/profile`<br>me.profile.update · account.ts:275 | user | body: UpdateProfileBody<br>≤4096 B | 200 MyProfile | conflict; 30/60s per user (profile-write); no-store | Avatar `upload`: PUT the file first, then send its `key`. 409 `avatar_missing` when the object is not there. |
| `POST /api/me/avatar/upload-url`<br>me.avatar.uploadUrl · account.ts:290 | user | body: AvatarUploadBody<br>≤1024 B | 200 AvatarUploadData | 10/3600s per user (avatar); no-store | Then `PUT data.uploadUrl` with exactly `data.headers` and the raw bytes; no Authorization header. image/webp, image/png or image/jpeg, up to 2,097,152 bytes. |
| `GET /api/me/stats`<br>me.stats · account.ts:243 | user | query: pool?: Pool | 200 PlayerStatsDTO | private-etag | The viewer's own 90-day stats (all sources) |
| `GET /api/me/rating-history`<br>me.ratingHistory · account.ts:232 | user | query: pool?: Pool | 200 RatingHistory | private-etag | The viewer's own rating history (all sources) |
| `GET /api/me/milestones`<br>me.milestones · account.ts:254 | user | — | 200 MilestonesData | private-etag | The viewer's achieved and next milestones |
| `GET /api/usernames/availability`<br>usernames.availability · account.ts:304 | user | query: u: str≤40 | 200 UsernameAvailability | 30/60s per user (username); no-store | Live check while typing. |
| `PATCH /api/me/username`<br>me.username.update · account.ts:317 | user | body: UsernameBody<br>≤1024 B | 200 UsernameData | conflict, forbidden; 5/3600s per user (account-danger); no-store | 30-day cooldown: 403 `cooldown`. 409 `username_taken`. |
| `POST /api/me/blocks`<br>me.blocks.create · account.ts:420 | user | body: BlockBody<br>≤512 B | 201 BlockData | not_found; 30/3600s per user (block); no-store | Block a player. 400 reason `self` for yourself. |
| `DELETE /api/me/blocks/{username}`<br>me.blocks.delete · account.ts:435 | user | path: username: ReplayUsername | 204 | 30/3600s per user (block); no-store | Unblocks a player |
| `POST /api/reports`<br>reports.create · reports.ts:12 | member | body: ReportBody<br>≤4096 B | 201 ReportResult | not_found, idempotency_key_reused; 5/60s per user (report-burst); no-store | **Idempotency-Key required.** 201, or 200 for a repeat of an open report. 429 `report_limit` (20 per day). Covers mistake, puzzle, user and game targets. |

### 7.11 Settings: notifications, export, account deletion

Flag `account-v3`.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/me/push-subscriptions`<br>me.push.list · account.ts:332 | user | — | 200 PushSubscriptionList | no-store | Web Push devices, at most 20. |
| `POST /api/me/push-subscriptions`<br>me.push.create · account.ts:343 | user | body: PushSubscriptionBody<br>≤4096 B | 201 PushSubscriptionCreated | 10/3600s per user (push); no-store | **Web Push only** (endpoint + p256dh/auth keys). Native tokens need change B3. |
| `DELETE /api/me/push-subscriptions/{id}`<br>me.push.delete · account.ts:357 | owner | path: id: Ref | 204 | 10/3600s per user (push); no-store | Removes one of the viewer's push subscriptions |
| `POST /api/me/push-subscriptions/{id}/test`<br>me.push.test · account.ts:370 | owner | path: id: Ref | 202 PushTestData | conflict; 5/3600s per user (push-test); no-store | Sends a test through the worker. 409 `subscription_disabled`. |
| `POST /api/push/clicked`<br>push.clicked · account.ts:407 | public | ≤512 B | 204 | 60/60s per ip (notify-token-ip); no-store | The web service worker's click beacon: `{id, sig}`, always 204. Reusable from a native notification tap if the payload carries both. |
| `POST /api/me/export`<br>me.export.create · account.ts:479 | user | — | 202 ExportStatusDTO | in_flight, idempotency_key_reused; 5/3600s per user (account-danger); no-store | 202 queued. 409 `in_flight` while one runs; 429 `export_daily_limit` within 24 h. |
| `GET /api/me/export`<br>me.export.get · account.ts:493 | user | — | 200 ExportStatusDTO | private-etag | Poll 10 s x6, then 30 s; stop after 30 min (features/account/model.ts:11). |
| `GET /api/me/export/download`<br>me.export.download · account.ts:504 | user | — | 302 | not_found, gone; 20/3600s per user (export-dl); no-store | 302 to a 10-minute presigned URL. Follow it **without** the Authorization header. |
| `GET /api/me/deletion-preview`<br>me.deletionPreview · account.ts:516 | user | — | 200 DeletionPreview | no-store | Counts and blockers for the delete screen. |
| `DELETE /api/me`<br>me.delete · account.ts:531 | user | ≤512 B | 200 DeleteAccountData | validation_failed, invalid_json, reverification_required, conflict; 5/3600s per user (account-danger); no-store | JSON body `{"confirm": "<username>"}` (≤512 B, not in openapi.json). Needs a Clerk step-up in the last 10 min, else 403 `reverification_required` with `details.reverification = "strict"`: re-verify in the Clerk SDK, fetch a fresh token, retry once. 400 `confirm_mismatch`; 409 `in_game`, `last_admin`, `hosting_tournament`. |

### 7.12 Membership and billing

Provider: Polar (hosted pages). Flag `account-v3` for the membership routes.

| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/billing/membership`<br>billing.membership · account.ts:546 | user | — | 200 MembershipView | private-etag | DB only, no provider call. Drives the membership screen; `actions` says which buttons exist. |
| `GET /api/billing/details`<br>billing.details · account.ts:557 | user | — | 200 BillingDetails | no-store | Card and invoices from the provider. A provider timeout is a degraded 200, not an error. |
| `GET /api/billing/invoices/{paymentId}`<br>billing.invoice · account.ts:568 | owner | path: paymentId: str /^[A-Za-z0-9_-]+$/ 1..80 | 200 raw bytes | 30/3600s per user (invoice); no-store | 302 to the provider's short-lived PDF URL (the registry comment says a stream; the handler redirects). 503 `unavailable`, reason `invoice_pending`, retry after 10 s. Follow without Authorization. |
| `POST /api/billing/portal`<br>billing.portal · account.ts:581 | user | body: PortalBody<br>≤1024 B | 200 PortalData | not_found, upstream_unavailable, not_configured; 10/60s per user (billing-action); no-store | Hosted customer portal URL. |
| `POST /api/checkout`<br>billing.checkout · activation.ts:15 | user | body: CheckoutBody<br>≤2048 B | 200 CheckoutData | already_subscribed, payment_update_required, upstream_unavailable, not_configured, idempotency_key_reused; 6/60s per user (checkout); no-store | **Idempotency-Key required.** Hosted web checkout URL (`plan` monthly, yearly, lifetime). **Not allowed for in-app purchase of digital content on iOS/Android by default**: see owner decisions. 409 `already_subscribed`; 402 `payment_update_required`. |
| `GET /api/billing/activation`<br>billing.activation · activation.ts:35 | user | query: checkout_id?: str /^[A-Za-z0-9_-]+$/≤80; force?: "1" | 200 ActivationData | upstream_unavailable, not_configured; 40/60s per user (billing-activation); no-store | Poll after checkout: 2 s x6, 5 s x12, then 15 s; stop after 180 s (activation-machine.ts:181). `force=1` = Check Again. Sets an `rc_act` cookie: ignore it. |
| `POST /api/billing/refresh`<br>billing.refresh · billing.ts:7 | user | — | 200 BillingRefreshDataV10 | not_configured; 10/60s per user (billing-refresh); no-store | Pulls the subscription from the provider and returns a fresh entitlement. |
| `POST /api/subscription/change-plan`<br>subscription.changePlan · account.ts:596 | user | body: ChangePlanBody<br>≤1024 B | 200 ChangePlanData | conflict, payment_update_required, upstream_unavailable, idempotency_key_reused, not_configured; 10/60s per user (billing-action); no-store | **Idempotency-Key required.** Past due: 402 `payment_update_required`. 409 `same_plan`, `payment_declined`. |
| `POST /api/subscription/change-plan/preview`<br>subscription.changePlan.preview · account.ts:611 | user | body: ChangePlanBody<br>≤1024 B | 200 PlanChangePreviewData | conflict, upstream_unavailable, not_configured; 10/60s per user (billing-action); no-store | Read-only price preview. 502 after 4 s. |
| `DELETE /api/subscription/change-plan`<br>subscription.changePlan.cancel · account.ts:626 | user | — | 200 MembershipOnlyData | conflict, upstream_unavailable, not_configured; 10/60s per user (billing-action); no-store | Drops a scheduled plan change. 409 `no_scheduled_change`. |
| `POST /api/subscription/cancel`<br>subscription.cancel · account.ts:639 | user | body: CancelBody<br>≤4096 B | 200 MembershipActionData | conflict, upstream_unavailable, not_configured; 10/60s per user (billing-action); no-store | At period end. 409 `already_cancelling`, `lifetime_member`. |
| `POST /api/subscription/resume`<br>subscription.resume · account.ts:654 | user | body: ResumeBody<br>≤1024 B | 200 MembershipActionData | conflict, upstream_unavailable, not_configured; 10/60s per user (billing-action); no-store | 409 `nothing_to_resume`. |
| `POST /api/subscription/pause`<br>subscription.pause · account.ts:669 | user | body: PauseBody<br>≤1024 B | 200 MembershipActionData | conflict, payment_update_required, upstream_unavailable, idempotency_key_reused, not_configured; 10/60s per user (billing-action); no-store | **Idempotency-Key required.** 409 `already_paused`, `paused_recently`, `trial_active`, `not_active`. |
| `POST /api/subscription/payment-method`<br>subscription.paymentMethod · account.ts:684 | user | body: PaymentMethodBody<br>≤1024 B | 200 PaymentMethodData | not_found, upstream_unavailable, idempotency_key_reused, not_configured; 10/60s per user (billing-action); no-store | **Idempotency-Key required.** Hosted URL to update the card. |

### 7.13 Search, support, consent



| Endpoint | Auth | Request | Success | Codes, limits, cache | Behaviour |
|---|---|---|---|---|---|
| `GET /api/search`<br>search.public · search.ts:13 | public | query: q: str 2..64; types?: str≤80; limit?: int 1..10=4 | 200 SearchResponse | public-static | Pages, help and the public catalogue. `types=game` is 400. |
| `GET /api/me/search`<br>search.me · search.ts:26 | user | query: q: str 2..64; types?: str≤80; limit?: int 1..10=4 | 200 SearchResponse | 60/60s per user (search-user); no-store | search.public plus the member's own games by opponent name. |
| `POST /api/contact`<br>contact.create · contact.ts:14 | optional | body: ContactRequest<br>≤16384 B | 202 ContactResponse | forbidden, idempotency_key_reused; 2/60s per ip (contact-burst); no-store | **Idempotency-Key required.** 202 `{reference: "RC-…"}`. **Refuses non-browser clients on Vercel (BotID): 403.** Change B1. Durable 5/h per IP, 3/h per email. |
| `POST /api/feedback`<br>feedback.create · feedback.ts:8 | optional | body: FeedbackRequest<br>≤8192 B | 204 | 3/60s per user+ip (feedback-burst); no-store | Problem report to Sentry; no DB row. |
| `GET /api/consent`<br>consent.get · consent.ts:26 | optional | — | 200 ConsentResponse | no-store | Signed-in user's stored choice, or null. |
| `PUT /api/consent`<br>consent.put · consent.ts:12 | optional | body: ConsentRequest<br>≤1024 B | 200 ConsentResponse | 10/60s per ip (consent-burst); no-store | Records an analytics consent choice. Also sets `rc_consent`: ignore the cookie. |

---

## 8. Coach stream (SSE)

Source `CT/coach.ts:300-423`, `web/lib/coach/sse-writer.ts`, client `web/features/coach/useCoachStream.ts`.

**Requests.** `POST /api/coach/messages` with a `CoachAsk` (up to 32,768 B), and `POST /api/coach/messages/{ref}/retry` with `{}`. Headers: `Accept: text/event-stream`, `Content-Type: application/json`, Bearer. `EventSource`-style libraries that only do GET will not work: read the response body line by line (`URLSession.bytes(for:).lines`, or OkHttp's `BufferedSource`). Note that `AsyncLineSequence` skips empty lines, so on iOS split the bytes yourself or finish a frame at its `data:` line (each frame has exactly one).

**Before the stream** a failure is a normal JSON envelope: 400, 401, 402, 404, 409 (`conflict` with `analysis_not_done`, `already_completed`, `not_retryable`; or `in_flight`), 413, 422 `illegal_moves`, 429 `rate_limited` or `fair_use_limit`, 503. Check the status and `Content-Type` first.

**Frame grammar**

```text
stream   = *( frame | ping )
frame    = "id: " int LF "event: " name LF "data: " one-line-JSON LF LF      ; id starts at 0, +1 each
ping     = ": ping" LF LF                                                    ; every 15 s
name     = meta | status | sentence | annotation | retract | fallback | quota | done | error
```

No `retry:` field, no `[DONE]`, no multi-line `data`. Resuming with `Last-Event-ID` is not supported.

| Event | Data | Meaning |
|---|---|---|
| `meta` | `CoachMetaFrame` | always first; gives `coachMessageRef` |
| `status` | `CoachStatusFrame` | `thinking`, `engine`, `writing`, `rechecking`; optional `label` |
| `sentence` | `CoachSentenceFrame` | append sentence `i` |
| `annotation` | `CoachAnnotationFrame` | board arrows, squares and line for sentence `i`, already sent |
| `retract` | `CoachRetractFrame` | delete all sentences from `fromIndex`; numbering restarts there |
| `fallback` | `CoachFallbackView` | the answer is this text instead |
| `quota` | `CoachQuota` | new counters, directly before `done` |
| `done` | `CoachDoneFrame` | end, success |
| `error` | `CoachErrorFrame` | end, failure; `retryable` |

Order: `meta`, at least one `status`, then content, `quota`, `done`. Exactly one of `done` or `error` ends the stream. Ignore unknown event names.

**Timings.** With no sentence after 8 s the server sends `fallback{timeout}`; it ends every answer at 45 s (`ask.server.ts:165`; function limit 60 s). Give up when nothing, pings included, arrives for **25 s**. Set the read timeout above 25 s and no total timeout.

**Recovery**

1. No response headers after 4,000 ms: send the same body with the same `clientId` once more. Use whichever answers first. Do not cancel the other before the winner has finished: a cancel can stop the answer that the winner replays.
2. Network failure or 5xx before the first frame: one retry after 1,000 ms, same `clientId`.
3. Stream ended without `done` or `error` (app in background, tunnel): `GET /api/coach/messages/{ref}`. **A closed connection can stop the answer**: both routes have `supportsCancellation` (`web/vercel.json:16-23`) and the server then stores it as aborted and does not count it. The code also notes that the disconnect does not always arrive (`web/lib/coach/ask.server.ts:158`), so the answer may equally be complete. Show what the GET returns; when `retryable` is true offer "Try again" (`/retry`). On iOS hold a background task while a stream is open.
4. Stop button: `POST /api/coach/messages/{ref}/stop` with an empty body. `ref` is the coach message ref, or the `clientId` if `meta` has not arrived. Keep reading up to 2,000 ms for the final frames.

---

## 9. Client policy to copy

From `web/lib/api/client.ts`, `request-policy.ts:27-39`, `query-client.ts`.

| | Value |
|---|---|
| Timeout | 15 s per call; billing details 10 s, plan-change preview 4 s |
| Hedge: start a second attempt (`x-rc-attempt: 2`) if no first byte after | reads 3,500 ms, search 2,500, health 2,500, challenge create/accept/decline/cancel 4,000; each ±10 % |
| Never hedge | `/api/billing/*`, `/api/coach/*`, export, all other writes |
| Retry reads | 2 times on network, timeout, `internal`, `unavailable`; once on `upstream_unavailable`; never on 4xx |
| Delay | `Retry-After`, else `min(1000·3^n, 8000)` ms ±25 % |
| Retry writes | never automatically. The exceptions are the idempotent-by-body outboxes (attempts, checkpoints, lesson and review progress) |

Hedging exists because of slow first bytes on the web host. It is optional for version 1; if you add it, only for the classes above.

**Freshness** (age at which a screen refetches on return): me 5 min; home 30 s; badges 60 s; train today 30 s, and at once when the local day changed; bank 60 s; archive 60 s; coach context 60 s; coach suggestions 10 min; preferences 5 min; accounts 60 s; membership and billing details 5 min; shared position 5 min; challenge card 10 s; system notice 5 min. A live game is always refetched. Finished games, settled reviews, catalogue rows and practice contexts never go stale.

**Polling is a fallback** while the socket is down. The schedules are in the endpoint notes. All polls stop in the background.

**Error copy.** Toast "Failed to {verb} {object}" with " · Event {first 8 characters of requestId}". Maintenance without a notice: "Down for maintenance, back soon". Rate limits show inline with a countdown, never as a toast.

---

## 10. Code generation or hand-written models

**Recommendation: write the models by hand** (`Codable` in Swift, `@Serializable` in Kotlin) from Appendix A, with a hand-written HTTP client. Keep `openapi.json` as a change detector in CI, not as a source of code.

### 10.1 What the generators really produce

I ran both on `docs/api/openapi.json` (OpenAPI 3.1.0, 184 operations, 355 component schemas): `swift-openapi-generator` built from `main` at a800057 (latest tag 1.14.4), and `openapi-generator-cli` 7.29.0 with `kotlin`, `jvm-retrofit2`, `kotlinx_serialization`. Both exit 0, so CI would stay green.

| Finding | Swift | Kotlin |
|---|---|---|
| Nullable written as `anyOf: [X, {type: null}]` (385 places) | **The whole property is dropped**: "Schema \"null\" is not supported … skipping", 697 warnings. 289 of 291 top-level nullable properties are gone, across 104 of the 355 types | correct |
| Unions (no `discriminator` anywhere in the file) | struct with `value1…valueN`, all optional | variants merged into one class in which every variant's fields are required and `kind` keeps only the **last** variant's value. `{"kind":"initial"}` cannot be written; `{"kind":"resume"}` cannot be read |
| Tuples (`prefixItems`: `lastMove`, opening index rows) | untyped array container | `List<Any?>` |
| Enums | closed: one new server value fails the whole decode | closed |
| `Idempotency-Key`, `If-None-Match` | absent from the spec, so absent from the code | same |
| Security scheme | declared as cookie `__session` (`packages/contracts/scripts/openapi.ts:321`) | same: no Bearer |
| `coach.messages.retry` | no response schema (shared schema bug, `openapi.ts:263-288`) | returns `Unit` |
| Second success status (200 beside 201), `DELETE /api/me` body, extra `meta` keys | absent | absent |
| Size | 183,501 lines | 1,978 files |

### 10.2 Eighteen complex schemas, checked one by one

| Schema | Nullable fields | Lost in Swift | Other problem |
|---|---|---|---|
| `MeData` | 1 | `import` | `flags` map |
| `HomeData` | 4 | `continue`, `import`, `startHere`, `stats.ratingLabel` | the main card of the screen is gone |
| `GameSnapshot` | 26 | 24, e.g. `clocks.run`, `drawOffer`, `players.*.rating` | epoch ms |
| `GameCreateBody` | 1 | `tc` | 7-way `start` union; unusable in Kotlin |
| `ReviewDTO` | 3 | `analysis`, `review`, `share` | the review itself is gone |
| `MomentDTO` | 2 | `card`, `result` | `plan` map with enum keys |
| `LegendCompareDTO` | 6 | `divergence`, `evalAtDivergence`, `explanation`, … | |
| `TrainItem` | 9 | `cardRef`, `context`, `lastMove`, `preview`, … | tuple, integer enum `pass` |
| `SessionPayload` or `SessionSummary` | 7 / 3 | all | untagged union: Kotlin merges both into 25 mostly required fields |
| `SessionCreate` | – | – | 6 variants; Kotlin `kind` accepts only `"openings"` |
| `BankPage` | 4 | `emptyCtas`, `lesson`, `nextBatch` | `start` union broken in Kotlin |
| `CoachContext` | 9 | `game`, `latestGame`, … | |
| `CoachMessageView` | 5 | `text`, `fallback`, `annotations`, … | the user's own question text is gone |
| `CoachStreamEvent` | – | – | 9 variants; generators do not decode SSE frames |
| `MembershipView` | 15 | 14, e.g. `periodEnd`, `plan.interval` | |
| `PositionDetail` | 10 | 8 | |
| `OpeningIndexData` | 0 | 0 | rows are untyped tuples in both |
| `LessonProgressBody` | 0 | 0 | 4-way event union merged in Kotlin |

### 10.3 Could the spec be repaired?

Partly. Rewriting nullables to optional fields before generation gives zero Swift warnings. It leaves unions without tags, closed enums (240 in the schemas file) and 197,031 lines of Swift to compile. Tags, names, headers and open enums would all need more post-processing on two platforms. A model layer by hand is about 450 types, and Appendix A already gives them in a form that turns into code almost line by line.

### 10.4 How to write them

- **Swift**: `struct … : Decodable, Sendable`; optional for `?` and for `|null`; enums as `RawRepresentable` structs or an enum with `case unknown(String)`; unions as `enum` with a custom `init(from:)` that reads the tag (`kind`, `type`, `status`, `event`). An unknown tag must give `.unknown`, not throw. Separate `Encodable` request types; `encodeIfPresent` for optional keys.
- **Kotlin**: `Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }`; defaults for optional fields; enums with an `UNKNOWN` default so coercion works; `@JsonClassDiscriminator` sealed interfaces with `polymorphicDefaultDeserializer`. `explicitNulls = false` also leaves nulls out when encoding: use `JsonNull` by hand for a `play` preference reset.
- `SessionGetResult` has no tag: use two functions, one per `include` value. Same for `BankPage` and `BankNextPage`.
- A list with one bad element should drop that element, not the page (archive, bank, search, tournaments).
- **Drift guard**: record one JSON fixture per response type and decode all of them in unit tests on both platforms. CI already fails when `openapi.json` is out of date (`.github/workflows/ci.yml:163-164`), so its diff in a pull request is the signal to look at the native models.

---

## 11. Backend changes

Schema changes are migration files applied with `prisma migrate deploy`. New routes go through `route()` and the registry, then `pnpm --filter @repo/contracts openapi`. Ids in brackets point to the sibling spec that holds the detail.

### 11.1 Owned by this document

| # | Need | Change | Files |
|---|---|---|---|
| A1 | must, before the first store build | **Minimum version gate.** Parse `x-rc-client: <ios or android>/<semver> (<build>)`. Below the minimum: new code `client_upgrade_required`, status 426, `details {minVersion, storeUrl}`. No header = no check, so the web is untouched. Also publish `clients: {ios: {min, latest}, android: {min, latest}}` in the system notice so the app can warn before a call fails. Values from the ops config, not a deploy | `CT/codes.ts:8-43`; `web/lib/api/route.ts` before auth (near line 383); `web/lib/api/api-error.ts:11`; `CT/system.ts:101` (`NoticeResponse`); `web/lib/system/ops.ts`, `notice.server.ts`; `web/app/api/system/notice/route.ts` |
| B1 | must | **Contact from the app.** Skip `botCheck()` when the request is signed in with Bearer and has no session cookie; add a durable per-user limit next to the per-IP and per-email ones. Signed-out users get the mail composer | `web/app/api/contact/route.ts:45-47`, `web/lib/support/contact.server.ts`, `CT/registry/contact.ts` |
| B7 | should | **Training settings read.** `GET /api/train/prefs` (member) → `TrainPrefs`. Today only `PATCH` exists and an empty patch is refused (`CT/train.ts:674`); `TrainToday.prefs` has 3 of the 6 fields | `CT/registry/train.ts:199`, `web/app/api/train/prefs/route.ts`, reader `getTrainingSettings` at `web/lib/data/settings.ts:67` |
| B8 | nice | **Catalogue version.** `catalogVersion` in `GET /api/me`, so the app can use `?v=` and the immutable tier | `CT/me.ts:93`, `web/lib/auth/viewer-dto.ts`, `getCatalogVersion()` in `web/lib/data/catalog/volumes.ts` |
| B9 | should | **openapi.json tells the truth**: bearer scheme beside the cookie; `Idempotency-Key` and `If-None-Match` parameters; second success statuses; `DELETE /api/me` body; extra `meta` types; the coach retry schema; the missing modules (`account`, `players`, `profile`, `notifications`, `tournaments`, `weakness`, `search`, `contact`, `consent`, `feedback`, `return-target`). Add an `idempotency` field to the endpoint definition so it cannot drift | `packages/contracts/scripts/openapi.ts:48-74, 242-288, 321`; `CT/endpoint.ts`; `CT/registry/*.ts` |
| B10 | must | **User in the private ETags.** Prefix `viewer.ref` in the games list and preferences tags, in both the probe and the response. Today two members with the same counter get the same tag for different bodies (5.4). Browsers shared by two accounts have the same problem | `web/lib/services/analysis/archive.ts:120-130` with its callers in `web/app/api/me/games/route.ts:21-36`; `web/app/api/me/preferences/route.ts:42, 46`; tests beside them |
| B11 | nice | **Malformed Bearer → 401.** Catch the Clerk decode error; today it is a plain-text 500 | `web/middleware.ts:88` |
| B12 | must, before launch | **Firewall.** Attack Challenge Mode, the documented first response to abuse (`docs/runbooks/incident.md:60`), shows a browser challenge that an app cannot solve. Add a WAF bypass rule for the native header on `/api/*` and note it in the runbook. Bypassing system mitigations is a beta Vercel feature that must be requested; without it, do not turn the mode on for `/api/*` | Vercel project `replay-chess` → Firewall; `docs/runbooks/incident.md` |
| B13 | must | **Compatibility rule.** Store apps live for months. From the first release: no field removed or renamed, no optional request field made required, no response type changed; new enum values only where the clients have a fallback. Enforce with a test that compares `openapi.json` with the version of the last store release | new `packages/contracts/src/http/compat.test.ts`; rule in `packages/contracts/README.md` |

**No change needed** for CSRF, CORS, `authorizedParties`, cookies or the envelope.

### 11.2 Missing or unusable endpoints, owned by sibling specs

(critic) This table is not complete. The full list with its state in the worktree is `00-index.md` §4: it adds the review complete view, the coach context without a ply, the shared-review JSON, the account preview, the own profile body, the extra fields of `GET /api/games/{ref}`, `managedBy` and the association files.

| # | Need | Change | Detail |
|---|---|---|---|
| B2 | must | **Lichess linking.** The callback needs the cookie `rc_lichess_pkce` and a cookie session (`web/lib/accounts/lichess-oauth.ts:28-105`). Use `POST /api/accounts/lichess/exchange {code, codeVerifier, redirectUri, context}`: the app does PKCE, the server exchanges, links and revokes. `exchangeCode`, `readAccount`, `linkLichess` are reusable | `11` §4.3 (its redirect uses the apex host, which redirects today; association files must be served without a redirect, so use `www`). `02` §11.1 proposed server-side start and finish instead. (critic) Settled: the exchange (`ARCHITECTURE.md` R8), redirect `https://www.playchess.tech/native/lichess` |
| B3 | must for push | **Native device tokens.** `PushSubscriptionBody` takes only an https endpoint with `p256dh` and `auth` keys (`CT/notifications.ts:22-28`), and the table requires them (`schema.prisma:2484`) | `10` B6-B8 (separate `/api/me/push-devices`), `11` B2 (union on the existing route). (critic) Settled: `POST` and `DELETE /api/me/push-devices` (`ARCHITECTURE.md` R9); shape in `10` §9.5 |
| B4 | must | `GET /api/play/hub`: live game, position of the day, practice list. Without it the app cannot find a game in progress over HTTP; the only hint is `gameRef` in a 409 `already_in_game` | `10` B1, B2 |
| B5 | must (stores) | `GET /api/me/blocks` (only create and delete exist); reports open to non-members (`CT/registry/reports.ts` is `member`) | `11` B5, B6 |
| B6 | must | Lesson payload, legend detail and lesson list as JSON: `GET /api/learn/lessons/{slug}`, `GET /api/catalog/legends/{slug}`, `GET /api/catalog/lessons` | `09` §4, N1-N7 |
| B14 | must (stores) | Store purchases verified by the server, feeding the same entitlement | `02` §9.3 |

---

## 12. Risks and owner decisions

**Risks**

1. A closed enum or a required field in an app model turns a harmless server change into a crash or an empty screen that only a store update can fix.
2. Flags default to off. A PostHog outage makes whole features answer 404 (6.4).
3. Turning on Attack Challenge Mode locks out every app user (B12).
4. Public `players.*` routes evaluate the `account-v3` flag for an anonymous visitor. On dev `GET /api/players/search` answered 404 without a token (live). Turn the flag on for everyone before launch.
5. One member's cached games list shown to the next user of the same phone (5.4, B10). Found by reading the code, not reproduced.
6. Server labels are English and use the stored zone. A traveller sees "yesterday" for a game played today until the zone is updated.
7. A client that resends a coach question with a new `clientId` spends the quota twice.
8. The apex host redirect silently loses the token (section 1).

**Owner decisions**

1. Digital membership in the apps: store billing, web checkout where the store rules allow it, or no purchase in the app. The API can already sell only through Polar's hosted pages.
2. How long an old app version must keep working (A1). Suggestion: 6 months, and at once for security fixes.
3. Ask Vercel for the system-bypass beta, or accept that Attack Challenge Mode blocks the apps (B12).

---

## 13. What was checked

| Check | Result |
|---|---|
| Registry against the route files | every current consumer route is in the registry; the rest is legacy, dev or test |
| Live, dev, non-browser client, no token | JSON 401 on `GET /api/me`, `POST /api/games`, `POST /api/coach/messages`, `DELETE /api/me`; public reads 200 |
| Live, invalid tokens | 401 envelope; the malformed one 500 (1.1) |
| Live, `Origin` of another site on `POST /api/feedback` | 403 "Cross-site request blocked" |
| Live, apex host | 307 to `www.playchess.tech` (static file only; no production API was called) |
| Live, CDN | `HIT` without `Authorization`, `BYPASS` with it; 304 for weak and strong ETags |
| Both code generators run on the spec | section 10 |
| **Not checked** | a call with a real Clerk token (reading `/api/me` can write a user row, and no database writes were allowed); the BotID refusal itself (read from code); generated code was read, not compiled; production |

First integration test for the apps: a dev test user, `GET /api/me`, then `PATCH /api/me/preferences` with Bearer only.

---

## Appendix A. Type dictionary

Every type the endpoints above use, generated from the zod contracts with their field comments. One block per file in `CT/`; `<n>` is the source line.

```text
key?: T      may be absent            T|null       may be null
str≤40       at most 40 characters    str 1..40    1 to 40 characters      str /re/  must match
int 0..5     range                    int≥0        minimum                 num       decimal
[T]{0..8}    list of 0 to 8           tuple(A, B)  fixed-size JSON array   map<K, V> JSON object
a | b        one of                   "x"|"y"      string constants        =x        default when absent
slug≤80      lower-case words joined by single hyphens (type Slug), at most 80 characters
strict       request bodies: an unknown key is a 400 (no meaning in responses)
```

Names that differ from the source: `ReviewPlayerCard` or `PlayersPlayerCard` marks the second type called `PlayerCard`.

#### envelope.ts

```text
// The error body every 4xx/5xx carries. Unknown codes from a newer server degrade to "internal".
ErrorBody = {
  code: "invalid_json"|"validation_failed"|"unauthorized"|"subscription_required"|"payment_update_required"|"forbidden"|"not_found"|"conflict"|"already_subscribed"|"payload_too_large"|"rate_limited"|"internal"|"upstream_unavailable"|"maintenance"|"not_configured"|"unavailable"|"in_flight"|"idempotency_key_reused"|"illegal_position"|"illegal_moves"|"gone"|"fair_use_limit"|"reverification_required"|"precondition_failed"="internal"
  message: str  // One safe English sentence; never an exception message.
  fields?: map<str, str>  // validation_failed: path → message.
  details?: map<str, any>  // { reason }, { issues }, { provider }, { upgradeUrl }, { retryAt }, { bucket }, …
  retryAfterSec?: int≥0
  requestId: str  // Equals the x-request-id header and the Sentry tag request_id.
}   <5>
ErrorEnvelope = { error: ErrorBody }   <19>
// `meta` on a success envelope: list endpoints fill nextCursor (and total on the first page).
OkMeta = { nextCursor?: str|null; total?: int }   <26>
```

#### common.ts

```text
// A cuid reference (`referenceId` columns).
Ref = str /^c[a-z0-9]{20,31}$/   <4>
// RFC 3339 instant, always UTC with a trailing Z; the fraction is optional and of any length.
IsoDateTime = str   <8>
// Opaque keyset cursor as it arrives in a query string (see cursor.ts).
CursorParam = str /^[A-Za-z0-9_-]+$/≤256   <15>
// A move in UCI notation (`e2e4`, `e7e8q`).
Uci = str /^[a-h][1-8][a-h][1-8][qrbn]?$/   <22>
Color = "w"|"b"   <25>
// A cheap FEN shape check that is safe for client bundles (no chess.js). It checks the field layout only, not legality; servers that need legality use the strict `Fen` P2 adds. The move counters are optional.
FenLoose = str /^(?:[prnbqkPRNBQK1-8]{1,8}\/){7}[prnbqkPRNBQK1-8]{1,8} [wb] (?:-|[KQkq]{1,4}) (?:-|[a-h][36])(?: \d{1,3} \d{1,4})?$/≤100   <32>
// A catalogue slug: lower-case ASCII words joined by single hyphens, ≤ 100 characters (opening slugs; legends, positions and lessons stay ≤ 80 by their columns). `index`, `eco`, `search` and `drill` are reserved opening slugs: the slug builder never produces …
Slug = str /^[a-z0-9]+(?:-[a-z0-9]+)*$/ 1..100   <43>
```

#### account.ts

```text
UsernameAvailability = {
  available: bool
  reason?: "invalid"|"reserved"|"taken"|"cooldown"
  suggestion?: ReplayUsername
  nextChangeAt?: IsoDateTime  // Only with `reason: "cooldown"` (the caller's own next change date).
}   <14>
// ME-7 `PATCH /api/me/username`.
UsernameBody strict = { username: str≤40 }   <24>
UsernameData = { username: ReplayUsername; usernameKey: str≤20; nextChangeAt: IsoDateTime }   <26>
ExportStatusDTO strict = {
  ref: Ref|null
  status: "none"|"queued"|"running"|"ready"|"failed"|"expired"
  requestedAt: IsoDateTime|null
  readyAt: IsoDateTime|null
  expiresAt: IsoDateTime|null
  nextAllowedAt: IsoDateTime|null
}   <52>
DeletionPreview strict = {
  username: str≤20
  emailMasked: str≤120
  counts: { games: int; mistakes: int; linkedAccounts: int }
  membership: { active: bool; inTrial: bool; periodEnd: IsoDateTime|null }
  blockers: ["in_game"|"last_admin"|"hosting_tournament"]{0..3}
}   <79>
// ME-15 `DELETE /api/me` body (the typed username; exact match).
DeleteAccountBody strict = { confirm: str≤20 }   <89>
DeleteAccountData = { deleted: true; emailMasked: str≤120 }   <91>
```

#### accounts.ts

```text
ProviderSlug = "chesscom"|"lichess"   <50>
TimeClassSlug = "bullet"|"blitz"|"rapid"|"classical"|"daily"   <53>
// A typed handle: trimmed, one leading `@` dropped, then 3–25 of `[A-Za-z0-9_-]`.
ChessComUsername = str≤64   <57>
RatingEntry = { rating: int; best: int|null; games: int≥0 }   <68>
// Per pool; absent = the account has no rating in that pool.
RatingsView = { bullet?: RatingEntry; blitz?: RatingEntry; rapid?: RatingEntry; classical?: RatingEntry; daily?: RatingEntry }   <72>
// The pool the band suggestion picks ("Rapid 1184"); null with no rated games.
Headline = { timeClass: TimeClassSlug; rating: int }|null   <78>
LookupBody strict = { username: ChessComUsername }   <82>
LookupProfile = {
  username: str≤40  // Lower-case handle (the cache and link key).
  displayUsername: str≤40  // The handle as Chess.com spells it.
  name: str≤80|null
  avatarUrl: url≤300|null
  countryCode: str 2..2|null
  joinedAt: IsoDateTime|null
  title: str≤4|null
}   <85>
// `private` = closed account; `no_games` = found with 0 rated games. A missing profile is a 404.
LookupStatus = "found"|"private"|"no_games"   <99>
LookupData = {
  status: LookupStatus
  profile: LookupProfile
  ratings: RatingsView
  headline: Headline
  totalRatedGames: int≥0  // All-time rated total from Chess.com stats.
}   <102>
ImportErrorCode = "not_found"|"closed"|"upstream"|"timeout"|"rate_limited"|"internal"   <113>
// The public part of `ImportErrorV1` (the message stays server-side).
ImportErrorView = { code: ImportErrorCode; at: IsoDateTime; retryAt: IsoDateTime|null }   <117>
ImportTriggerSchema = "initial"|"manual"|"daily"|"retry"   <120>
ImportRunStatus = "waiting_for_membership"|"queued"|"running"|"done"|"failed"|"cancelled"   <121>
ImportPhaseSchema = "reading"|"saving"   <123>
// One import run (`import_runs`), the user-visible progress row.
RunView = {
  ref: Ref
  provider: ProviderSlug
  trigger: ImportTriggerSchema
  status: ImportRunStatus
  phase: ImportPhaseSchema|null
  seen: int≥0
  total: int≥0|null  // Games in the window after filters; known at the end of the reading phase.
  imported: int≥0
  skipped: int≥0
  analysisQueued: int≥0
  analysed: int≥0
  error: ImportErrorView|null
  startedAt: IsoDateTime|null
  finishedAt: IsoDateTime|null
  updatedAt: IsoDateTime
}   <126>
LinkViewStatus = "linked"|"waiting_for_membership"|"queued"|"syncing"|"rate_limited"|"error"   <146>
LinkedAccountView = {
  provider: ProviderSlug
  username: str≤40
  displayName: str≤80|null
  avatarUrl: url≤300|null  // Stored, never rendered until OD-2 clears.
  title: str≤4|null
  ratings: RatingsView
  headline: Headline
  totalRatedGames: int≥0|null
  verified: bool  // Lichess links are verified by OAuth; Chess.com links stay unverified in P4.
  status: LinkViewStatus
  autoImport: bool
  lastSyncAt: IsoDateTime|null
  lastSyncOkAt: IsoDateTime|null
  nextAllowedSyncAt: IsoDateTime|null
  nextAutoSyncAt: IsoDateTime|null
  importedCount: int≥0
  skippedCount: int≥0
  lastError: ImportErrorView|null
  run: RunView|null  // The newest run of this account (active, or the last finished one).
}   <149>
// ACC-1 `GET /api/accounts`: at most one account per provider.
AccountsData = { items: [LinkedAccountView]{0..2} }   <176>
LinkContext = "onboarding"|"settings"   <180>
LinkChessComBody strict = { username: ChessComUsername; context: LinkContext }   <183>
// 201 on a new link, 200 on the idempotent re-link of the same account. `onboarding` only for context onboarding.
LinkData = { account: LinkedAccountView; run: RunView|null; onboarding: OnboardingView|null }   <187>
// ACC-4 has no body; an empty or `{}` body is accepted.
SyncBody strict = {  }   <195>
SyncData = { run: RunView }   <196>
// ACC-5. `timeZone` is sent when the browser's zone differs from `me.user.timeZone` (the daily hour depends on it).
PatchAccountBody strict = { autoImport: bool; timeZone?: TimeZone }   <200>
// `purge.games` = the imported games queued for deletion (null when `deleteGames=0`).
UnlinkData = { removed: true; purge: { games: int≥0 }|null }   <207>
```

#### billing.ts

```text
// A plan change waiting for the renewal date (a yearly → monthly downgrade).
ScheduledPlanChange = {
  productId: str
  planKey: str|null  // "monthly" | "yearly" | "legacy", or null for a product outside the catalog.
  effectiveAt: str
}   <22>
// What a checkout sells: the two subscriptions and the one-time lifetime purchase.
CheckoutPlan = "monthly"|"yearly"|"lifetime"   <55>
// BIL-1 `POST /api/checkout` (Idempotency-Key required; a replay returns the same checkoutUrl).
CheckoutBody strict = {
  plan: CheckoutPlan
  source: "pricing"|"onboarding"|"paywall"|"renew"
  returnPath?: str≤512  // Same-origin path the activating page continues to (allow-listed server-side).
  theme?: "dark"|"light"|"system"
}   <59>
CheckoutData = {
  checkoutUrl: url
  sessionId: str≤80
  plan: CheckoutPlan  // The product of this session (a reused session answers its own).
  trial: bool  // Never for lifetime.
  chargeDate: IsoDateTime|null  // now + 7 days with a trial, else null (the card is charged today; always null for lifetime).
  priceCents: int≥0
  currency: "USD"
  interval: ("month"|"year")|null  // null for lifetime (paid once, no renewal).
}   <68>
// `not_found` (tester F2): the URL's `checkout_id` is not the viewer's own pending checkout, the provider does not know it, or it is another customer's. Never a plan, a price or a reference; the page keeps listening quietly, so a second tab's genuine checkout…
ActivationState = "pending"|"active"|"failed"|"not_found"   <104>
// BIL-2 `GET /api/billing/activation` (polled; the route sets `rc_act` on the first `active`).
ActivationData = {
  state: ActivationState
  reason: ("declined"|"cancelled"|"already_member"|"unpaid"|"processing")|null
  resumeUrl: url≤512|null  // pending {unpaid} only: the row's own open provider page, while it is still reusable (PENDING_CHECKOUT_TTL_MS), so "Finish Checkout" returns to it; else null.
  entitlement: Entitlement
  trial: { active: bool; endsAt: IsoDateTime|null; chargeDate: IsoDateTime|null }
  plan: { interval: ("month"|"year")|null; priceCents: int≥0; lifetime: bool }|null  // The plan held or being bought; `interval` null and `lifetime` true for the one-time lifetime purchase.
  emailMasked: str≤120|null  // "k•••@gmail.com"
  reference: str≤16|null  // "sub_8F2K…Q1": the subscription (or lifetime order) held, else the pending checkout, shortened.
  waitedMs: int≥0  // now − pendingCheckoutAt (0 without a pending checkout).
}   <117>
// The 13-state view (12 designed + `paused`). `loading` / `error` are client states. P1's `MembershipState` (me.ts) is a different, coarser enum and keeps its name.
MembershipViewState = "active"|"active_yearly"|"trial"|"trial_cancelled"|"cancelling"|"switching"|"past_due"|"lifetime"|"expired"|"free"|"paused"   <176>
// BIL-3 `GET /api/billing/membership` (DB only) and the `membership` of every action response.
MembershipView strict = {
  state: MembershipViewState
  plan: {
    key: ("monthly"|"yearly"|"lifetime")|null
    name: ("Coaching"|"Coaching Lifetime")|null
    priceCents: int|null
    currency: "USD"
    interval: ("month"|"year")|null
  }
  periodEnd: IsoDateTime|null
  cancelAtPeriodEnd: bool
  cancelledAt: IsoDateTime|null
  trial: {
    active: bool
    used: bool
    startedAt: IsoDateTime|null
    endsAt: IsoDateTime|null
    day: int|null  // 1-based day of the trial in the viewer's zone; null outside a trial.
    daysLeft: int
  }
  scheduledChange: { planKey: "monthly"|"yearly"; effectiveAt: IsoDateTime }|null
  pause: { phase: "scheduled"|"active"; from: IsoDateTime; until: IsoDateTime }|null  // D6: `[from, until)` is "no access"; `scheduled` until `from`.
  payment: { lastFailedAt: IsoDateTime|null; reason: str≤200|null; nextRetryAt: IsoDateTime|null }
  actions: {
    switchTo: ["monthly"|"yearly"]{0..2}
    cancel: bool
    resume: bool
    keepYearly: bool
    pause: bool
    cancelPause: bool
    resumeNow: bool
    updatePayment: bool
    portal: bool
    renew: bool
    startTrial: bool
  }
  notes: ["admin_no_membership"|"paywall_off"]{0..2}
  summary: str≤80  // "Coaching · monthly" (the Settings row).
  freshness: { source: "db"; subscriptionUpdatedAt: IsoDateTime|null }
}   <183>
// BIL-4 `GET /api/billing/details`: degraded `{card:null, invoices:[], degraded:true}` on a provider timeout (still 200).
BillingDetails strict = {
  card: { network: str≤40; last4: str 4..4; expMonth: str≤2; expYear: str≤4; declined: bool }|null
  invoices: [{
    paymentId: str≤80
    date: IsoDateTime
    description: str≤120
    amountCents: int
    currency: str≤3
    status: "paid"|"failed"|"no_charge"|"refunded"
    invoiceUrl: url|null
  }]{0..12}
  degraded: bool
}   <223>
// BIL-14 `POST /api/billing/portal`.
PortalBody strict = { returnPath?: str /^\/(?!\/)/≤512 }   <255>
PortalData = { url: url }   <257>
// BIL-7 / BIL-8 body.
ChangePlanBody strict = { plan: "monthly"|"yearly" }   <261>
// BIL-7 answer. `paymentLink` when the provider needs the member to confirm a charge.
ChangePlanData = { membership: MembershipView; message: str≤300; change: "upgrade"|"downgrade"; paymentLink: url|null }   <265>
// The provider preview as the switch modal shows it (`PlanChangePreview`, subscription-action-rules.ts).
PlanChangePreviewDTO = {
  immediateChargeCents: int|null
  currency: str≤3|null
  taxCents: int|null
  customerCreditsCents: int|null
  effectiveAt: str|null
  lineItems: [{
    type: str
    name: str|null
    description: str|null
    quantity: num|null
    unitPriceCents: int|null
    prorationFactor: num|null
    taxCents: int|null
  }]{0..20}
  newPlan: {
    productId: str|null
    planKey: ("monthly"|"yearly"|"lifetime")|null
    interval: ("month"|"year")|null
    priceCents: int|null
    nextBillingDate: str|null
    status: str|null
  }
}   <274>
// BIL-8 answer: the provider preview plus the change kind and the local estimate for `preview_unavailable`.
PlanChangePreviewData = {
  preview: PlanChangePreviewDTO|null
  change: "upgrade"|"downgrade"
  estimate: { amountCents: int; currency: "USD"; effectiveAt: IsoDateTime }|null
}   <305>
// BIL-9 / BIL-11 / BIL-12 / BIL-10 answers.
MembershipActionData = { membership: MembershipView; message: str≤300 }   <313>
MembershipOnlyData = { membership: MembershipView }   <315>
// BIL-10 `POST /api/subscription/cancel`.
CancelBody strict = {
  feedback: "too_expensive"|"missing_features"|"switched_service"|"unused"|"customer_service"|"low_quality"|"too_complex"|"other"
  comment?: str≤1000
  offerShown: "pause"|"yearly"|"both"|"none"
}   <319>
// BIL-11 `POST /api/subscription/resume`: a cancellation (default) or a scheduled/active pause.
ResumeBody strict = { what?: "cancellation"|"pause" }   <327>
// BIL-12 `POST /api/subscription/pause`.
PauseBody strict = { months: 1 }   <331>
// BIL-13 `POST /api/subscription/payment-method`.
PaymentMethodBody strict = {  }   <335>
PaymentMethodData = { paymentLink: url; expiresOn: IsoDateTime|null }   <337>
// BIL-15 answer under P10: P4's `BillingRefreshData` plus the derived `membership`.
BillingRefreshDataV10 = {
  entitlement: Entitlement
  refreshed: bool
  scheduledChange?: ScheduledPlanChange|null
  legacy: any
  membership?: MembershipView
}   <365>
```

#### catalog.ts

```text
// `getCatalogVersion()`: sha1 of the volumes' own hashes, first 8 hex characters.
CatalogVersion = str /^[0-9a-f]{8}$/   <18>
EraKey = "romantic"|"classical"|"soviet"|"modern"   <22>
Letter = "a"|"b"|"c"|"d"|"e"   <27>
// An open set: `sacrifice | attack | endgame` plus Lichess theme keys.
PositionTheme = str /^[a-z][a-zA-Z]{2,30}$/   <31>
// An ECO code as stored (`C50`).
EcoCode = str /^[A-E]\d{2}$/   <35>
// A position's default clock.
PositionTc = {
  initialSeconds: int 15..10800  // 15 s (fixtures) … 3 h.
  incrementSeconds: int 0..180
}   <39>
LegendCard = {
  slug: Slug
  ref: Ref  // `legends.referenceId`. [P8 stage A] Not in the plan's §7.1 card: the legacy `/play` legend picker and the e2e fixtures start a game with `{kind: "legend", legendRef}`, so CAT-1 carries it. A cuid is already public (th…
  name: str≤60
  initials: str≤3
  years: str≤16  // "1837–1884" | "born 1963" | "".
  living: bool  // D8-18: a living legend reads "Play This Position", never "Play as …".
  eraKey: EraKey|null
  style: str≤16|null
  portrait: { url96: url; url256: url; credit: str≤160 }|null
  positionsCount: int≥0
  lessonsCount: int≥0
  playSlug: Slug|null  // The first playable position.
}   <47>
LegendsData = [LegendCard]{0..60}   <74>
PositionCard = {
  slug: Slug
  white: str≤80
  black: str≤80
  event: str≤120|null
  year: int|null
  fen: str≤100
  sideToMove: Color
  heroSide: Color
  themes: [PositionTheme]{0..8}
  blurb: str≤280|null
  tc: PositionTc
  label: str≤160  // a11y: "Kasparov vs Topalov, Wijk aan Zee 1999. White to move."
  availableFrom: IsoDateTime|null  // A future instant: the static pages render it as `upcoming`; servers exclude it at `ctx.now`.
}   <79>
PositionLegendRef = { slug: Slug; name: str≤60; living: bool }   <98>
PositionDetail = {
  slug: Slug
  white: str≤80
  black: str≤80
  event: str≤120|null
  year: int|null
  fen: str≤100
  sideToMove: Color
  heroSide: Color
  themes: [PositionTheme]{0..8}
  blurb: str≤280|null
  tc: PositionTc
  label: str≤160
  availableFrom: IsoDateTime|null
  title: str≤80|null
  round: str≤24|null
  ecoCode: EcoCode|null
  openingName: str≤80|null
  legendRefs: { white: PositionLegendRef|null; black: PositionLegendRef|null }
  prefixSans: str≤2400
  startPly: int≥0
  hasExplanation: bool
}   <101>
// `legend-practice` | `featured` | `legend:<slug>`.
PositionCollection = "legend-practice"|"featured" | str /^legend:[a-z0-9]+(?:-[a-z0-9]+)*$/≤87   <119>
// Search text: trimmed, 2–64 characters. `%` and `_` are plain characters.
CatalogQueryText = str 2..64   <126>
PositionsData = [PositionCard]{0..50}   <138>
// CAT-5 `meta` (route() adds `nextCursor`).
PositionsMeta = {
  nextCursor: str|null
  themes: [{ key: PositionTheme; count: int≥0 }]
  hint?: str≤120  // "{Legend} positions arrive in {Month}" when a not-yet-available item exists.
}   <142>
OpeningCard = {
  slug: Slug
  eco: EcoCode
  name: str≤120
  line: str≤80  // "1.e4 e5 2.Nf3 Nc6 3.Bc4" (the first 8 plies).
  placement: str≤72  // FEN field 1 of the line's final position, for the client MiniBoard.
  sideToMove: Color
}   <158>
OpeningsData = [OpeningCard]{0..48}   <179>
// CAT-3 `meta`: `total` only without `q` and on page 1.
OpeningsMeta = { nextCursor: str|null; total?: int≥0 }   <183>
OpeningDetail = {
  slug: Slug
  eco: EcoCode
  name: str≤200
  family: Letter
  fen: str≤100  // The final position of the opening's own line (`pgn`).
  plies: { san: [str≤10]; uci: [str≤5]; fens: [str≤100] }  // The teaching line (`drillLine ?? pgn`), computed with chess.js inside the cached loader.
  ideas: [str≤200|null]  // `moveNotes[i] ?? (i < pgnPlies ? "Book move." : null)`.
  userColor: Color  // The side that played the last ply of `pgn`.
  explanationUrl: url|null
}   <186>
// `[slug, eco, name, ref]`. [P8 stage A] The plan's tuple is `[slug, eco, name]`; the 4th element is the opening's `referenceId`, because the two callers the plan moves onto CAT-6 send it on: the admin tournament form (`openingReferenceId`) and the legacy `/p…
OpeningIndexRow = tuple(Slug, EcoCode, str≤200, Ref)   <211>
OpeningIndexData = { rows: [OpeningIndexRow] }   <214>
```

#### challenges.ts

```text
ChallengeCode = str /^[0-9A-HJKMNP-TV-Z]{8}$/   <15>
// A practice position's slug: P8's kebab slugs and, until P8 lands, today's `ChessPosition.referenceId` cuids.
PositionSlug = str /^[a-z0-9][a-z0-9-]{0,79}$/   <22>
// `User.username` (P10, R24). Null on every DTO until P10 adds the column.
Username = str /^[A-Za-z0-9_]{3,20}$/   <26>
ChallengeStartFrom = "start"|"legend"|"shared"   <48>
// A player as anyone holding a link may see them.
ChallengePlayerCard = {
  ref: Ref
  username: Username|null  // Null until P10 adds `User.username` (R24).
  displayName: str 1..40
  initials: str≤2
  avatarUrl: url|null
  rating: int|null  // The pool rating of the challenge's time control (rounded); null when the player has none.
  provisional: bool  // `games < 5` in that pool: the UI appends "?".
}   <55>
// A start position as the accept and share pages preview it (null for the standard start).
PositionPreview = {
  slug: PositionSlug|null  // Practice positions only; null for a shared FEN.
  name: str≤80  // "Kasparov vs Topalov"
  event: str≤80|null  // "Wijk aan Zee"
  year: int|null
  sideToMove: Color
  afterLabel: str≤24|null  // "After 23…Qd6"
  fen: FenLoose
}   <70>
// The pool a time control is rated in (lower case on the wire; the DB enum is `TimeClass`).
TcGroup = "bullet"|"blitz"|"rapid"   <86>
ChallengeTc = {
  preset: TcPreset
  initialSeconds: int≥0
  incrementSeconds: int≥0
  label: str≤12  // "5+3"
  long: str≤40  // "5 min + 3 s per move"
  group: TcGroup
}   <89>
ChallengeCreateBody strict = {
  startFrom: ChallengeStartFrom
  positionSlug?: PositionSlug  // Required when startFrom = legend.
  sharedCode?: ShareCode  // Required when startFrom = shared.
  tc: TcPreset  // The nine hub presets only (no arbitrary clocks).
  color: ColorChoice
  rated?: bool=true  // Downgraded to casual by the server when the start is not rated-eligible.
  rematchOf?: Ref  // fix-r7: the finished FRIEND / ONLINE game this challenge follows ("New Challenge with <name>" on its result card). The server tells that game's opponent (`challenge:invited` to their user room); the link works as any …
}   <102>
ChallengePublicStatus = "open"|"accepted"|"expired"|"cancelled"|"declined"|"unavailable"   <131>
ChallengePublic = {
  code: ChallengeCode
  status: ChallengePublicStatus
  creator: ChallengePlayerCard
  tc: ChallengeTc
  rated: bool  // Requested AND eligible at creation; the pair cap is applied at accept.
  creatorColor: ColorChoice  // The invitee plays the other side ("random" stays random until the accept).
  startFrom: ChallengeStartFrom
  position: PositionPreview|null  // Null for the standard start.
  studySeconds: 0 | 30  // 30 when the start is not the initial position.
  expiresAt: IsoDateTime
  createdAt: IsoDateTime
  gameRef: Ref|null  // Accepted only ("Watch the Game").
}   <135>
ChallengeCreateData = {
  code: ChallengeCode
  url: url  // Absolute: `${appOrigin()}/join/<code>`.
  expiresAt: IsoDateTime
  challenge: ChallengePublic
}   <159>
ChallengeAcceptData = {
  gameRef: Ref
  you: Color  // The accepting player's colour.
  rated: bool  // After the pair cap.
}   <169>
// 409 `conflict` from CHL-3/4/5: `gameRef` with `already_started` and `already_in_game`.
ChallengeConflictDetails = { reason: "already_started"|"own_link"|"already_in_game"; gameRef?: Ref }   <180>
// 410 `gone` from CHL-3/4.
ChallengeGoneDetails = { reason: "expired"|"cancelled"|"declined"|"creator_unavailable" }   <187>
// 429 `rate_limited` from CHL-1: the burst window (`minute`) or the durable daily cap (`day`, reason registered).
PlayRateLimitDetails = { window: "minute"|"day"; reason?: "challenge_daily_limit"|"share_daily_limit" }   <191>
```

#### coach.ts

```text
// A board square, `a1`…`h8`.
Square = str /^[a-h][1-8]$/   <17>
// A chip / suggestion key: lowercase words joined by `_`, `-` or `:`.
CoachChipKey = str /^[a-z0-9]+(?:[_:-][a-z0-9]+)*$/≤32   <24>
CoachScope = "game"|"general"   <28>
CoachKind = "chip"|"typed"|"whatif"|"explain"   <33>
FallbackReason = "unverified"|"timeout"|"upstream"|"refusal"|"engine_unavailable"|"paused"   <42>
// The engine's best line from a position: the fallback answer, the paywall's "engine line" and the hint source.
EngineLine = {
  fen: str 1..100
  moveNo: int≥1
  sideToMove: "w"|"b"
  san: [str 1..10]{1..8}
  uci: [Uci]{1..8}
  evalText: str≤8  // "+2.7", "−0.6", "M3", "−M2" (White's view; U+2212 or ASCII minus).
}   <46>
// The viewer's fair-use position. `scope` = the cap that is reached (state `reached`), or the nearest one (`low`), else null. Trialists are metered per trial, members per calendar month in their time zone. `resetsAt` = the next local midnight (day), the 1st o…
CoachQuota = {
  state: "ok"|"low"|"reached"|"ended"
  scope: ("day"|"month"|"trial"|"cost")|null
  period: "month"|"trial"
  remainingToday: int≥0
  remainingPeriod: int≥0
  resetsAt: IsoDateTime
  label: str≤60
}   <67>
// `details` of a 429 `fair_use_limit` (the envelope also carries `retryAfterSec`, seconds until `resetsAt`).
CoachFairUseDetails = { resetsAt: IsoDateTime; scope: "day"|"month"|"trial"|"cost" }   <79>
// What an answer draws on the board ("Show on board"): ≤ 4 arrows, ≤ 6 squares, and the line it talks about.
Annotation = {
  arrows: [{ from: Square; to: Square; tone: "pv-1"|"pv-2"|"neutral"|"bad" }]{0..4}
  squares: [Square]{0..6}
  line: { fen: str 1..100; san: [str 1..10]{0..8}; uci: [Uci]{0..8} }|null
}   <89>
CoachMessageStatus = "streaming"|"complete"|"fallback"|"failed"|"aborted"   <97>
CoachRating = "up"|"down"   <100>
CoachFallbackView = { reason: FallbackReason; text: str≤300; engineLine: EngineLine|null }   <110>
// A move the verifier resolved in a sentence and where the facts vouch for it (frame `checks[]`, stored `c`).
CoachCheck = { san: str 1..10; source: "game"|"engine"|"tool"|"whatif" }   <119>
// A coach answer's sentence: P3's Sentence plus `c`, the moves the server's verifier checked in it. The client marks a move chip "checked" only when its SAN is in `c`; rows written before FIX-3 carry none.
CoachSentence = { t: str≤400; v: bool; c?: [CoachCheck]{0..12} }   <125>
// One message of a thread. A user message has `role: "user"`, its question in `text` and no sentences.
CoachMessageView = {
  ref: Ref
  role: "user"|"coach"
  kind: CoachKind
  status: CoachMessageStatus
  ply: int≥0|null
  text: str≤4000|null
  sentences: [CoachSentence]{0..24}
  verified: bool
  fallback: CoachFallbackView|null
  annotations: Annotation|null
  rating: CoachRating|null
  createdAt: IsoDateTime
  retryable?: bool  // Round 11 (judge 13): CO-4 can answer this message again (a fallback, failed or stopped answer of the current prompt version, with its question). Absent (an older server) reads as true; the page shows Try again only wh…
}   <129>
CoachSuggestion = { key: CoachChipKey; label: str 1..80 }   <151>
PlyView = {
  ply: int≥0
  position: {
    fen: str 1..100
    sideToMove: "w"|"b"
    orient: "w"|"b"
    lastMove: { from: Square; to: Square; san: str 1..10 }|null
    label: str≤80  // "After 18…Bg3 · White to move".
  }
  explain: {
    ply: int≥0
    san: str 1..10
    judgement: str≤16  // The review's judgement key (`miss`, `blunder`, …).
    label: str≤24  // "Miss".
    question: str≤120  // The question the Explain button asks.
    cached: bool  // A stored verified explanation exists (CO-3 streams it with `meta.model: "stored"`).
  }|null
  starter: { sentences: [str≤300]{0..3} }|null
  suggestions: [CoachSuggestion]{0..4}
  engineLine: EngineLine|null
}   <154>
// The ply-free context: `qk.coach.context({scope, gameRef?})`.
CoachContext = {
  scope: CoachScope
  thread: { ref: Ref; title: str≤120 }|null
  messages: [CoachMessageView]{0..20}
  nextCursor: str≤256|null
  game: {
    ref: Ref
    opponentName: str≤100
    userName?: str≤120  // FIX-C (m6): the member's name as the review shows it (an imported game's own handle); absent → the account name.
    userRating?: int 0..4000|null  // The player bars' ratings ("tal_fan_77 1203 · Black"); null when the game has none.
    opponentRating?: int 0..4000|null
    userRatingLabel?: str≤12  // The bars' labels by the review's rule ("1203?" provisional, "≈800" a bot); absent → the plain number.
    opponentRatingLabel?: str≤12
    userColor: "w"|"b"
    result: str≤16
    openingName: str≤120|null
  }|null  // Game threads only. `opponentName` is rendered from the database and never sent to the model.
  latestGame?: {
    opponentName: str≤100
    userName?: str≤120
    userRating: int 0..4000|null
    opponentRating: int 0..4000|null
    userRatingLabel?: str≤12
    opponentRatingLabel?: str≤12
    userColor: "w"|"b"
  }|null  // General thread only: the player bars of the board's game (the newest analysed one). UI only, never sent to the model; null when the member has none.
  analysis: { status: "done"|"running"|"failed"|"none"; gradedPlies: int≥0; totalPlies: int≥0 }
  quota: CoachQuota
  limits: { questionMaxChars: 500 }
  plyView?: PlyView  // Present iff the request named `ply`.
}   <201>
// The older page: items oldest → newest; `nextCursor` null when there is nothing older.
CoachThreadPage = { items: [CoachMessageView]{0..30}; nextCursor: str≤256|null }   <271>
CoachAsk strict = {
  clientId: UUID  // Idempotency: the USER row's `(userId, clientId)` partial unique, inserted before any model call.
  scope?: CoachScope="game"
  threadRef?: Ref
  gameRef?: Ref
  ply?: int 0..1000
  kind: CoachKind
  chipKey?: CoachChipKey
  question: str 1..500
  whatIfUci?: Uci
}   <281>
CoachMetaFrame = {
  threadRef: Ref
  userMessageRef: Ref
  coachMessageRef: Ref
  model: "llm"|"stored"|"template"  // `llm` = a model call; `stored` = a stored verified explanation; `template` = no model (paused, engine line).
  replay: bool  // An idempotent repeat or a reused chip answer.
}   <311>
CoachStatusFrame = { phase: "thinking"|"engine"|"writing"|"rechecking"; label?: str≤80 }   <320>
CoachSentenceFrame = {
  i: int≥0
  text: str 1..400
  verified: true  // Only verified sentences are ever sent (R-VER-01).
  checks: [CoachCheck]{0..12}
}   <324>
CoachAnnotationFrame = {
  arrows: [{ from: Square; to: Square; tone: "pv-1"|"pv-2"|"neutral"|"bad" }]{0..4}
  squares: [Square]{0..6}
  line: { fen: str 1..100; san: [str 1..10]{0..8}; uci: [Uci]{0..8} }|null
  i: int≥0
}   <331>
CoachRetractFrame = { fromIndex: int≥0; reason: "unverified" }   <332>
CoachDoneFrame = {
  verified: bool
  counted: bool  // The question counter went up: only a model-written answer that `done` closes.
  truncated: bool
  stopped: bool
}   <333>
CoachErrorFrame = { code: "upstream_error"|"upstream_timeout"|"internal"; retryable: bool }   <340>
CoachStreamEvent = { event: "meta"; data: CoachMetaFrame } | { event: "status"; data: CoachStatusFrame } | { event: "sentence"; data: CoachSentenceFrame } | { event: "annotation"; data: CoachAnnotationFrame } | { event: "retract"; data: CoachRetractFrame } | { event: "fallback"; data: CoachFallbackView } | { event: "quota"; data: CoachQuota } | { event: "done"; data: CoachDoneFrame } | { event: "error"; data: CoachErrorFrame }   <342>
// `{}`; an empty body is accepted too (the client may POST without one). Unknown keys are a 400.
CoachRetryBody strict = {  }   <427>
CoachHint strict = { fen: str 1..100; level: 1 | 2; bestUci: Uci; pv: [Uci]{0..6} }   <431>
CoachHintResponse = { text: str 1..200; verified: bool; highlight: [Square]{0..2} }   <439>
CoachFeedback strict = { rating: CoachRating; reason?: "wrong_move"|"wrong_eval"|"unclear"|"other"; note?: str≤300 }   <449>
CoachSuggestions = { suggestions: [CoachSuggestion]{0..4} }   <460>
```

#### consent.ts

```text
ConsentSource = "banner"|"settings"   <15>
ConsentMethod = "accept_all"|"reject"|"save"   <18>
// The anonymous id kept in the cookie for a signed-out visitor (16 URL-safe characters).
ConsentAnonId = str /^[A-Za-z0-9_-]{16}$/   <22>
// The stored choice (user_settings.consent, ≈ 120 B; @repo/db/json consent.ts re-exports it).
ConsentV1 = { v: 1; analytics: bool; replay: bool; marketing: bool; at: IsoDateTime; source: ConsentSource }   <25>
ConsentRequest = {
  v: 1
  analytics: bool
  replay: bool
  marketing: bool
  method: ConsentMethod
  source: ConsentSource
  anonId?: ConsentAnonId  // From the cookie when signed out.
}   <35>
// PUT and GET. `null` = no stored choice (signed out, or none yet).
ConsentResponse = { consent: ConsentV1|null }   <48>
```

#### contact.ts

```text
ContactTopic = "billing"|"importing"|"coach"|"bug"|"other"   <9>
ContactRequest = {
  name: str 1..120
  email: str≤254
  topic: ContactTopic
  message: str 10..5000
  website?: str≤200  // Honeypot; must be empty.
  context?: { path?: str /^\/.*/≤200; ref?: str /^[A-Za-z0-9_-]{1,64}$/ }
}   <41>
ContactReference = str /^RC-\d{5,}$/   <57>
ContactResponse = { reference: ContactReference }   <59>
```

#### feedback.ts

```text
FeedbackRequest = {
  eventId?: str /^[0-9a-f]{32}$/  // The Sentry event id of the error the visitor saw (32 lowercase hex characters).
  message?: str≤2000=""
  path: str /^\/.*/≤200
}   <9>
```

#### games.ts

```text
EndMethod = "checkmate"|"resignation"|"timeout"|"timeout_vs_insufficient"|"stalemate"|"threefold"|"fifty_move"|"insufficient_material"|"agreement"|"abandoned"|"aborted"   <?>
TimeControl = {
  initialSeconds: int 15..10800  // 15 s (fixtures) … 3 h.
  incrementSeconds: int 0..180
}|null   <34>
// Where a bot game starts. `random_position` is the legacy default of create-ai-game.
GameStart = { kind: "initial" } | { kind: "random_position" } | { kind: "legend"; legendRef: Ref } | { kind: "position"; positionRef: Ref } | { kind: "opening"; openingRef: Ref } | { kind: "legend_position"; slug: Slug } | { kind: "shared"; code: ShareCode }   <44>
LegendEntry = "catalogue"|"detail"|"legend"|"next"|"home"|"onboarding"|"lesson"|"playhub"   <64>
GameCreateBody = {
  mode: "BOT"|"LEGEND_BOT"  // LEGEND_BOT → 400 validation_failed {details.reason: "mode_not_available"} until P8's flag.
  start?: GameStart={"kind":"random_position"}
  color?: "w"|"b"|"random"|"auto"="auto"  // auto = legacy rule: the opening's side / the legend's side / the side to move.
  botElo?: int 400..2200  // Default from the viewer's rating.
  tc?: TimeControl={"initialSeconds":600,"incrementSeconds":0}
  parentGameRef?: Ref
  reason?: "new"|"rematch"|"restart"|"next"="new"  // rematch: colours swapped vs the parent; restart: same colour, parent aborted if < 2 plies. P8 adds `next` (the next practice position; `LEGEND_BOT` only).
  entry?: LegendEntry  // P8: `LEGEND_BOT` only; stored in `meta.entry`.
}   <71>
GameStatusWire = "WAITING_FOR_OPPONENT"|"IN_PROGRESS"|"COMPLETED"|"ABORTED"|"CANCELLED"|"EXPIRED"   <115>
// P8: the reveal after a legend practice game ends.
LegendCompleteExtra = {
  foundLegendMove: bool|null  // null when the member played the non-hero side or the engine moved first.
  legendMoveSan: str≤16|null  // Revealed now: "24.Rxd4".
  userFirstSan: str≤16|null  // "24.Qc1".
  legendMateMove: int|null
  teaserKey: "found"|"different"|"other_side"|"graded"
  next: { slug: Slug; title: str≤80 }|null
}   <119>
// P8: `GameSnapshot.legend`, present iff the game's DB mode is `LEGEND_BOT`. No spoiler: the legend's move from the position is revealed only by `complete`.
LegendBlock = {
  slug: Slug
  heroName: str≤40  // "Kasparov", "Topalov".
  opponentName: str≤40
  heroSide: "w"|"b"  // The hero's side in the position. A rematch flips the member's colour, so "as <name>" follows this, not the member.
  heroLiving: bool
  legend: { slug: Slug; short: str≤20 }|null
  seriesNo: int≥1
  entry: LegendEntry
  next: { slug: Slug; title: str≤80 }|null
  reveal?: LegendCompleteExtra  // fix-r14b item 10: a FINISHED game's PLAY-4 reveal, as `complete` answered it, so the result card keeps "You didn't play a move. Morphy played 10.Nxb5 here." after a reload. Absent while the game is in progress (the sp…
}   <136>
// No `shareSig`: images of games come only from P3's shares.
GameSnapshot = {
  v: 2
  ref: Ref
  seq: int≥0
  serverNow: int≥0
  mode: "BOT"|"FRIEND"|"ONLINE"|"TOURNAMENT"
  rated: bool
  timeClass: "bullet"|"blitz"|"rapid"|"classical"|"untimed"
  tc: { initialMs: int≥0; incrementMs: int≥0; label: str≤12 }|null
  header: { left: str≤160; right: str≤80 }
  position: { name: str≤120; event: str≤120|null; year: int|null; sideToMove: Color; afterLabel: str≤40|null; legendSide: Color|null }|null
  startFen: FenLoose
  startPly: int≥0
  prefix: { sans: str≤3200; startMoveNo: int≥1; startsBlack: bool }
  moves: str /^(?:[a-h][1-8][a-h][1-8][qrbn]?(?: [a-h][1-8][a-h][1-8][qrbn]?)*)?$/≤7200
  clocksMs: [int≥0]{0..1200}
  fen: FenLoose
  turn: Color
  inCheck: bool
  phase: "waiting"|"study"|"first_move"|"playing"|"ended"
  study: { endsAt: int≥0; ready: { w: bool; b: bool } }|null
  firstMove: { side: Color; deadlineAt: int≥0 }|null
  clocks: { w: int≥0; b: int≥0; run: Color|null; at: int≥0 }
  frozen: { since: int≥0; reason: "restart" }|null
  players: {
    w: {
      ref: Ref|null
      displayName: str 1..40
      initials: str≤3
      avatarUrl: str≤500|null
      rating: int|null
      isBot: bool
      online: bool
      graceEndsAt: int≥0|null
      ready?: bool
      provisional?: bool
    }
    b: {
      ref: Ref|null
      displayName: str 1..40
      initials: str≤3
      avatarUrl: str≤500|null
      rating: int|null
      isBot: bool
      online: bool
      graceEndsAt: int≥0|null
      ready?: bool
      provisional?: bool
    }
  }
  you: { role: "player"|"spectator"; color?: Color }
  drawOffer: { by: Color; ply: int≥0 }|null
  canOfferAtPly: { w: int≥0; b: int≥0 }
  rematch: { by: Color; expiresAt: int≥0; offersUsed: int≥0 }|null
  spectators: int≥0
  result: { winner: Color|null; method: EndMethod; ply: int≥0; endedAt: int≥0; abortedBy?: "w"|"b"|"timeout"|"stale"|"no_show" }|null
  bot?: { elo: int; name: str≤40 }
  rematchOf?: Ref
  stakes?: { win: int; draw: int; loss: int }|null
  tournament?: {
    slug: slug≤100
    name: str≤100
    endsAt: int≥0
    arenaClosed: bool
    place: int≥1|null
    of: int≥0
    points: int≥0|null
    fire: bool
  }|null
  staleAt?: int≥0
  friendSide?: Color
  status: GameStatusWire
  watchable: bool
  updatedAt: int≥0
  rev: int≥0
  legend?: LegendBlock
}   <157>
// 201.
GameCreateResponse = { game: GameSnapshot }   <170>
GameDetailResponse = { snapshot: GameSnapshot }   <173>
Assists = { hints: int 0..10000; undos: int 0..10000 }   <177>
// JSON or text/plain (sendBeacon), ≤ 8 KB. 204 on success and when the rev guard skips the write.
CheckpointBody = { rev: int≥1; moves: [Uci]{0..400}; clocksMs: [int≥0]{0..400}; assists: Assists }   <185>
CompleteResult = "w"|"b"|"draw"|"aborted"   <195>
// ≤ 16 KB. The server adjudicates: board-verifiable endings must match the moves.
CompleteBody = {
  rev: int≥0
  moves: [Uci]{0..400}
  clocksMs: [int≥0]{0..400}
  result: CompleteResult
  method: EndMethod
  assists: Assists
  endedAtClient: int≥0  // Client epoch ms (informational; the server stamps endedAt).
  finalClocksMs?: { w: int≥0; b: int≥0 }  // fix-r5 F8 (staging 2026-12-16: a reopened game read 14:45 where the clock stood at 14:18 at the resignation): both clocks when the game ended, the side to move's thinking time included. Optional (an older client omits…
}   <199>
// The analysis seed of a finished game: the game-over card writes it into `qk.review.status(ref)`. A fresh finish answers `queued` (≥ 6 plies) or `skipped` (shorter, or aborted); an idempotent replay answers the game's current `analysisStatus` (`none` for a g…
CompleteAnalysis = {
  status: AnalysisStatusWire
  etaSec: int≥0|null  // Seconds until the review is likely ready; null when not queued.
}   <224>
// 200. An already finished game answers its stored result with `Idempotent-Replayed: true`.
CompleteResponse = {
  status: "COMPLETED"|"ABORTED"
  outcome: "WHITE"|"BLACK"|"DRAW"|"NONE"
  method: EndMethod
  analysis: CompleteAnalysis
  comparison: LegendSummaryDTO|null  // The legend block of a legend-bot game, from the facts the same `complete` writes; null for every other game.
  legend?: LegendCompleteExtra  // P8: `LEGEND_BOT` games only.
}   <233>
// `GET /api/games/[ref]/pgn` body: PGN text (`text/x-chess-pgn`), attachment, `private, no-store`.
PgnText = str   <249>
GameResultFilter = "win"|"loss"|"draw"   <252>
// One archive row. Dates come from `game_players."endedAt"`; the label is rendered in `viewer.timeZone ?? "UTC"`.
GameRowDTO = {
  ref: Ref
  color: Color
  result: GameResultFilter
  opponent: { name: str 1..120; rating: int|null; kind: PlayerKind; provisional?: bool }  // fix-r6 (staging 6065f6db m8: "TestPool22 E2E (2056)" for a "2056?" player): `provisional` marks a member opponent who had fewer than 5 rated games in the game's pool when it started (the review cards' rule); absent ot…
  headline: str≤80|null  // The review headline ("Missed Rxf5 · move 19"); null until done.
  opening: Opening|null
  positionTitle: str≤160|null  // A legend or opening position's title, for games that started from one.
  tc: { label: str≤40; timeClass: ("bullet"|"blitz"|"rapid"|"classical"|"untimed")|null }
  playedAt: IsoDateTime
  playedAtLabel: str≤40
  ratingDelta: int|null  // P9 fills it; null in P3 (rendered "—").
  source: GameSourceWire
  finalFen: FenLoose  // `games.fen`: the final position (the aside's static board).
  analysisStatus: AnalysisStatusWire
  momentsCount: int 0..3
  accuracy: int 0..100|null
  hasComparison: bool  // A legend game with a comparison row (the Compare button and the `C` key).
}   <291>
GamesListResponse = [GameRowDTO]{0..30}   <321>
// fix-r13 item 1: `meta.selected` when the request named `sel` (the row, and whether the current filter shows it).
GamesSelected = { row: GameRowDTO; inFilter: bool }|null   <325>
// G1 `meta`. Page 1 (no cursor) and `limit=0` carry `filteredTotal` and `counts`; later pages only `nextCursor`. The cursor is opaque base64url `[1, endedAt ISO, gameId]` (cursor.ts).
GamesPageMeta = {
  nextCursor: str|null
  filteredTotal?: int≥0
  counts?: { all: int≥0; replay?: int≥0; chesscom?: int≥0; lichess?: int≥0 }  // `all` since P3; the per-source tab counts since P4 (optional: an older handler sends `all` only).
  selected?: GamesSelected  // fix-r13: present when the request named `sel`.
}   <332>
```

#### home.ts

```text
GameResultW = "win"|"loss"|"draw"   <12>
HomeContinue = {
  kind: "moments"|"clean"|"analysing"  // `moments`: the first key moment on the board; `clean`: no moments ("Clean game · accuracy 92"); `analysing`.
  gameRef: Ref
  fen: FenLoose  // The position before the first key moment (replayed on the server), else the final position.
  orient: Color
  lastMove: LastMove|null
  opponent: str≤40
  opponentRating: int|null
  result: GameResultW
  endMove: int≥0  // "You lost on move 28."
  openingName: str≤120|null
  whenLabel: str≤16  // "today", "yesterday", "Oct 27".
  keyMomentCount: int 0..3
  accuracy: int 0..100|null
  analysis: { status: "queued"|"running"|"done"|"failed"; done: int≥0; total: int≥0 }
}   <15>
// `new_user`: the featured legend position ("Play the Opera Game", `/position/[ref]` until P8).
HomeStartHere = { href: str /^\/.*/≤200; fen: FenLoose; orient: Color; title: str≤80; blurb: str≤300; ariaLabel: str≤160 }   <42>
HomeBankThumb = { cardRef: ItemKey; fen: FenLoose; orient: Color; label: str≤120 }   <52>
HomeBank = {
  due: int≥0
  total: int≥0
  estMin: int≥0  // "Review 4 · About 3 min": round(0.75 n), min 1.
  topTheme: { label: str≤40; n: int≥0; source?: "weakness"|"profile"|"bank"|"phase" }|null  // "Loose pieces is your most common mistake (7 in bank)." P6 adds the optional `source`: `weakness` = the top row of a READY profile that compares the member with the rating band ("Missed forks is your top weakness (12 …
  thumbs: [HomeBankThumb]{0..4}
  nextBatch: NextBatch|null
}   <55>
HomeWeek = {
  days: [bool]{7..7}  // Monday → Sunday of the local week: played or trained that day.
  games: int≥0
  puzzles: int≥0
  aria: str≤120  // "Played Monday to Thursday this week".
}   <77>
HomeRecentGame = {
  gameRef: Ref
  result: GameResultW
  opponent: str≤40
  opponentRating: int|null
  chip: str≤80|null  // `GamePlayer.headline` ("Missed Rxf5 · move 19").
  dateLabel: str≤16
}   <87>
// P4's import status, reduced to the Home row ("IMPORTING 212 / 480 GAMES · Chess.com · about 2 min left").
HomeImport = { provider: "chesscom"|"lichess"; imported: int≥0; total: int≥0|null; etaSec: int≥0|null }   <99>
// P9: the Home rating lines. `headline` is the header stat ("Blitz 1184", "Blitz 1102?" while provisional); `week` is the This-week line ("Blitz 1176 → 1184 since Monday"), null without a rated game of the headline pool this local week.
HomeRatingLabel = { headline: str≤24; week: str≤48|null }   <112>
HomeData = {
  state: "populated"|"new_user"
  greeting: { part: "morning"|"afternoon"|"evening"; name: str≤40 }
  stats: {
    gamesThisWeek: int≥0
    ratingLabel?: HomeRatingLabel|null  // P9: present only while `play-hub-v3` is on for the viewer; null hides the stat (no rating row and no seed). Optional for version skew.
  }
  continue: HomeContinue|null
  startHere: HomeStartHere|null
  bank: HomeBank
  week: HomeWeek
  recent: [HomeRecentGame]{0..8}
  import: HomeImport|null
  hasLinkedAccount: bool
}   <118>
```

#### import.ts

```text
// The newest imported game's review (Done / Home "first review" card).
FirstReview = { gameRef: Ref; analysisStatus: AnalysisStatusWire; momentsCount: int≥0|null }   <14>
// ACC-7. `firstReview` comes from the newest run that has a `firstGameId`.
ImportStatusData = { runs: [RunView]{0..5}; firstReview: FirstReview|null }   <22>
// ACC-8 has no body; an empty or `{}` body is accepted.
RetryImportBody strict = {  }   <33>
RetryImportData = { run: RunView }   <35>
```

#### learn.ts

```text
LessonStatusWire = "not_started"|"in_progress"|"completed"   <15>
Stars = int 0..3   <18>
LessonProgressSummary = {
  legends: [{
    legendSlug: Slug
    legendShort: str≤20  // "Morphy".
    done: int≥0
    total: int≥0
    nextSlug: Slug|null
    lessons: [{ slug: Slug; status: LessonStatusWire; bestStars: Stars }]
  }]
}   <20>
CheckpointResult = "first_try"|"after_wrong"|"hint"|"shown"   <45>
LessonEvent = { type: "start"; seq: int 1..2000; resume: bool; contentVersion: int≥1 } | { type: "checkpoint"; seq: int 1..2000; ply: int 1..600; result: CheckpointResult } | { type: "position"; seq: int 1..2000; ply: int 0..600 } | { type: "complete"; seq: int 1..2000; hints: int 0..20; shown: int 0..20; firstTry: int 0..20; durationMs: int 0..14400000 }   <48>
LessonProgressBody strict = {
  runId: UUID
  events: [LessonEvent]{1..20}  // Ordered by seq; the server sorts defensively.
}   <63>
LessonProgressOut = {
  status: LessonStatusWire
  lastPly: int|null
  stars: int 1..3|null  // Set once this run completed.
  bestStars: Stars
  attempts: int≥0
  milestone: ("first_lesson")|null
  next: { slug: Slug; title: str≤80; legendShort: str≤20 }|null
  planDone: int≥0  // P5's plan bitmask after this write (the hub patches without a refetch).
}   <70>
DrillCompleteBody strict = {
  clientAttemptId: UUID
  mistakes: int 0..50
  hintsUsed: int 0..20
  timeMs: int 0..3600000
  reviewedAt: IsoDateTime  // Client clock, clamped to [now − 7 d, now + 5 min] like P5.
}   <92>
DrillCompleteOut = {
  card: {
    ref: str≤40
    due: IsoDateTime
    dueLabel: str≤40  // "Fri 08:00".
    created: bool
    rescheduled: bool
  }
}   <102>
// `getDrill(slug)`: the line drill's script. The line is the script; no engine.
OpeningDrill = {
  slug: Slug
  eco: str /^[A-E]\d{2}$/
  name: str≤200
  startFen: str≤100
  userColor: Color
  plies: { san: [str≤10]; uci: [str≤5]; fens: [str≤100] }
  ideas: [str≤200|null]
  intro: str≤400  // The ECO family description (`lib/catalog/eco.ts`): the drill's intro idea.
}   <120>
```

#### legend.ts

```text
// One board cue. Loose: authored JSON may carry presentation keys a newer player understands.
ExplanationVisual = {
  type: "highlight"|"arrow"|"showMove"|"clearVisuals"|"resetBoard"|"undoMoves"|"annotateSquare"|"annotate"|"showEvalBar"
  squares?: [str]
  color?: str
  from?: str
  to?: str
  san?: str
  count?: num
  square?: str
  symbol?: str
  icon?: str
  score?: num
  description?: str
  triggerTime?: num
}   <42>
ExplanationSegment = {
  visuals: [ExplanationVisual]
  narration: str
  startTime: num≥0  // Seconds into the audio.
  endTime: num≥0
}   <59>
StaticExplanation = {
  fen: str
  segments: [ExplanationSegment]
  audioFile?: str
  alignment?: { words: [str]; startTimes: [num]; endTimes: [num] }
  generatedAt?: str
}   <68>
// One table row of the Your Moves / the legend's Moves tabs: "12." · White · Black · mark (yours only).
LegendLineRow = {
  n: str /^[1-9]\d{0,3}\.$/
  w: str≤10|null
  b: str≤10|null
  mark: LegendRowMark  // `match` both sides matched the legend, `split` the row of the divergence, `none` after it (or the legend's own rows).
}   <81>
LegendLine = {
  uci: str≤720  // UCI from `startPly`, space-separated (the board steps along it).
  rows: [LegendLineRow]{0..61}
}   <90>
// play-b F6's LegendComparisonDTO with `hasExplanation` in place of `staticExplanation`, `evalAtDivergence` added, and lowercase statuses.
LegendCompareDTO = {
  v: 1
  ref: Ref
  status: ComparisonStatusWire
  attempts: int 0..3  // Compute attempts used (A9b; 410 after LEGEND_COMPUTE_MAX_ATTEMPTS).
  analysisStatus: AnalysisStatusWire  // The client sends A9b once only when the game's analysis is done and the evals are missing.
  legend: {
    name: str 1..40  // "Morphy" (≤ 40, `ComparisonFactsV1.historicalName`).
    fullName: str 1..120  // "Paul Morphy".
    year: int 1400..2100|null
    title: str≤160  // "Opera Game, Paris 1858".
    positionRef: Ref
  }
  you: Color
  players: { w: ReviewPlayerCard; b: ReviewPlayerCard }
  startFen: FenLoose
  startPly: int≥0
  matched: int≥0
  compared: int≥0
  divergence: {
    ply: int≥0
    moveLabel: MoveLabel
    by: DivergenceBy
    userUci: Uci
    userSan: San
    legendUci: Uci
    legendSan: San
    fenBefore: FenLoose  // The position both moves were played from (the board's default view, with the two arrows).
  }|null
  evalAtDivergence: { userWin: num 0..100; legendWin: num 0..100 }|null  // Member-POV Win% after each move at the pass-2 budget; null until LEGEND_COMPARE (or pass 2) fills it.
  legendResult: LegendResult
  legendTotalMoves: int≥1|null
  userResult: "win"|"loss"|"draw"
  summaryLine: str≤200  // "You matched 2 of 3 moves, then left his path with 12.Ba4."
  paragraph: str≤600  // The template comparison paragraph of the Explanation tab.
  outcomeLine: str≤120  // "Morphy won this; you drew."
  yourLine: LegendLine
  legendLine: LegendLine
  practice: {
    ply: int≥0  // The divergence ply, or the last compared ply when the member followed the legend.
    href: str /^\/practice\?.*/
    botElo: int 400..3200
  }
  hasExplanation: bool
  explanation: StaticExplanation|null  // Present only with `?include=explanation` and when `hasExplanation`.
  audioUrl: url|null  // `chess_positions."explanationAudioUrl"`; `preload="none"`, loaded on Play.
  updatedAt: IsoDateTime
}   <101>
LegendComputeBody strict = {  }   <167>
LegendComputeResponse = { status: "computing" }   <170>
```

#### me.ts

```text
// P10 appended "paused".
MembershipState = "member"|"trial"|"grace"|"cancelling"|"lapsed"|"none"|"paused"   <8>
PaymentIssue = {
  state: "banner"|"last_day"|"expired"
  accessEndsAt: IsoDateTime  // currentPeriodEnd
  accessEndsAtLabel: str  // "Nov 12", formatted on the server in UTC.
}   <11>
SubscriptionStatus = "pending"|"active"|"on_hold"|"paused"|"cancelled"|"failed"|"expired"|"past_due"   <20>
TrialState = { active: bool; used: bool; endsAt: IsoDateTime|null; daysLeft: int≥1|null; eligible: bool }   <23>
Entitlement = {
  state: MembershipState
  member: bool  // What route({ auth: "member" }) decides: entitled || admin || paywall off.
  entitled: bool  // Billing truth only.
  paywall: bool  // BILLING_PAYWALL !== "off".
  planKey: ("monthly"|"yearly"|"lifetime")|null
  interval: ("month"|"year")|null
  priceCents: int|null
  status: SubscriptionStatus|null
  currentPeriodEnd: IsoDateTime|null
  cancelAtPeriodEnd: bool
  trial: TrialState
  paymentIssue: PaymentIssue|null
  hasBillingPortal: bool
}   <32>
// P4 adds user.timeZone.
MeUser = {
  ref: Ref
  code: str
  name: str≤120
  email: str  // The viewer's own email only.
  avatarUrl: str|null
  role: "user"|"admin"
  onboarded: bool
  ratingLabel: str|null  // "Blitz 1184" | "Rapid 1320" | null
  timeZone?: str≤64  // P4 (R-03): IANA zone, default "UTC". Optional until every /api/me writer sends it.
}   <53>
// P4: one linked account in the viewer payload (≤ 2).
MeAccount = { provider: ProviderSlug; username: str≤40; status: LinkViewStatus; lastSyncAt: IsoDateTime|null }   <70>
// P4: the active import run, or one that finished in the last 24 h (null otherwise).
MeImport = { ref: Ref; provider: ProviderSlug; status: ImportRunStatus; phase: ImportPhaseSchema|null; imported: int≥0; total: int≥0|null }   <79>
// GET /api/me. P4 adds onboarding, accounts and import (optional first: additive, consistency R-03); P5 badges.
MeData = {
  user: MeUser
  entitlement: Entitlement
  flags: map<str, bool>
  buildId: str
  onboarding?: OnboardingView
  accounts?: [MeAccount]{0..2}
  import?: MeImport|null
  badges?: Badges
}   <93>
```

#### notifications.ts

```text
PushPlatform = "web"|"ios_pwa"|"android"|"desktop"   <13>
// ME-9b `POST /api/me/push-subscriptions` (upsert by endpoint; `oldEndpoint` from `pushsubscriptionchange`).
PushSubscriptionBody strict = {
  endpoint: url≤1024
  keys: { p256dh: str 1..120; auth: str 1..40 }
  platform: PushPlatform
  userAgent?: str≤200
  oldEndpoint?: url≤1024
}   <22>
// ME-9b 201. `nextReminderAt` = the next local reminder time when `mistakes_due.push` is on.
PushSubscriptionCreated = { id: Ref; nextReminderAt: IsoDateTime|null }   <32>
PushSubscriptionItem = {
  id: Ref
  platform: PushPlatform
  createdAt: IsoDateTime
  lastSuccessAt: IsoDateTime|null
  disabled: bool
  endpointHash: str /^[0-9a-f]{16}$/  // The endpoint's SHA-256 prefix (hex, 16): the client matches its own subscription without the list exposing URLs.
}   <35>
// ME-9a.
PushSubscriptionList = { items: [PushSubscriptionItem]{0..20} }   <47>
// ME-10b 202.
PushTestData = { notificationId: Ref }   <54>
// ME-18 `POST /api/push/clicked` (a beacon; `text/plain` JSON accepted).
PushClickedBody strict = { id: Ref; sig: str /^[A-Za-z0-9_-]+$/ 16..128 }   <66>
```

#### onboarding.ts

```text
// An IANA zone name the runtime knows ("Asia/Kolkata"), or "UTC".
TimeZone = str 1..64   <57>
OnboardingStep = "welcome"|"link"|"confirm"|"level"|"goals"|"plan"|"activating"|"done"   <61>
RatingBand = "new_to_chess"|"under_800"|"r800_1200"|"r1200_1600"|"r1600_2000"|"r2000_plus"   <64>
Goal = "stop_blundering"|"learn_openings"|"improve_endgames"|"study_legends"|"play_friends"   <67>
RatingBandSource = str /^(self|chesscom:(bullet|blitz|rapid|daily)|lichess:(bullet|blitz|rapid|classical|daily))$/≤24   <70>
DailyMinutesSchema = 5 | 10 | 20   <73>
// The steps a PATCH may name (`done` is reached only through `complete: true`).
PatchableStep = "welcome"|"link"|"confirm"|"level"|"goals"|"plan"|"activating"   <76>
// Every field optional; the step is monotonic on the server (it never moves backwards), so a retried or reordered PATCH is harmless. `complete: true` needs DB entitlement and cannot carry a step.
PatchOnboardingBody strict = {
  step?: PatchableStep
  ratingBand?: RatingBand|null
  ratingBandSource?: RatingBandSource
  initialRating?: int 100..3000
  goals?: [Goal]{0..5}
  dailyMinutes?: DailyMinutesSchema
  timeZone?: TimeZone
  complete?: true
}   <83>
// The onboarding state of the viewer (`/api/me` `onboarding`, the PATCH response, `LinkData.onboarding`).
OnboardingView = {
  step: OnboardingStep
  done: bool
  ratingBand: RatingBand|null
  ratingBandSource: str≤24|null
  initialRating: int|null
  goals: [Goal]
  dailyMinutes: DailyMinutesSchema|null
  onboardedAt: IsoDateTime|null
}   <102>
// ME-4 response: the state after the write, plus the stored zone (the client patches `qk.me().user.timeZone`).
PatchOnboardingData = { onboarding: OnboardingView; timeZone: str≤64 }   <115>
```

#### players.ts

```text
// A rating pool on the wire.
Pool = "bullet"|"blitz"|"rapid"|"classical"|"daily"   <12>
// A Replay Chess username as typed.
ReplayUsername = str /^[A-Za-z0-9][A-Za-z0-9_]{2,19}$/   <18>
PlayerHeadline strict = { label: str≤40; rating: int }   <25>
PlayerCard strict = { username: ReplayUsername; displayName: str≤24; initials: str≤2; avatarUrl: url≤500|null; headline: PlayerHeadline|null }   <27>
RatingHistory strict = {
  pool: Pool
  points: [tuple(int, int)]{0..60}
  first: int|null
  last: int|null
  peak: int|null
  peakAt: IsoDateTime|null
  delta: int|null
  aria: str≤200  // "blitz rating over 90 days, from 1146 to 1184, peak 1231"
}   <39>
MilestoneItem strict = {
  kind: str≤40
  key: str≤80
  title: str≤80
  detail: str≤160|null
  fen: str≤100|null
  href: str≤200|null
  progress: int
  target: int
  achievedAt: IsoDateTime|null
}   <55>
// PLY-5 / ME-21.
MilestonesData = { achieved: [MilestoneItem]{0..100}; next: [MilestoneItem]{0..20} }   <69>
// PLY-1. The same body for every caller; never contains viewer-specific data.
PlayerPublic strict = {
  player: {
    username: ReplayUsername
    displayName: str≤24
    initials: str≤2
    avatarUrl: url≤500|null
    headline: PlayerHeadline|null
    bio: str≤160|null
    countryCode: str 2..2|null
    joinedAt: IsoDateTime
    visibility: "public"|"private"
    ratings: map<Pool, { rating: int; peak: int; games: int; provisional: bool }>
    gamesTotal: int|null
    gamesImported?: int≥0|null
    linked: [{ provider: "chesscom"|"lichess"; username: str≤40; rating: int|null }]{0..2}
    ref: Ref
  }
  access: "full"|"limited"  // limited = PRIVATE target.
  overview: {
    defaultPool: Pool
    ratingHistory: RatingHistory|null
    recentGames: [GameRowDTO]{0..6}  // Replay games only.
    strengths: { costsMost: str≤80; clock: str≤80; strength: str≤80; href: str≤200 }|null
    strengthsProgress: { analysed: int; needed: 20 }
    milestones: [MilestoneItem]{0..4}
  }|null  // null when access = limited.
  states: { newUser: bool; notLinked: bool }
}   <78>
// PLY-7. Per-viewer bits, `no-store`.
PlayerViewer strict = {
  relation: "self"|"member"|"non_member"
  access: "full"|"limited"  // limited also when the target blocked the viewer (not revealed as such).
  canChallenge: bool
  blocked: bool  // The viewer blocked the target.
  presenceTicket: str≤400|null  // §8.8; null unless full + member viewer + not self.
  h2h: {
    w: int
    d: int
    l: int
    recent: [{ gameRef: Ref; playedAt: IsoDateTime }]{0..5}  // The report dialog's "optional game".
    last: { gameRef: Ref; summary: str≤120; playedAt: IsoDateTime; href: str≤200 }|null
  }|null
}   <123>
PlayerGamesData = [GameRowDTO]{0..30}   <166>
// `{ you, band, analysed }` per phase.
PhaseAcc strict = { you: num|null; band: num|null; analysed: int }   <176>
// PLY-4 / ME-20.
PlayerStatsDTO strict = {
  pool: Pool
  window: "90d"
  games: int
  wins: int
  draws: int
  losses: int
  statLine: str≤200|null  // Template.
  phases: { opening: PhaseAcc; middlegame: PhaseAcc; endgame: PhaseAcc }
  band: { lo: int; hi: int; label: str≤40 }|null
  pendingAnalysis: int
  highlights: {
    highest: { rating: int; at: IsoDateTime }|null
    bestWin: { opponent: str≤120; rating: int; gameRef: Ref; title: str≤20|null; at: IsoDateTime }|null
    bestStreak: { n: int; from: IsoDateTime; to: IsoDateTime }|null
    avgOpponent: int|null
  }
  byColour: { whiteScorePct: int|null; blackScorePct: int|null }
  enough: bool  // games >= STATS_MIN_GAMES
}   <182>
PlayerSearchData = { items: [PlayerCard]{0..8} }   <218>
```

#### position-share.ts

```text
SharePositionCreateBody strict = {
  positionSlug?: PositionSlug  // A practice position (the catalogue's FEN).
  fen?: FenLoose  // A raw position (compare view, analysis). Legality is checked on the server (422 illegal_position).
  sourceGameRef?: Ref  // A position from one of the viewer's own finished games, at `sourcePly`.
  sourcePly?: int 0..1000
  note?: str≤400
}   <27>
SharePositionCreateData = {
  code: ShareCode
  url: url  // Absolute: `${appOrigin()}/s/<code>`.
}   <46>
SharePublic = {
  code: ShareCode
  fen: FenLoose
  sideToMove: Color
  title: str≤80|null  // "Kasparov vs Topalov, 1999" · "From Martin's game" · null for a raw FEN.
  subtitle: str≤40|null  // "After 23…Qd6" · "Move 23 · White to move" · "White to move".
  themes: [str≤24]{0..4}
  note: str≤140|null
  sharer: { displayName: str≤40; username: Username|null; ref: Ref }|null  // Null when the sharer deleted their account or hid their name (`showUsername = false`).
  positionSlug: PositionSlug|null  // A practice position: "Play vs Bot" starts from it by slug.
  defaultTc: {
    initialSeconds: int≥0  // 15 s (fixtures) … 3 h.
    incrementSeconds: int≥0
  }
  imageVersion: int≥1
  createdAt: IsoDateTime
}   <57>
// 409 `conflict` from SP-1 (`live_game`: the source game is still in progress).
SharePositionConflictDetails = { reason: "live_game" }   <78>
// 410 `gone` from SP-2.
SharePositionGoneDetails = { reason: "revoked" }   <80>
```

#### practice.ts

```text
PracticeSource = "game"|"position"|"fen"   <47>
PracticeContextDTO = {
  source: PracticeSource
  fen: FenLoose
  sideToMove: Color
  humanColor: Color  // The side the user plays (the side to move unless the source says otherwise).
  title: str 1..160  // The serif h1: the plan or position title.
  fromLabel: str≤80|null  // "Practice · from move 12"; null for a bare FEN.
  botElo: int 400..3200
  backHref: str /^\/.*/  // Where Back goes: the review, the comparison or the position's page.
  compareHref: str /^\/review\/.*/|null  // Only for `?game=` on a legend game.
  planLine: str≤200|null  // The legend's plan line for the hint card, when known.
}   <50>
```

#### preferences.ts

```text
TcPreset = "1+0"|"2+1"|"3+0"|"3+2"|"5+0"|"5+3"|"10+0"|"15+10"|"30+0"   <37>
PlayTab = "legend"|"bot"|"friend"|"online"   <59>
BotStrength = 400 | 800 | 1200 | 1600 | 2000   <64>
// A colour choice as the hub writes it (the socket and the game API use "w" | "b" | "random").
ColorChoice = "white"|"random"|"black"   <68>
// The hub's remembered choices. Every leaf is optional: an absent leaf means "the hub's default".
PlayPrefs = {
  lastTab?: PlayTab
  tc?: TcPreset
  botStrength?: BotStrength
  friendStart?: "start"|"legend"
  friendRated?: bool
  onlinePosition?: "legend"|"start"
  colorBot?: ColorChoice
  colorOnline?: ColorChoice
}   <72>
BoardPrefs = {
  theme?: "graphite"|"walnut"|"sage"|"contrast"="graphite"
  coords?: "off"|"outside"|"inside"="inside"
  lastMove?: bool=true
  legalMoves?: bool=true
  orientation?: "auto"|"white"="auto"
  input?: "click"|"drag"|"both"="both"
  premove?: "off"|"one"|"three"="one"
  autoQueen?: bool=false
  tapConfirm?: bool=false
}   <92>
PiecesPrefs = {
  set?: "replaychess"="replaychess"
  shadow?: "classic"|"flat"="classic"
  size?: "standard"|"large"="standard"
  animation?: "off"|"fast"|"normal"="normal"
  materialDiff?: bool=true
}   <105>
SoundPrefs = { volume?: int 0..100=60; board?: bool=true; lowTimeTick?: bool=true; coachVoice?: bool=true; voiceRate?: "1"|"0.9"|"1.2"="1" }   <115>
AppearancePrefs = {
  theme?: "light"|"dark"|"system"="system"
  dimBoardInDark?: bool=true
  motion?: "system"|"reduce"|"full"="system"
  language?: "en"="en"
  singleKeyShortcuts?: bool=true  // P1's ShortcutsDialog switch, now synced.
}   <124>
NotificationChannels = {
  challenge?: { push?: bool=true; email?: bool=false }={"push":true,"email":false}
  tournament_start?: { push?: bool=true; email?: bool=true }={"push":true,"email":true}
  tournament_new?: { push?: bool=false; email?: bool=false }={"push":false,"email":false}
  review_ready?: { push?: bool=true; email?: bool=false }={"push":true,"email":false}
  mistakes_due?: { push?: bool=true; email?: bool=false }={"push":true,"email":false}
  weekly_progress?: { push?: bool=false; email?: bool=true }={"push":false,"email":true}
  product_news?: { push?: bool=false; email?: bool=false }={"push":false,"email":false}
}   <142>
ReminderTime = "08:00"|"13:00"|"19:00"|"21:30" | str /^([01]\d|2[0-3]):[0-5]\d$/   <158>
NotificationPrefs = {
  channels?: NotificationChannels=…
  reminderTime?: ReminderTime="19:00"
  quietHours?: { enabled?: bool=true; start?: "22:00"="22:00"; end?: "08:00"="08:00" }={"enabled":true,"start":"22:00","end":"08:00"}
}   <160>
PreferencesV1 = {
  v?: 1=1
  board?: BoardPrefs=…
  pieces?: PiecesPrefs=…
  sound?: SoundPrefs=…
  appearance?: AppearancePrefs=…
  notifications?: NotificationPrefs=…
  play?: PlayPrefs={}
}   <175>
// A `play` leaf in a patch: a value sets it, `null` resets it to the hub default (the stored leaf is removed), absent leaves it alone.
PlayPrefsPatch = {
  lastTab?: PlayTab|null
  tc?: TcPreset|null
  botStrength?: BotStrength|null
  friendStart?: ("start"|"legend")|null
  friendRated?: bool|null
  onlinePosition?: ("legend"|"start")|null
  colorBot?: ColorChoice|null
  colorOnline?: ColorChoice|null
}   <190>
BoardPrefsPatch = {
  theme?: "graphite"|"walnut"|"sage"|"contrast"
  coords?: "off"|"outside"|"inside"
  lastMove?: bool
  legalMoves?: bool
  orientation?: "auto"|"white"
  input?: "click"|"drag"|"both"
  premove?: "off"|"one"|"three"
  autoQueen?: bool
  tapConfirm?: bool
}   <204>
PiecesPrefsPatch = {
  set?: "replaychess"
  shadow?: "classic"|"flat"
  size?: "standard"|"large"
  animation?: "off"|"fast"|"normal"
  materialDiff?: bool
}   <215>
SoundPrefsPatch = { volume?: int 0..100; board?: bool; lowTimeTick?: bool; coachVoice?: bool; voiceRate?: "1"|"0.9"|"1.2" }   <222>
AppearancePrefsPatch = {
  theme?: "light"|"dark"|"system"
  dimBoardInDark?: bool
  motion?: "system"|"reduce"|"full"
  language?: "en"
  singleKeyShortcuts?: bool  // P1's ShortcutsDialog switch, now synced.
}   <229>
NotificationPrefsPatch = {
  channels?: {
    challenge?: { push?: bool; email?: bool }
    tournament_start?: { push?: bool; email?: bool }
    tournament_new?: { push?: bool; email?: bool }
    review_ready?: { push?: bool; email?: bool }
    mistakes_due?: { push?: bool; email?: bool }
    weekly_progress?: { push?: bool; email?: bool }
    product_news?: { push?: bool; email?: bool }
  }
  reminderTime?: ReminderTime
  quietHours?: { enabled?: bool }
}   <237>
// Deep partial of every section. Unknown sections and keys are stripped (not refused). `play` is P9's patch exactly (its `null` resets).
PreferencesV1Patch = {
  board?: BoardPrefsPatch
  pieces?: PiecesPrefsPatch
  sound?: SoundPrefsPatch
  appearance?: AppearancePrefsPatch
  notifications?: NotificationPrefsPatch
  play?: PlayPrefsPatch
}   <249>
// `version` = `user_settings."prefsVersion"` (0 and `updatedAt: null` when the member has no row yet).
PrefsData = { prefs: PreferencesV1; version: int≥0; updatedAt: IsoDateTime|null }   <261>
// Last write wins per leaf; `baseVersion` is informational (never a 412).
PrefsPatchBody = { patch: PreferencesV1Patch; baseVersion: int≥0 }   <269>
```

#### profile.ts

```text
// NFC, trimmed, whitespace collapsed, then 3–24 of letters, digits, spaces, dots and dashes.
DisplayName = str   <26>
// Newlines collapsed, ≤ 160, no links.
Bio = str   <32>
ProfileVisibility = "public"|"private"   <42>
AvatarChoice = { kind: "upload"; key: str /^avatars\/c[a-z0-9]{20,31}\/[0-9a-f-]{36}\.(webp|png|jpg)$/ } | { kind: "initials" }   <45>
// ME-6b `PATCH /api/me/profile`.
UpdateProfileBody strict = {
  displayName?: DisplayName
  bio?: Bio|null
  countryCode?: str /^[A-Z]{2}$/|null
  visibility?: ProfileVisibility
  avatar?: AvatarChoice
}   <52>
// ME-6a / ME-6b answer (the edit form's state).
MyProfile strict = {
  username: ReplayUsername|null
  displayName: str≤120
  initials: str≤2
  bio: str≤160|null
  countryCode: str 2..2|null
  visibility: ProfileVisibility
  avatarUrl: str≤500|null
  headlineRating: str≤40|null  // "Blitz 1184"
  usernameChangeableAt: IsoDateTime|null
}   <65>
// ME-8 `POST /api/me/avatar/upload-url`: the declared type and size (the presign signs both).
AvatarUploadBody strict = { contentType: "image/webp"|"image/png"|"image/jpeg"; bytes: int 1..2097152 }   <80>
AvatarUploadData = {
  uploadUrl: url
  method: "PUT"
  headers: map<str, str>  // The headers the PUT must carry exactly (signed).
  key: str /^avatars\/c[a-z0-9]{20,31}\/[0-9a-f-]{36}\.(webp|png|jpg)$/
  publicUrl: url
  expiresAt: IsoDateTime
}   <85>
BlockBody strict = { username: ReplayUsername }   <97>
BlockData = { username: ReplayUsername; blockedAt: IsoDateTime }   <99>
// P10-1 `POST /api/me/games/review-batch` (Idempotency-Key header).
ReviewBatchBody strict = { refs: [Ref]{1..50} }   <108>
ReviewBatchData = {
  queued: int≥0
  alreadyDone: int≥0
  skipped: [{ ref: Ref; reason: "not_player"|"not_finished"|"in_progress"|"too_short" }]{0..50}
}   <110>
```

#### reports.ts

```text
// P5's branch (a Mistake Bank position or a puzzle). Unchanged by P10; `ReportBody` below is the union.
ContentReportBody strict = {
  targetType: "mistake"|"puzzle"
  targetRef: str 1..64  // A mistake's referenceId, or a Lichess puzzle id.
  reason: "wrong_solution"|"better_move"|"illegal_move"|"text_wrong"|"other"
  note?: str≤500
  fen: FenLoose
}   <33>
// A player (`targetRef` = their userRef).
UserReportBody strict = { targetType: "user"; targetRef: Ref; reason: "cheating"|"abuse"|"inappropriate_name"|"other"; note?: str≤500 }   <51>
// A game the viewer played (`targetRef` = gameRef) against `reportedUserRef`.
GameReportBody strict = { targetType: "game"; targetRef: Ref; reportedUserRef: Ref; reason: "cheating"|"abuse"|"other"; note?: str≤500 }   <60>
// SYS-6 body: a discriminated union on `targetType`. P5's `mistake` / `puzzle` branch is `ContentReportBody` (one schema, two literal values), P10 adds `user` and `game`.
ReportBody = ContentReportBody | UserReportBody | GameReportBody   <73>
// 201 for a new report; 200 with `duplicate: true` when the viewer reported this target in the last 24 h.
ReportResult = { ref: Ref; duplicate: bool }   <81>
```

#### return-target.ts

```text
// D23: no "game", no "tournament".
ReturnTargetKind = "legend_position"|"legend"|"opening"|"challenge"|"page"   <18>
ReturnTargetVerb = "play"|"open"|"review"|"join"   <21>
ReturnTarget = {
  kind: ReturnTargetKind
  label: str≤80  // "Kasparov vs Topalov"
  detail?: str≤120  // "Wijk aan Zee 1999 · White to move after 23…Qd6"
  verb: ReturnTargetVerb
  fen?: str≤100  // Only for legend_position, opening and challenge.
  orientation?: "white"|"black"
}   <24>
```

#### review.ts

```text
JKey = "brilliant"|"great"|"best"|"excellent"|"good"|"book"|"forced"|"interesting"|"inaccuracy"|"mistake"|"miss"|"blunder"   <44>
JString = str /^[.BGbEgkFNIMSX]*$/≤1200   <66>
// Space-separated UCI tokens; `-` for an unknown best move.
BestTokens = str /^(?:(?:[a-h][1-8][a-h][1-8][qrbn]?|-)(?: (?:[a-h][1-8][a-h][1-8][qrbn]?|-))*)?$/≤7200   <68>
// A White-POV eval: centipawns within ±9999, or a mate code sign·(30000 − n).
EvalCode = int -30000..30000   <73>
AnalysisStatusWire = "none"|"queued"|"running"|"done"|"failed"|"skipped"   <83>
AnalysisFailureCode = "engine_failed"|"worker_stalled"|"timeout"|"internal"   <88>
Sentence = { t: str≤400; v: bool }   <92>
PlanKey = "attack"|"defend"|"trade"|"improve"|"unsure"   <96>
TextStatus = "pending"|"template"|"ready"|"fallback"|"composed"   <102>
PlayerKind = "member"|"bot"|"external"|"legend"   <107>
// A player chip, built from `game_players` + `users.name` + `opponentName/opponentRating`.
ReviewPlayerCard = {
  name: str 1..120
  rating: int|null
  initials: str 1..2
  kind: PlayerKind
  isYou: bool
  provisional?: bool  // fix-r3 (staging 2026-12-04 minor 4): the player's rating was provisional in the game's pool when the game started ("2711?", as the game chip, the hub and the shell show it): the viewer's own card, and a member opponen…
}   <111>
// "17." for White's move 17, "17…" for Black's.
MoveLabel = str /^[1-9]\d{0,3}(?:\.|…)$/   <127>
// A SAN move as shown (`Nxe3`, `O-O-O`, `exd8=Q+`, `Rd8#`).
San = str /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/   <131>
MomentResult = "found"|"found_retry"|"revealed"   <137>
MomentDTO = {
  ply: int≥0
  moveLabel: MoveLabel
  judgement: JKey
  playedUci: Uci
  playedSan: San
  bestUci: Uci
  bestSan: San
  accept: [Uci]{1..3}  // Every move within 2 Win% of the best (mover POV, MultiPV 3): the user "found" it iff their move is in here.
  line: str /^[a-h][1-8][a-h][1-8][qrbn]?(?: [a-h][1-8][a-h][1-8][qrbn]?){0,7}$/≤60  // The best line from the position before the moment, UCI space-separated, ≤ 8 plies (3–8; shorter only when it mates).
  lineSan: str≤120
  winBefore: num 0..100  // Mover-POV Win% before and after the played move, 1 decimal.
  winAfter: num 0..100
  intent: PlanKey  // The engine's idea class.
  ask: str≤300
  why: [Sentence]{1..3}
  plan: map<PlanKey, str≤200>  // Chip feedback for all five chips, precomputed so a tap needs no network.
  inBank: bool  // !bankOptOut. The UI is hidden until P5's `train` flag.
  card?: MomentCard|null  // P5: the moment's BANK card when it exists ("Added · next review tomorrow"). Optional and nullable: absent with the `train` flag off, null while the game is not extracted yet or the moment is out.
  result: MomentResult|null
  attempts: int 0..50
}   <140>
ReviewGameMode = "online"|"friend"|"bot"|"legend_bot"|"tournament"|"imported"   <179>
GameSourceWire = "replay"|"chesscom"|"lichess"   <183>
// PGN results. `*` only for a game that never got a result (an aborted game, whose review is `skipped`).
PgnResult = "1-0"|"0-1"|"1/2-1/2"|"*"   <187>
Opening = { eco: str /^[A-E]\d{2}$/; name: str 1..120 }   <190>
ReviewGame = {
  mode: ReviewGameMode
  source: GameSourceWire
  startFen: FenLoose
  startPly: int≥0
  tc: {
    label: str≤40  // "Rapid 10+0", "Untimed".
    timeClass: ("bullet"|"blitz"|"rapid"|"classical"|"untimed")|null
    initialSec: int≥0
    incSec: int≥0
  }
  result: PgnResult
  endLabel: str≤80  // From `games."endMethod"`: "0–1 resigned".
  playedAt: IsoDateTime  // `games."completedAt"`.
  playedAtLabel: str≤40  // Server-rendered in `viewer.timeZone ?? "UTC"`.
  opening: Opening|null
  legend: { name: str 1..40; compareHref: str /^\/review\/.*/ }|null
}   <193>
ReviewFailure = { failedAtPly: int≥0; retryable: bool; retryAt: IsoDateTime|null; code: AnalysisFailureCode }   <219>
QueueInfo = { position: int≥0; etaSec: int≥0 }   <227>
ReviewAnalysis = {
  version: int≥1  // `GameAnalysis.version` = the GRADING_VERSION that wrote it.
  engineLabel: str≤40  // "Stockfish 18".
  depthLabel: str≤40  // "depth 18".
  gradedPlies: int≥0
  totalPlies: int 0..1200
  evals: [EvalCode]{0..1201}
  best: BestTokens
  j: JString
  accuracy: { w: int 0..100|null; b: int 0..100|null }  // Whole numbers, final only (null while not done, and for < 3 positions).
  phaseAccuracy: { w: [num -1..100]{0..3}; b: [num -1..100]{0..3} }  // Opening, middlegame, endgame; -1 for a phase not reached.
  phases: { middlegamePly: int≥0|null; endgamePly: int≥0|null }
  counts: { w: [int≥0]{13..13}; b: [int≥0]{13..13} }  // Plies per JudgementCode (index 0 = ungraded), per side.
  failure: ReviewFailure|null
  queue: QueueInfo|null
}   <230>
ReviewProgressDTO = { momentIndex: int 0..3; startedAt: IsoDateTime|null; completedAt: IsoDateTime|null }   <261>
ReviewContentDTO = {
  textStatus: TextStatus
  textJobQueued?: bool  // P7: a REVIEW_TEXT job for this side is queued or running, so the review shows "writing…" until `review:text_ready` arrives. Absent from P3 payloads (additive, optional).
  summary: [Sentence]{0..4}
  coachLine: Sentence|null  // The game-over card line (COV C-02), ≤ 160 characters.
  phaseLine: str≤120  // "Opening equal · middlegame lost the thread · endgame not reached".
  headline: str≤80|null  // The archive note (≤ 80): "Missed Rxf5 · move 19".
  isClean: bool
  bestPly: int≥0|null
  bestDecision: str≤200|null
  moments: [MomentDTO]{0..3}
  progress: ReviewProgressDTO
}   <268>
// The viewer's live REVIEW share of this game, if any.
ReviewShareInfo = { code: ShareCode; url: url; expiresAt: IsoDateTime; showUsername: bool }   <291>
ReviewDTO = {
  v: 1
  ref: Ref
  status: AnalysisStatusWire
  game: ReviewGame
  players: { w: ReviewPlayerCard; b: ReviewPlayerCard }
  you: Color
  moves: str≤7200  // UCI moves from `startFen`, space-separated.
  san: str≤9600  // SAN moves, space-separated (the move list and strip render without chess.js).
  clocks: [int≥0]{0..1200}  // Remaining clock in ms after each ply (`games."moveClocksMs"`); empty for untimed games.
  analysis: ReviewAnalysis|null  // Null only when no job exists (status `none` or `skipped`). Whenever a job exists (`queued`, `running`, `failed`, `done`) it is non-null: a queued job with no checkpoint yet is a skeleton (`gradedPlies` 0, empty arrays…
  review: ReviewContentDTO|null  // The viewer's side only (never the opponent's review); null until done.
  share: ReviewShareInfo|null
}   <299>
ComparisonStatusWire = "facts_ready"|"narrating"|"ready"|"failed"   <328>
LegendResult = "white_won"|"black_won"|"draw"   <331>
DivergenceBy = "user"|"opponent"   <334>
LegendRowMark = "match"|"split"|"none"   <337>
LegendSummaryDTO = {
  status: ComparisonStatusWire
  legendName: str 1..40
  legendResult: LegendResult
  matched: int≥0  // The member's plies that equal the legend's, and the plies compared.
  compared: int≥0
  divergence: { ply: int≥0; moveLabel: MoveLabel; userSan: San; legendSan: San; by: DivergenceBy }|null
  rows: [{ n: MoveLabel; yours: str≤10; legend: str≤10; mark: LegendRowMark }]{0..6}  // Up to 6 rows centred on the divergence: "12." · yours "Ba4" · the legend's "O-O-O" · split.
  outcomeLine: str≤120  // "Morphy won this; you drew."
  compareHref: str /^\/review\/.*/
  replayHref: str /^\/practice\?.*/|null  // `/practice?game=<ref>&ply=<divergencePly>`; null when the member followed the legend to the end.
}   <342>
ReviewStatusDTO = {
  v: 1
  analysis: {
    status: AnalysisStatusWire
    gradedPlies: int≥0
    totalPlies: int≥0
    failedAtPly: int≥0|null
    retryable: bool
    retryAt: IsoDateTime|null
    code: AnalysisFailureCode|null
    etaSec: int≥0|null
  }
  review: {
    ready: bool
    accuracy: int 0..100|null
    momentsCount: int 0..3
    isClean: bool
    coachLine: str≤160|null
    coachLineVerified?: bool  // P7: the coach line passed the LLM verifier (the game-over VERIFIED tag). Additive.
  }
  comparison: LegendSummaryDTO|null
  bank: ReviewBank|null  // P5: the BANK cards that exist now for this game side's moment plies, which the game-over line reads ("+2 positions added … (moves 13, 19)"). Null with the `train` flag off, or before the game was extracted.
}   <365>
AnalyseBody = { reason?: "opened"|"regrade"="opened" }   <397>
// 202 (200 with `done` when the analysis is already done at the current GRADING_VERSION).
AnalyseResponse = {
  status: "queued"|"running"|"done"
  position: int≥0  // Jobs ahead of this one (0 when running or done).
  etaSec: int≥0
}   <402>
RetryBody strict = {  }   <410>
// 202. Attempts are not reset; the job resumes from its last checkpoint.
RetryResponse = { status: "queued"; resumeFromPly: int≥0; etaSec: int≥0 }   <414>
ProgressEvent = {
  type: "viewed"|"attempt"|"plan_picked"|"revealed"|"show_line"
  ply: int≥0
  at: IsoDateTime
  uci?: Uci
  correct?: bool
  chip?: PlanKey
}   <427>
ProgressBody = { momentIndex: int 0..3; events: [ProgressEvent]{0..50} }   <437>
MomentBankBody = { inBank: bool }   <447>
// `card` (P5): the BANK card after the write; null while the game is not extracted yet, or with `inBank` false.
MomentBankResponse = { ply: int≥0; inBank: bool; card: MomentBankCard|null }   <451>
CompleteOut = {
  accuracy: int 0..100|null
  moments: int 0..3
  found: int 0..3
  revealed: int 0..3
  isClean: bool
  bestThisMonth: bool
  completedAt: IsoDateTime
}   <455>
AnnotatedPgnText = str   <531>
```

#### search.ts

```text
SearchType = "page"|"help"|"legend"|"position"|"opening"|"game"   <11>
SearchResult = {
  type: SearchType
  ref: str 1..80  // A slug, a ref or a static id; never a database id.
  title: str≤120
  subtitle: str≤160
  href: str /^\/.*/≤200
  fen?: str≤100  // Catalogue positions and openings only (the thumbnail board).
}   <50>
SearchResponse = { results: [SearchResult]{0..30} }   <62>
```

#### share.ts

```text
ShareCode = str /^[0-9a-hjkmnp-tv-z]{8}$/   <10>
ShareFrom = "review_menu"|"complete"   <33>
ShareCreateBody = {
  showUsername?: bool=true
  momentPly?: int≥0  // The moment shown on the card; default the worst moment (or the best decision of a clean game).
  from?: ShareFrom="review_menu"  // For the server event `share_link_created` only; it never changes the link (reuse ignores it).
}   <37>
ShareDTO = {
  code: ShareCode
  url: url  // Absolute: `${NEXT_PUBLIC_SITE_URL}/r/<code>`.
  imageUrl: url  // Absolute image URL with the cache-busting `?v=<imageVersion>`.
  expiresAt: IsoDateTime
  showUsername: bool
}   <47>
ShareUpdateBody strict = { showUsername: bool }   <59>
```

#### socket-token.ts

```text
// GET /api/socket-token. Until the legacy mirror goes, the body also carries top-level token and expiresAt.
SocketTokenData = {
  token: str
  expiresAt: int  // Unix seconds (P1's wire shape; the web route sends `claims.exp`).
}   <4>
```

#### system.ts

```text
AppEnv = "dev"|"production"|"test"|"local"   <4>
// GET /api/health. `db` and `schema` only with deep=1 (the only path that wakes Neon).
HealthData = {
  ok: true
  buildId: str
  env: AppEnv
  time: IsoDateTime
  db?: { ok: bool; ms: num }
  schema?: { head: str≤200; applied: int }  // P13: the applied schema head, read in the same round trip as `db` through the SECURITY DEFINER function `schema_head()` (migration 20261216100100_m13b_schema_head_fn). `head` = the newest finished, not rolled back mig…
  features?: { learnPlayer: bool }  // P8: what this build can serve. `learnPlayer` = the build has the P8b lesson player (`/learn/lessons/*`), so a lesson may be published; it says nothing about the `learn-v3` flag.
  engine?: { configured: bool; reason?: "no_url"|"bad_url"|"no_secret"|"secret_malformed"|"no_webwk_key"; timeoutMs: int }  // Round 7 E, deep=1 only: the coach's engine (the worker's `/engine/analyse`), in names and numbers only, never a URL or key; `reason` when not configured. (Round 8: the last call is no longer reported: on Vercel the he…
}   <12>
NoticeArea = "all"|"online"|"coach"|"import"   <75>
NoticeMode = "scheduled"|"active"|"resolved"   <78>
SystemNoticeV1 = {
  v: 1
  id: str 1..40  // "2026-11-20-db-move"
  mode: NoticeMode
  startsAt: IsoDateTime
  endsAt: IsoDateTime
  message: str≤200  // "We're moving games to faster servers."
  affects: [NoticeArea]{1..4}
  statusUrl?: url≤200
}   <84>
// GET /api/system/notice. `null` when there is none, it is invalid, or it was resolved more than 10 minutes ago.
NoticeResponse = { notice: SystemNoticeV1|null }   <101>
// `details` of a `503 maintenance` answer the notice drives.
MaintenanceNoticeDetails = { retryAt: IsoDateTime; notice: SystemNoticeV1 }   <108>
```

#### tournaments.ts

```text
// An 8-character Crockford invite code. Input is normalised first (case, spaces, dashes), so a pasted "7q2k-x9md" is the code 7Q2KX9MD; the output is always the stored upper-case form.
InviteCode = str≤32   <49>
// The `i=` inviter tag as it arrives; verified by the handler.
InviterTag = str≤64   <57>
TournamentPhase = "upcoming"|"lobby"|"live"|"finishing"|"finished"|"cancelled"   <59>
TournamentVisibility = "public"|"invite"   <63>
ClockSpec strict = {
  initialSeconds: int≥0
  incrementSeconds: int≥0
  label: str≤16  // "Blitz 5+3".
  pool: "bullet"|"blitz"|"rapid"|"classical"
}   <66>
PersonLite strict = {
  ref: Ref|null  // null for a deleted account.
  username: Username|null  // null until the member picks a username (P10), and for a deleted account.
  displayName: str≤40
  initials: str≤3
  avatarUrl: url≤500|null
  rating: int|null  // The pool rating used for the seed (TOU-3) or the live pool rating; null when unknown.
}   <75>
PositionView strict = { order: int 0..9; label: str≤80; fen: str≤100; sideToMove: Color; note: str≤200|null }   <88>
ScoringView strict = { win: 2; draw: 1; fire: bool }   <97>
// One tournament as every list and the invite page show it. The same bytes for every viewer: no viewer-dependent field and no formatted time label; the client re-derives `phase` from the times.
TournamentCard strict = {
  ref: Ref
  slug: Slug
  name: str≤100
  description: str≤280
  clock: ClockSpec
  durationMinutes: int≥1
  source: PositionView  // Position 0 (list rows, the aside, the join page).
  positionsCount: int 1..10
  players: int≥0
  cap: int|null
  liveGames: int≥0
  phase: TournamentPhase
  startsAt: IsoDateTime
  lobbyOpensAt: IsoDateTime
  endsAt: IsoDateTime|null
  lateJoinUntil: IsoDateTime|null
  finishedAt: IsoDateTime|null
  scoring: ScoringView
  topAvatars: [PersonLite]{0..5}
  visibility: TournamentVisibility
}   <104>
// `counts` on page 1 only; `meta.nextCursor` pages. Invite-only and cancelled tournaments are not listed.
ListTournamentsData strict = { counts?: { live: int≥0; upcoming: int≥0; finished: int≥0 }; items: [TournamentCard]{0..20} }   <141>
// The top board: the live game of the best-ranked player. `clocks` is P2's `Clocks` shape.
TopBoardView strict = {
  gameRef: Ref
  moveNo: int≥0
  fen: str≤100
  lastMove: tuple(str 2..2, str 2..2)|null
  clocks: { w: int≥0; b: int≥0; run: Color|null; at: int≥0 }|null
  white: {
    ref: Ref|null
    username: Username|null
    displayName: str≤40
    initials: str≤3
    avatarUrl: url≤500|null
    rating: int|null
    rank: int|null
    score: int
    fire: bool
  }
  black: {
    ref: Ref|null
    username: Username|null
    displayName: str≤40
    initials: str≤3
    avatarUrl: url≤500|null
    rating: int|null
    rank: int|null
    score: int
    fire: bool
  }
  gamesPlayed: { w: int≥0; b: int≥0 }
}   <151>
TournamentDetail strict = {
  ref: Ref
  slug: Slug
  name: str≤100
  description: str≤280
  clock: ClockSpec
  durationMinutes: int≥1
  source: PositionView
  positionsCount: int 1..10
  players: int≥0
  cap: int|null
  liveGames: int≥0
  phase: TournamentPhase
  startsAt: IsoDateTime
  lobbyOpensAt: IsoDateTime
  endsAt: IsoDateTime|null
  lateJoinUntil: IsoDateTime|null
  finishedAt: IsoDateTime|null
  scoring: ScoringView
  topAvatars: [PersonLite]{0..5}
  visibility: TournamentVisibility
  host: PersonLite|null
  positions: [PositionView]{1..10}
  startedAt: IsoDateTime|null
  cancelledReason: str≤200|null
}   <163>
// The snapshot never contains the invite code. `topBoardHint` comes from the last checkpoint.
TournamentSnapshot strict = { tournament: TournamentDetail; standingsVersion: int≥0; topBoardHint: TopBoardView|null; serverNow: int≥0 }   <172>
// Ranks are computed on the server only: `score DESC, gamesPlayed ASC, joinOrder ASC`.
StandingRow strict = {
  rank: int≥1
  prevRank: int≥1|null  // null in snapshots; the socket mirror's previous rank in deltas.
  player: PersonLite
  games: int≥0
  score: int≥0
  w: int≥0
  d: int≥0
  l: int≥0
  streak: int≥0
  fire: bool
}   <182>
StandingsData strict = { version: int≥0; total: int≥0; rows: [StandingRow]{0..50} }   <206>
// `you` is never set by the public route (the same bytes for everyone); the client adds it from TOU-7.
ParticipantRow strict = { player: PersonLite; seed: int≥1; joinedAt: IsoDateTime; tags: ["host"|"you"]{0..2} }   <222>
// `Paged<ParticipantRow>`: the rows, `meta.nextCursor` (ordered by seed).
ParticipantsData = [ParticipantRow]{0..50}   <231>
MyTournamentState strict = {
  participant: bool
  isHost: bool
  canLeave: bool
  seed: int≥1|null
  of: int≥0
  row: StandingRow|null  // Live: rank, score, streak, fire.
  state: "not_participant"|"idle"|"in_game"
  currentGameRef: Ref|null
  inviteUrl: url|null  // Participants and admins: `NEXT_PUBLIC_SITE_URL/join-tournament/<code>?i=<tag>`.
  entitled: bool
}   <235>
JoinBody strict = { inviteCode?: InviteCode }   <251>
// 201 on a new join, 200 with the same body when the viewer was already in.
JoinData strict = { me: MyTournamentState; lobbyUrl: str≤200 }   <255>
EmptyBody strict = {  }   <259>
StartTournamentData strict = { phase: "live"; startedAt: IsoDateTime; endsAt: IsoDateTime; lateJoinUntil: IsoDateTime }   <262>
// Pairing stops now; running games finish and count.
EndTournamentData strict = { endsAt: IsoDateTime }   <271>
InviteData strict = {
  tournament: TournamentCard
  format: "arena"
  inviter: PersonLite|null  // From the verified `i` tag only; null for a missing, bad or foreign tag, a deleted or a blocked user.
  joinState: "open"|"starting_soon"|"late_entry"|"closed"|"full"|"cancelled"
  serverNow: int≥0
}   <280>
ResultsData strict = {
  tournament: { slug: Slug; name: str≤100; finishedAt: IsoDateTime; clock: ClockSpec; players: int≥0 }
  podium: [StandingRow]{0..3}
  standings: [StandingRow]{0..256}  // Frozen at finalize; `prevRank` is null, `fire` as at the end.
}   <291>
MyResultRow strict = {
  gameRef: Ref
  result: "win"|"loss"|"draw"
  opponent: PersonLite
  note: str≤80|null
  points: int≥0
  fire: bool
  playedAt: IsoDateTime  // `game_players."endedAt"` (the wire name is kept, CS R-01).
}   <305>
MyResults strict = {
  played: bool
  rank: int≥1|null  // null: the viewer never joined this tournament (a watcher; the results page shows the watcher view, E2 R2).
  of: int≥0
  score: int≥0
  games: int≥0
  w: int≥0
  d: int≥0
  l: int≥0
  ratingDelta: int|null  // Σ `game_players."ratingDelta"` of my tournament games (P9).
  bestGame: { gameRef: Ref; headline: str≤80; opponent: PersonLite }|null
  coachMoments: int≥0|null  // Σ `momentsCount` of the reviewed games once every game is analysed and at least one was reviewed, else null (see `pendingAnalyses`).
  pendingAnalyses: int≥0
  rows: [MyResultRow]{0..200}
}   <317>
MyTournamentItem strict = {
  slug: Slug
  phase: TournamentPhase
  rank: int≥1|null
  score: int≥0
  card: TournamentCard|null  // Only for invite-only tournaments, so the aside can show them; null otherwise.
}   <350>
MyTournamentsData strict = { items: [MyTournamentItem]{0..50} }   <360>
```

#### train.ts

```text
// A local training day, `YYYY-MM-DD` (the day starts at the member's `dayStartHour`).
DayKey = str /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/   <51>
// A card's API ref: `m_` + sqid of the mistake's epdHash, `p_` + Lichess puzzle id, `o_` + sqid of the opening id.
ItemKey = str /^[mpo]_[A-Za-z0-9]{1,24}$/   <55>
// Lichess puzzle theme keys verbatim (`fork`, `backRankMate`), own-mistake patterns with the `rc:` prefix.
ThemeKey = str /^(rc:)?[A-Za-z0-9]{2,30}$/   <59>
// A Lichess puzzle id.
PuzzleId = str /^[A-Za-z0-9]{5,8}$/   <63>
Grade = "again"|"hard"|"good"|"easy"   <67>
ItemKind = "mistake"|"review_position"|"puzzle"|"opening_line"   <71>
JudgementW = "inaccuracy"|"mistake"|"miss"|"blunder"   <74>
PhaseW = "opening"|"middlegame"|"endgame"   <78>
BankSourceW = "own"|"missed"   <83>
SessionKindW = "daily"|"bank"|"puzzles"|"weakness"|"practice"|"openings"   <88>
SessionSource = "hub"|"plan"|"bank"|"review_complete"|"summary"|"nav"|"solve_one"|"home"|"picker"|"deeplink"|"weakness"   <105>
ThemeRef = { key: ThemeKey; label: str≤40 }   <110>
// "Your next 6 reviews arrive tomorrow at 08:00": the next release with due cards.
NextBatch = {
  at: IsoDateTime
  atLabel: str≤24
  count: int≥0
  whenLabel?: str≤32  // "tomorrow at 08:00" / "Saturday at 08:00", in the member's zone at the read (Home: "Next batch tomorrow at 08:00."). Optional: older builds omit it.
  dayStartHour?: int 0..23  // The member's training-day start hour: the client's day word for `at` counts training days (P5-FZ-4). Optional: older builds omit it.
  dayKey?: DayKey  // FIX-4 (D-P6-FIX4-2): the training day the batch is served on, the training day at the read and the instant that day ends. A day pinned by a zone change outlasts the zone's own rollover, so the client's day word counts…
  todayKey?: DayKey
  todayEndsAt?: IsoDateTime
}   <114>
// One grade button's real interval ("< 10 min", "4 days"), computed on the server at build time.
IntervalPreview = { label: str≤12; due: IsoDateTime; days: num≥0 }   <134>
// The four grade previews (an exhaustive record: every grade has one).
GradePreviews = map<Grade, IntervalPreview>   <138>
// A from/to pair for last-move marks.
LastMove = tuple(str /^[a-h][1-8]$/, str /^[a-h][1-8]$/)   <142>
// Legend lesson card slot (P8 fills it from `nextLessonForPlan(viewer)`; always null in P5, coverage C-05/C-06). Frozen interface: P8 adds a component, never a field.
LessonCard = { slug: str≤80; title: str≤80; minutes: int; href: str /^\/.*/≤200 }   <149>
PlanStepKind = "bank"|"puzzles"|"lesson"|"review"|"import"   <159>
PlanStep = { kind: PlanStepKind; title: str≤80; subtitle: str≤80; estMin: int 1..60; status: "due"|"next"|"done"; href: str /^\/.*/≤200 }   <162>
DuePreview = {
  cardRef: ItemKey
  fen: FenLoose
  orient: Color
  lastMove: LastMove|null
  themeLabel: str≤40
  opponent: str≤40
  moveNo: int≥1
  label: str≤120  // The thumbnail's accessible name: "Due: loose piece vs tal_fan_77, move 19".
}   <172>
// "Legend lessons · Morphy 2 of 5": one legend; `nextSlug` null = nothing next (the row links to /legends).
TrainTodayLessonRow = {
  legendSlug: Slug
  legendShort: str≤40  // "Morphy".
  done: int≥0
  total: int≥0
  nextSlug: Slug|null
}   <189>
// "Opening lines · 3 due". `nextDueLabel` ("Tomorrow") when nothing is due; null when nothing is scheduled.
TrainTodayOpeningLines = { due: int≥0; total: int≥0; nextDueLabel: str≤40|null }   <200>
TrainToday = {
  dayKey: DayKey
  weekdayLabel: str≤16  // "Thursday".
  plannedMinutes: int≥0
  state: "default"|"nothingdue"
  streak: {
    current: int≥0
    best: int≥0
    week: [bool]{7..7}  // Monday → Sunday of the local week: trained that day.
    aria: str≤120
  }
  plan: {
    steps: [PlanStep]{0..3}
    done: int≥0
    total: int≥0
    basis: "bank"|"games20"|"new"
    cta: { kind: "start"|"continue"|"keep_going"; label: str≤60; href: str|null }
    footnote: str≤120
  }
  due: {
    shown: int≥0
    raw: int≥0
    capRemaining: int≥0
    cap: int≥0
    waitingLine: str≤120|null  // "6 more wait for later days. FSRS keeps it to 10 a day."
    preview: [DuePreview]{0..4}
  }
  nextBatch: NextBatch|null
  allTraining: {
    bank: { due: int≥0; total: int≥0 }
    puzzles: { themes: [{ key: ThemeKey; label: str≤40; pct: int 0..100|null }]{0..3} }
    weakness?: { label: str≤40; inBank: int≥0; href: str /^\/.*/≤120 }|null  // P6: "Weakness drills · Missed forks · 12 in your bank". Absent (or null) unless the `weakness` flag is on and the latest snapshot is READY, so a P5 payload stays byte-identical.
  }
  mastery: [{ key: ThemeKey; label: str≤40; pct: int 0..100 }]{0..4}
  keepGoing: { href: str /^\/.*/≤200; label: str≤60 }|null
  puzzleRating: { value: int; provisional: bool }
  prefs: { timeZone: str≤64; dayStartHour: int 0..23; releaseHour: int 0..23 }
  lessons?: [TrainTodayLessonRow]{0..3}  // Phase 8 L1 (behind `learn-v3`): legends with lesson progress or path lessons; absent when the flag is off.
  openingLines?: TrainTodayOpeningLines  // Phase 8 L5: the member's opening deck; absent when the flag is off.
}   <207>
// One Mistake Bank row. No mistake ref: the client names a bank position by its card key (W5, W6, W7 accept it), and a 25-character random ref per row was the largest single cost of the page's gzip.
BankRow strict = {
  cardRef: ItemKey
  fen: FenLoose
  orient: Color
  lastMove: LastMove|null
  theme: ThemeRef
  judgement: JudgementW
  playedSan: str≤10
  moveNo: int≥1
  opponent: str≤40
  playedAtLabel: str≤16  // "today", "yesterday", "Oct 27".
  phase: PhaseW
  source: BankSourceW
  mastery: int 0..5
  isDue: bool
  nextLabel: str≤16|null  // "Tomorrow", "Sat", "Nov 6"; null when due.
  skippedToday: bool
  occurrences: int≥1
  gameRef: Ref  // "See It in Your Game" → /review/{gameRef}?ply={gamePly}&from=bank.
  gamePly: int≥0|null
}   <281>
Facet = { key: str≤32; label: str≤40; n: int≥0 }   <307>
// FIX-5 (item A, D-P6-FIX5-1): what the bank page's primary button opens, decided as W2 decides it: `resume` = the member's ACTIVE bank session of today ("Continue Review · 5 Left · ~4 min"), `new` = a new due-queue session of `n` items ("Review 10 Due · ~8 m…
BankStart = { kind: "resume"; ref: Ref; remaining: int≥1; total: int≥1 } | { kind: "new"; n: int≥0 }   <315>
BankPage = {
  state: "empty"|"caughtup"|"default"
  counts: {
    due: int≥0
    dueRaw: int≥0
    all: int≥0
    capRemaining: int≥0
    cap?: int≥0  // The member's daily bank cap (`training_profiles.bankDailyCap`), for "FSRS keeps it to 10 a day". Optional: older builds omit it.
  }
  rows: [BankRow]{0..300}
  facets: { theme: [Facet]; phase: [Facet]; source: [Facet] }
  upcoming: [{ label: str≤16; n: int≥0 }]{0..4}  // "Tomorrow 6 · Saturday 3 · Sunday 5 · Next week 9".
  nextBatch: NextBatch|null
  focusTheme: ThemeRef
  emptyCtas: { lastGame: { gameRef: Ref; opponent: str≤40; reviewed: bool }|null; hasLinkedAccount: bool }|null  // The empty bank's links. Sent with an empty bank, and with a bank of at most BANK_EMPTY_CTAS_ROWS cards: Remove From Bank can empty that page on the client (the head follows removals at once) before the server's next r…
  lesson: LessonCard|null  // Caught-up lesson card slot (P8, coverage C-06); always null in P5.
  start?: BankStart  // FIX-5: the primary button's session (`BankStart`). Optional: older builds omit it.
}   <321>
// Pages 2+ (a cursor was sent): rows only, no counts, facets or upcoming.
BankNextPage = { rows: [BankRow]{0..50} }   <355>
// R2's `meta`: `complete` = every row of the bank is in this page (client filtering is exact).
BankPageMeta = { nextCursor: str|null; complete?: bool }   <359>
BankFilterIn strict = { theme?: ThemeKey; phase?: PhaseW; source?: BankSourceW }   <363>
SessionCreate = { kind: "daily"; source?: SessionSource="plan" } | { kind: "bank"; source: SessionSource; filter?: BankFilterIn; cardRefs?: [ItemKey]{1..20}; gameRef?: Ref; practice?: bool=false } | { kind: "puzzles"; source: SessionSource; theme?: ThemeKey; count?: int 1..10 } | { kind: "practice"; fromSessionRef: Ref } | { kind: "weakness"; source?: SessionSource="weakness"; pattern: PatternKey; size: 10 | 20; mix: bool } | { kind: "openings"; source: SessionSource }   <366>
TrainItemText = {
  hint: str≤300
  stepHints?: [str≤300]{0..8}  // The hint before each of the member's moves (index k: before solution ply 2k; index 0 = `hint`), each worded from the position at that step, so a later step never names where a piece stood at the start (staging old M3)…
  look: str≤300|null  // Puzzles' "This puzzle" look line; null for bank items.
  correct: str≤400
  wrongGameMove: str≤400|null  // The coach line when the member repeats the move they played in the game.
  verified: bool  // The VERIFIED tag.
}   <400>
TrainItemContext = {
  gameRef: Ref
  gamePly: int≥0|null
  gameLabel: str≤120  // "Your game vs tal_fan_77 · today · move 19".
  playedUci: Uci
  playedSan: str≤10
  judgement: JudgementW
  costText: str≤300  // "Rxf5 won a bishop here, about +2.7 for you. Qd2 let it go."
}   <418>
TrainItem = {
  itemId: str≤8  // Session-local ("i3"; "i3b" for the pass-2 copy after an Again).
  kind: ItemKind
  pass: 1 | 2
  cardRef: ItemKey|null
  puzzleId: PuzzleId|null
  fen: FenLoose  // Start position (puzzles: before the setup move).
  setup: [Uci]{0..1}  // Puzzles: the opponent's move, auto-played after 400 ms; bank: [].
  lastMove: LastMove|null
  solution: [Uci]{1..15}  // After the setup: user, reply, user, … (odd length).
  accept: [Uci]{0..6}  // Alternatives accepted for the first user move.
  orient: Color
  theme: ThemeRef
  rating: int|null
  sourceLabel: str≤80  // "vs tal_fan_77 · today · move 19" | "Lichess puzzle · matched to your rating".
  context: TrainItemContext|null
  text: TrainItemText
  preview: GradePreviews|null  // Null = a practice item (no FSRS effect).
  previewAfterAgain: GradePreviews|null  // Labels for the pass-2 copy after an Again (computed at build: keeps ts-fsrs off the client).
  cardReps: int≥0|null  // Optimistic concurrency for W1 (the card's reps when the payload was built).
  mastery: int 0..5|null
  opening?: OpeningDrill  // Phase 8 S15 (`kind: "opening_line"` only): the line drill's script (`getDrill(slug)`), so the runner mounts the drill without another request. `fen`/`solution`/`orient` above are the card's snapshot (the start, the li…
}   <431>
ThemeOption = {
  key: ThemeKey
  label: str≤40
  group: "recommended"|"tactics"|"material"|"mates"|"defence"|"special"|"endgames"
  pct: int 0..100|null  // Null = "New" (fewer than 5 attempts).
  attempts: int≥0
  available: int≥0  // Shard puzzles near the member's rating; 0 → disabled "No puzzles at your level yet".
  recommended: bool
}   <471>
PuzzleRatingState = { value: num; rd: num; vol: num; provisional: bool }   <486>
SessionPayload = {
  ref: Ref
  kind: SessionKindW
  status: "active"|"completed"|"abandoned"
  theme: ThemeRef|null
  items: [TrainItem]{0..40}
  resumeIndex: int≥0  // The first item not graded yet (the client takes the max with its outbox).
  queueLabels: [{ itemId: str≤8; label: str≤80 }]{0..40}  // "tal_fan_77 · move 17 · Recapture first" (the queue list).
  header: {
    title: "Mistake Bank"|"Puzzles"|"Weakness drill"|"Practice"|"Opening lines"
    solveStreak: int≥0
    rating: PuzzleRatingState|null  // Puzzles only: the Glicko state the client previews from (D-13).
  }
  capRemaining: int≥0|null
  countsTowardCap: bool
  stream: bool  // Puzzles: extend while `stream && !targetCount`.
  targetCount: int≥1|null
  themes: [ThemeOption]|null
  widened: { from: int; to: int }|null  // "Few fork puzzles near 1512; showing 1300–1700."
  empty: ("caughtup"|"cap_reached"|"nothing_matches")|null  // 201 with no items instead of an error.
}   <489>
// `after` = the itemId of the last item the client holds; a repeat returns what was appended after it.
ExtendBody strict = { after: str≤8 }   <523>
ExtendResult = { items: [TrainItem]{0..10}; stream: bool }   <526>
EndBody strict = { reason: "done"|"user"|"timeout" }   <529>
GradeRow = { grade: Grade; n: int≥0; intervalLabel: str≤12 }   <535>
SessionSummary = {
  ref: Ref
  variant: "default"|"perfect"
  kind: SessionKindW
  eyebrow: str≤80  // "Session summary · Mistake Bank + forks".
  title: str≤60
  subtitle: str≤200
  stats: { solved: int≥0; total: int≥0; firstTry: int≥0; withHint: int≥0; skipped: int≥0 }
  grades: [GradeRow]{4..4}  // Again, Hard, Good, Easy in that order.
  themes: [{ key: ThemeKey; label: str≤40; n: int≥0 }]{0..8}
  milestone: { kind: "theme"|"perfect"|"streak"; label: str≤60 }|null
  rating: { value: int; delta: int }|null
  next: {
    puzzles: { href: str /^\/.*/≤200; note: str≤120 }
    lesson: LessonCard|null  // Slot: P8 fills it (coverage C-05); always null in P5.
  }
  graded: int≥0  // Graded attempts the server holds (the client compares with `?n=` for "Saving…").
}   <538>
// R3: the payload (`include=items`, the default) or the summary (`include=summary`).
SessionGetResult = SessionPayload | SessionSummary   <569>
AttemptIn strict = {
  clientAttemptId: UUID
  sessionRef: Ref|null
  itemId: str≤8|null
  cardRef: ItemKey|null
  puzzleId: PuzzleId|null
  kind: ItemKind
  solved: bool
  firstTry: bool
  hintsUsed: int 0..2
  wrongMovesUci: [Uci]{0..10}
  solutionShown: bool
  timeMs: int 0..3600000
  grade: Grade|null
  suggestedGrade: Grade
  cardReps: int≥0|null
  reviewedAt: IsoDateTime
  stale?: bool  // Older than 14 days on the device: the server answers rejected/too_old.
}   <573>
AttemptsBody strict = { attempts: [AttemptIn]{1..50} }   <599>
AttemptOut = {
  clientAttemptId: UUID
  status: "ok"|"duplicate"|"conflict"|"rejected"
  reason?: "too_old"|"not_found"|"bad_item"
  card?: {
    ref: ItemKey
    due: IsoDateTime
    dueLabel: str≤16
    mastery: int 0..5
    reps: int≥0
    scheduled: bool  // False = practice: logged, no reschedule.
    requeued: bool
  }
  rating?: { value: int; delta: int; provisional: bool }
  solveStreak?: int≥0
  dayStreak?: int≥0
  theme?: { key: ThemeKey; pct: int 0..100|null; milestone?: 50 | 70 | 90 }
}   <606>
AttemptsResult = {
  results: [AttemptOut]{0..50}
  capRemaining: int≥0
  planDone: int≥0  // Bitmask of done plan steps (bit i = step i).
  bankDue: int≥0
  rating?: PuzzleRatingState  // The member's puzzle rating after the batch, in full (Glicko-2 r, RD, volatility), when the batch rated a puzzle: the runner's chip takes it as is, so its next preview starts from the server's state.
}   <635>
SkipBody strict = { sessionRef: Ref|null }   <653>
// `label` = "Tomorrow" (the next release in the viewer's zone).
SkipResult = { suspendedUntil: IsoDateTime; label: str≤16 }   <657>
// The only writer of training prefs (consistency 10.5 a). `newPerDay ≤ bankDailyCap` is checked against the stored row. P10 writes all six fields from Settings › Training through this patch; the options its screen offers are `TRAIN_SETTINGS_OPTIONS` (preferen…
TrainPrefsPatch strict = {
  timeZone?: TimeZone
  dayStartHour?: int 0..6
  releaseHour?: int 5..12
  bankDailyCap?: int 5..30
  newPerDay?: int 0..30
  autoGrade?: bool
}   <665>
TrainPrefs = { timeZone: str≤64; dayStartHour: int 0..23; releaseHour: int 0..23; bankDailyCap: int≥0; newPerDay: int≥0; autoGrade: bool }   <677>
ThemesResult = { options: [ThemeOption]; rating: int }   <687>
// `GET /api/me/badges`. P6 adds `weaknessReady` (optional: present only while the `weakness` flag is on; `trainDot ||= weaknessReady`), P10 notificationsUnread (optional when added).
Badges = { bankDue: int≥0; trainDot: bool; weaknessReady?: bool }   <694>
// A moment's card: MomentDTO.card (A1). Null while the game is not extracted yet, or the moment is opted out.
MomentCard = { ref: ItemKey; dueLabel: str≤16 }   <699>
// A6's `card` (MomentBankResponse.card).
MomentBankCard = { ref: ItemKey; dueAt: IsoDateTime; dueLabel: str≤16 }   <703>
// ReviewStatusDTO.bank (A2): the BANK cards that exist now for this game side's moment plies.
ReviewBank = { count: int≥0; plies: [int≥0]{0..4} }   <707>
```

#### weakness.ts

```text
TimeClassW = "BULLET"|"BLITZ"|"RAPID"|"CLASSICAL"   <39>
WeaknessStatus = "insufficient"|"computing"|"ready"|"failed"   <43>
// A taxonomy key that can be a weakness row: "fork", "hangingPiece", "rc:timePressure".
PatternKey = str /^(rc:)?[a-z][A-Za-z0-9]{1,31}$/   <47>
// The URL form of a pattern key (`/train/weakness/[pattern]`): "fork", "hanging-piece", "time-pressure".
PatternSlug = str /^[a-z0-9]+(-[a-z0-9]+)*$/≤40   <50>
ProgressStepKey = "import"|"grade"|"patterns"|"compare"   <57>
ClockBucketKey = "gt5"|"2to5"|"1to2"|"lt1"   <63>
// A legend lesson slot.
WeaknessLesson strict = { slug: str≤80; title: str≤80; sub: str≤100 }   <77>
WeaknessProgress strict = {
  pct: int 0..100
  etaSec: int 0..86400|null
  stalled: bool
  orphaned: bool  // ≥ 5 analysed in scope, no snapshot, no recompute job: the page sends one auto-build POST.
  analysed: int≥0
  target: int 1..300
  steps: [{ key: ProgressStepKey; label: str≤80; pct: int 0..100; state: "done"|"run"|"wait" }]{4..4}
}   <81>
WeaknessExample strict = { fen: str≤100; orient: "w"|"b"; mistakeRef: str≤32 }   <102>
WeaknessRow strict = {
  rank: int 1..5
  pattern: PatternKey
  slug: PatternSlug
  label: str≤40
  unit: "per100"|"per100_under1min"
  you: num 0..100  // One decimal.
  band: num 0..100|null
  trend: "worse"|"same"|"better"|"unknown"
  trendLabel: str≤60  // "Getting worse this month", "About the same", "Improving", "Not enough recent games for a trend".
  events: int≥0
  where: str≤80  // "Middlegame · 7 of the last 20 games".
  example: WeaknessExample|null
  inBank: int≥0
  matchable: bool  // The pattern has matched Lichess puzzles (the drill's mix checkbox).
  lesson: WeaknessLesson|null
}   <105>
WeaknessPreliminary strict = { pattern: PatternKey; label: str≤40; seenIn: int≥0; of: int≥0 }   <128>
WeekPlanRow strict = { kind: "drill"|"puzzles"|"lesson"; label: str≤60; sub: str≤100; href: str /^\/.*/≤120 }   <136>
WeaknessBreakdown strict = {
  phase: { sentence: str≤160; rows: [{ phase: "opening"|"middlegame"|"endgame"; label: str≤20; you: int|null; band: int|null }]{3..3} }
  clock: {
    sentence: str≤160
    ariaLabel: str≤200
    buckets: [{ key: ClockBucketKey; label: str≤20; per100: num|null; moves: int }]{4..4}
  }|null
  openings: [{
    family: str≤60
    ecoRange: str≤16
    games: int
    scorePct: int 0..100
    note: ("most_played"|"most_points_lost"|"best_score")|null
  }]{0..4}
  strengths: [str≤160]{0..2}
}   <144>
WeaknessPayload strict = {
  v: 1
  status: WeaknessStatus
  scope: { timeClasses: [TimeClassW]{1..}; since: IsoDateTime; months: 3 | 6 | 12; maxGames: 300 }
  scopeLabel: str≤80  // "212 games · rapid and blitz · since Aug 2026" (ready) | "Rapid and blitz · since Aug 2026".
  scopeLabelShort: str≤60  // "212 games · since Aug 2026".
  games: { analysed: int; inScope: int; pending: int; required: 20; preliminaryFrom: 5 }
  progress: WeaknessProgress|null
  updating: { newGames: int≥0 }|null
  band: { min: int; max: int; label: str≤20; source: "lichess"|"chesscom"|"replay"|"onboarding" }|null
  rating: int|null  // The puzzle rating near which matched puzzles are drawn.
  headline: { text: str≤200; short: str≤120; verified: true }|null
  listMode: "vs_band"|"own_only"|"most_frequent"
  top: [WeaknessRow]{0..3}
  more: [WeaknessRow]{0..2}
  preliminary: [WeaknessPreliminary]{0..3}
  weekPlan: [WeekPlanRow]{0..3}
  breakdown: WeaknessBreakdown|null
  offers: { includeBullet: { bulletGames: int }|null }
  failure: { code: str≤40; retryable: bool }|null
  version: int
  seenVersion: int
  algoVersion: int
  computedAt: IsoDateTime|null
  snapshotKey: str≤40|null  // `{weekStart}.{computedAt epoch ms base36}`, or null without a snapshot.
}   <190>
RecomputeBody strict = { timeClasses?: [TimeClassW]{1..4}; months?: 3 | 6 | 12 }   <241>
RecomputeResponse strict = { status: "computing"; queuedAt: IsoDateTime; scopeChanged: bool }   <252>
SeenBody strict = { version: int 0..2147483647 }   <256>
```
