# 07 · Home, Train, Mistake Bank, puzzles, sessions, Weakness Profile, streaks and milestones

Source read: branch `native-apps`, December 2026. Path prefixes: `W/` = `apps/web/`, `P/` = `packages/`, `CT/` = `packages/contracts/src/http/`, `TR/` = `packages/chess-training/src/`. Citations are `path:line`.

How to read this file:

- **The code wins over the plan and the boards.** Where a V3 phone board and the code differ, the code's version is given and the difference is listed in §15.
- Text in quotes is exact product copy. `{x}` is a value from the payload. Do not re-word it, do not rebuild a string the server already formats.
- **[NATIVE]** marks a proposal of this document that has no web equivalent.
- Tokens, fonts, board geometry, haptics and toasts are in `05-design-system.md`. This file only gives sizes that belong to these screens.
- Phone boards exist for: Train hub, Bank (list, filtered, empty, caught up), Puzzle runner (all states and the theme sheet), Weakness Profile (ready, loading). **There is no phone board for Home, the session summary, the drill sheet, or the weakness insufficient / computing / failed states.** For those, the web's phone CSS described here is the only reference.

Contents: 1 Rules that apply to every screen · 2 Endpoints · 3 Home · 4 Train hub · 5 Mistake Bank · 6 Sessions: create, resume, end · 7 The runner · 8 Grading, FSRS and rating · 9 Attempt outbox and offline · 10 Session summary · 11 Weakness Profile and drills · 12 Streaks and milestones · 13 Realtime · 14 Deep links · 15 Boards against code · 16 Sounds and haptics · 17 Analytics · 18 Backend changes · 19 Owner decisions · 20 Risks · 21 Test list

---

## 1. Rules that apply to every screen

### 1.1 Access

| Viewer | What happens |
|---|---|
| Signed out | Sign in. |
| Signed in, `me.user.onboarded = false` | Onboarding. |
| Onboarded, not a member | Paywall. Every endpoint here with `auth: member` answers **402** `subscription_required`, `details: {reason, upgradeUrl}` (`W/lib/api/route.ts`). `reason` is `trial_available`, `trial_used`, `expired`, `payment_failed` or `paused`. |
| Member | The screens. |

`details.upgradeUrl` is a web path (`/pricing?reason=required` or `ended`). Native ignores it and opens its own paywall, choosing the text from `reason`: `trial_available` or no reason = "required"; the other four = "ended" (`W/lib/api/errors.ts:392-402`).

A 402 can arrive in the middle of a session (from an attempts flush). Keep the queued attempts (§9.4), end the runner, show the paywall.

### 1.2 Flags

`GET /api/me` returns `flags: Record<string, boolean>` (`CT/me.ts:96`). The server also enforces them (404).

| Flag | Off means |
|---|---|
| `home` | No Home screen: open Play as the first tab. |
| `train` | Every `/api/train/*` read answers 404. Hide the Train tab. |
| `weakness` | No Weakness Profile. `allTraining.weakness` is absent; `/api/train/weakness*` answers 404; session kind `weakness` answers 404. |
| `bank-remove` | Hide "Remove From Bank". |
| `learn-v3` | `TrainToday.lessons` and `.openingLines` are absent; session kind `openings` answers 404; lesson cards are null. |
| `play-hub-v3` | `HomeData.stats.ratingLabel` is absent. Only matters for web links; native always opens its own Play screen. |
| `account-v3` | `/api/me/milestones` answers 404. |
| `coach` | Hide "Analyse with the Coach" in the runner menu. |

### 1.3 Time and labels

- Every day and time string (`weekdayLabel`, `atLabel`, `whenLabel`, `nextLabel`, `playedAtLabel`, `dueLabel`, `greeting.part`) is formatted **on the server in the member's time zone**, always English, 24-hour clock ("08:00"). Never format these on the device.
- A **training day** starts at `prefs.dayStartHour` (default 4) in `prefs.timeZone`; reviews are released at `prefs.releaseHour` (default 8) (`TR/constants.ts`). `dayKey` is that day, `YYYY-MM-DD`.
- The device clock is never trusted for a day decision. The web anchors to the server's time at page render: `now = serverNow + (deviceNow − deviceTimeWhenServerNowWasTaken)` (`W/components/train/hub/when.ts:59-66`). The JSON payload does not carry `serverNow`. **[NATIVE]** take it from the HTTP `Date` header of the response (1 s precision is enough) and use a monotonic clock for the elapsed part. See §18.1.
- One day word is computed on the client: `dayWord(at)` (`when.ts:33-38`). Compare the calendar date of `at` with the calendar date of `now`, both in the member's zone: same or earlier → "today"; +1 → "tomorrow"; +2 to +6 → long weekday ("Saturday"); later → "Nov 25". It is used only with a clock time next to it.
- All request datetimes are UTC ISO with `Z` (`z.iso.datetime()`, `CT/common.ts:8`). An offset like `+05:30` is rejected with 400.

### 1.4 Time zone sync

If `today.prefs.timeZone === "UTC"` and the device zone differs, send one silent `PATCH /api/train/prefs {"timeZone": "<IANA id>"}` (once per zone per app launch), then refetch today (`W/components/train/hub/TrainHubScreen.tsx:38-140`). Nothing else changes the zone automatically; Settings does it by hand.

### 1.5 Loading, error and offline

One pattern on all screens:

| Case | Show |
|---|---|
| First load, no cached data | The screen's skeleton (given per screen). Spoken label "Loading…". |
| Refetch with data on screen | Keep the old data. No spinner. |
| Refetch fails with data on screen | Keep the old data. No message. |
| First load fails | Error state (`W/components/data/ErrorState.tsx`): title "Couldn’t load {object}", body "Trying again usually fixes it.", button to retry. Timeout: "It took too long to answer. Trying again usually fixes it." After a second failure: server fault "Still not working. We’ve been notified and are looking at it."; other "Still not working. Try again in a minute."; timeout "Still too slow. Try again in a minute." Show the first 8 characters of `error.requestId` as the event id. |
| First load, offline, no cache | Title "Needs a connection", body "This loads when you’re back online." Load by itself when the connection returns. |
| 429 | A countdown `m:ss` from `retryAfterSec`, then allow the action. |
| 402 | Paywall. |
| 401 | Refresh the session token once, repeat the request once, then the signed-out screen. |

`{object}`: Home "your home page", hub "today’s training", weakness "your weakness profile".

**[NATIVE] cache.** Persist per user, on disk: last `HomeData`, `TrainToday`, bank page 1 (unfiltered), `WeaknessPayload`, the three newest session payloads, and the attempt outbox. Show the cached copy at once on cold start, refetch behind it, and under it show the "Offline" chip when there is no connection. The web already keeps two of these for offline use (`W/lib/offline/snapshots.ts`: `bank:due` and the three newest sessions). Delete everything on sign-out after the last flush attempt. Never show user A's cache to user B.

### 1.6 Refresh rules (`W/lib/api/queries/train.ts`, `W/lib/api/queries/weakness.ts:27-37`)

| Data | Fresh for | Refetch on foreground | Notes |
|---|---|---|---|
| Home | 30 s (`W/lib/api/queries/home.ts:4-10`) | yes | patched by realtime events (§13) |
| Badges | 60 s | yes | no polling, even without a socket |
| Today | 30 s; 0 when the training day changed | yes | |
| Bank page | 60 s, keep the old page while loading | yes | at most 10 pages kept |
| Session payload | forever | **never** | items are immutable; a push must not replace a session in play |
| Summary | 0 | no | |
| Themes | 10 min | no | |
| Weakness | 10 min; 0 while computing or updating | yes | send `If-None-Match`; 304 is common |

---

## 2. Endpoints

All are JSON, envelope `{data, meta?}` or `{error: {code, message, fields?, details?, retryAfterSec?, requestId}}`. Registry: `CT/registry/train.ts:51-264`, `CT/registry/home.ts:9-32`. All `auth: member` unless noted.

| Id | Request | Success | Limits and special errors |
|---|---|---|---|
| HO-1 | `GET /api/home` | `HomeData` | |
| R8 | `GET /api/me/badges` | `{bankDue, trainDot, weaknessReady?}` | `trainDot` = `bankDue > 0` or `weaknessReady` |
| R1 | `GET /api/train/today` | `TrainToday` | **Side effect:** the first call of a training day freezes that day's plan (`W/lib/train/today.server.ts:308-320`). |
| R2 | `GET /api/train/bank?view=due\|all&theme=&phase=&source=&cursor=&limit=` | page 1 `BankPage`, `meta {nextCursor, complete}`; with `cursor` `{rows}` + `meta {nextCursor}` | `limit` ≤ 50. Page 1 holds the whole bank (≤ 300 rows, `complete: true`) when it fits. A cursor sent with other filters → 400 `validation_failed`, `details.reason: "cursor_filter_mismatch"`: drop the pages and load page 1. |
| R4 | `GET /api/train/themes` | `{options: ThemeOption[], rating}` | |
| W2 | `POST /api/train/sessions` | `SessionPayload`, 201 new or 200 reused | `Idempotency-Key` **required**. See §6. Body ≤ 16 384 B. |
| R3 | `GET /api/train/sessions/{ref}?include=items\|summary` | `SessionPayload` or `SessionSummary` | 404 if not yours |
| W3 | `POST /api/train/sessions/{ref}/extend` `{after}` | `{items ≤ 10, stream}` | 409 `conflict`, reason `session_ended`; 429 `daily_puzzle_limit`; idempotent on `after` |
| W4 | `POST /api/train/sessions/{ref}/end` `{reason: "done"\|"user"\|"timeout"}` | `SessionSummary` | idempotent; `done` → completed, others → abandoned |
| W1 | `POST /api/train/attempts` `{attempts: [1..50]}` | `AttemptsResult` | ≤ 65 536 B; idempotent per `clientAttemptId`; 402 refuses the whole batch |
| W5 | `POST /api/train/cards/{cardRef}/skip` `{sessionRef: Ref\|null}` | `{suspendedUntil, label}` | idempotent |
| W6 | `DELETE /api/train/cards/{cardRef}` | 204 (also when already removed) | UI only with `bank-remove` |
| W8 | `PATCH /api/train/prefs` | `TrainPrefs` | strict, not empty: `timeZone`, `dayStartHour` 0-6, `releaseHour` 5-12, `bankDailyCap` 5-30, `newPerDay` 0-30 (above the cap → 400 `new_per_day_above_cap`), `autoGrade` |
| TR-5 | `GET /api/train/weakness` | `WeaknessPayload` | `ETag`, 304 |
| TR-12 | `POST /api/train/weakness/recompute` `{timeClasses?, months?: 3\|6\|12}` | 202 `{status: "computing", queuedAt, scopeChanged}` | once per 600 s per member, else 429 with `retryAfterSec`; ≤ 1 024 B |
| TR-13 | `POST /api/train/weakness/seen` `{version}` | 204 | ≤ 256 B |
| | `GET /api/me/milestones` | `MilestonesData` | `auth: user`, flag `account-v3`, `ETag` |
| | `POST /api/reports` | 201, or 200 `duplicate: true` within 24 h | `Idempotency-Key`; 5 per 60 s, 20 per day (`details.reason: "report_limit"`) |

Shared limits: the bucket `train-write` (attempts, extend, skip, remove, prefs, seen) is **120 per 60 s per user**. Session creation: 20 per 60 s and 30 per hour.

**Headers native sends:** `Authorization: Bearer <Clerk session token>`, `Accept: application/json`, `Content-Type: application/json` on bodies, `Idempotency-Key` where required, `x-rc-client: ios|android/<semver> (<build>)` (critic: not `x-rc-build`, which no HTTP route reads; `ARCHITECTURE.md` R10). Do **not** send Clerk session cookies: a request with the cookie and without a same-origin `Origin` is refused with 403 (`W/lib/auth/route-classes/rules.ts:79-88`); a request with only the bearer header passes.

**Idempotency-Key** (`W/lib/api/idempotency.ts:21-52,109-171`): a UUID **v4**, kept 24 h. Same key and same body → the stored answer again (header `Idempotent-Replayed`). Same key, other body → 422 `idempotency_key_reused`. Same key still running → 409 `in_flight` with `retryAfterSec: 2`.

**Client request policy** (`W/lib/api/client.ts`, `request-policy.ts`): timeout 15 s; a GET that has no headers after 3.5 s is sent a second time (first answer wins, header `x-rc-attempt: 2`); POSTs in this area are never sent twice in parallel; a write while offline fails at once with the local code `offline` (attempts are the exception, §9).

### 2.1 Common value sets (`CT/train.ts:17-105`)

| Name | Values |
|---|---|
| Grade | `again`, `hard`, `good`, `easy` |
| ItemKind | `mistake`, `review_position`, `puzzle`, `opening_line` |
| Judgement | `inaccuracy`, `mistake`, `miss`, `blunder` |
| Phase | `opening`, `middlegame`, `endgame` |
| BankSource | `own` ("My blunders"), `missed` ("Missed punishments"). Use the facet's `label`. |
| SessionKind | `daily`, `bank`, `puzzles`, `weakness`, `practice`, `openings` |
| SessionSource | `hub`, `plan`, `bank`, `review_complete`, `summary`, `nav`, `solve_one`, `home`, `picker`, `deeplink`, `weakness` |
| `cardRef` / ItemKey | `^[mpo]_[A-Za-z0-9]{1,24}$`; `m_` a mistake, `p_` a puzzle, `o_` an opening line |
| ThemeKey | `^(rc:)?[A-Za-z0-9]{2,30}$` |
| Ref | `^c[a-z0-9]{20,31}$` |
| Color | `w`, `b` |
| UCI | lower case, `^[a-h][1-8][a-h][1-8][qrbn]?$` |

Constants: bank page 50 rows, whole bank up to 300 rows, 40 items per session, 10 items per extend, 50 attempts per batch, 400 puzzles per day, 10 bank reviews per day (default cap), 5 new cards per day (default).

`NextBatch` (`CT/train.ts:114`): `{at, atLabel, count, whenLabel?, dayStartHour?, dayKey?, todayKey?, todayEndsAt?}`.

**Decoder rule for native:** ignore unknown fields; map an unknown enum value to a neutral case (unknown plan step kind → plain row that opens nothing; unknown milestone kind → generic icon). New optional fields are added to these payloads without a version bump.

---

## 3. Home

**Purpose.** One look at what to do next: continue the last game's review, clear due mistakes, see the week, start a game.

**Source.** `GET /api/home` (`HomeData`, `CT/home.ts:118-137`). View: `W/components/home/{HomeScreen,HomeView,HomeSkeleton}.tsx`, copy `W/components/home/copy.ts`, CSS `W/components/home/home.css` (phone block 163-183), server `W/lib/home/home.server.ts`.

### 3.1 Layout on a phone, top to bottom

One vertical scroll. Side padding 16, top 8, bottom 16, gap between blocks 12. The tab bar stays; there is no top bar title (the greeting is the title).

1. **Greeting**, serif 26 pt, weight 400. `new_user`: "Welcome, {name}." Otherwise "Good {morning|afternoon|evening}, {name}." (`copy.ts:76`)
2. **Stat pills** (hidden for `new_user`), min height 28, 1 px strong border: `stats.ratingLabel.headline` when present ("Blitz 1184", "Blitz 1102?"), then "{n} game this week" / "{n} games this week" (`stats.gamesThisWeek`).
3. **Import row** (only while `import` is not null).
4. **Continue card** (`continue`) or **Start here card** (`startHere`). One of them, never both.
5. **Mistake Bank** card.
6. **This week** card.
7. **Play** card.
8. **Recent games**.

Cards: surface colour, 1 px border, square corners, padding 14. The Continue card is a column: board first (width `max(140, min(screenWidth − 32, screenHeight − 330))`, centred), 16 gap, then text.

On a short screen (height ≤ 700, `home.css:116-124`): hide "Every game you play is reviewed.", hide the week's sub-lines, hide the whole Play card, use 8 pt gaps.

Overlines: mono 500, 11 pt, letter spacing 0.12 em, upper case, soft text. Card headings (h2): 20 pt, weight 500. Start-here title: serif 32 pt.

### 3.2 States

`import != null` is drawn on top of the other two (`copy.ts:86`).

| State | When | Differences |
|---|---|---|
| Loading | first load | Skeleton: a 28 pt title bar, a board block, 4 text bars, 3 card blocks, recent rows (18 pt pill + two bars). |
| `new_user` | no finished game, empty bank, no import running (`home.server.ts:307,333`) | "Welcome", no pills, Start here card, 4 empty dashed thumbs in the bank card, week "Play once to start your streak.", empty recent list. |
| `populated` | otherwise | |
| Import running | `import` set | Import row on top. |
| Offline | no connection | Cached copy + "Offline" chip. Buttons that need the network stay visible and answer "Needs a connection". |
| Error / 402 | §1.5 | |

### 3.3 Blocks, fields and copy

**Import row.** Line 1: "Importing {imported} / {total} games", or "Importing {imported} games" when `total` is null, shown in upper case. Line 2: "Chess.com" or "Lichess", plus " · " and the time when `etaSec` is not null: `< 60` "less than a minute left"; `< 3600` "about {round(sec/60)} min left"; else "about {round(sec/3600)} h left" (`copy.ts:202-219`). A progress bar when `total` is known. Not tappable on the web.

**Continue card** (`HomeContinue`, `CT/home.ts:15`).

| Part | Rule |
|---|---|
| Overline | "Continue · {whenLabel}" |
| Heading | "Review With the Coach"; `kind = clean` "A Clean Game" |
| Board | `fen`, `orient`, `lastMove`. Static. Accessible name: "Your game vs {opponent}, before move {n}. White to move." (`moments`; n and side from the FEN) or "Your game vs {opponent}, final position. {White\|Black} to move." |
| Sentence | game line + result + finding, joined by spaces (`copy.ts:93-121`) |
| Game line | "{openingName} vs {opponent} ({opponentRating})." or, without an opening, "Your game vs {opponent} ({opponentRating})." No brackets when the rating is null. |
| Result | "You won on move {endMove}." / "You lost on move {endMove}." / "Drawn on move {endMove}." |
| Finding, `moments` | 1: "The coach found 1 moment; it is on the board." More: "The coach found {n} moments; the first is on the board." |
| Finding, `clean` | "Clean game · accuracy {accuracy}." or "Clean game." |
| Finding, `analysing` | "Analysing · queued." when `analysis.status = queued` or `total ≤ 0`; else "Analysing · {x} of {y} moves." with `y = ceil(total/2)`, `x = ceil(done/2)`, at least 1 once `total > 0` (`W/features/review/progress.ts:6-10`) |
| Button | "Start Review" (`moments`), "Open Review" (`clean`), "Start Review" **disabled** + progress bar labelled "Analysing your game" (`analysing`) |
| Note | "Every game you play is reviewed." |

Button and board open the review of `gameRef`.

**Start here card** (`HomeStartHere`). Overline "Start here"; board `fen`/`orient` with `ariaLabel`; serif title `title`; text `blurb`; primary button "Play the Opera Game" → `href` (`/play/legend/{slug}?entry=home` or `/position/{ref}`); secondary "Import My Chess.com Games" only when `hasLinkedAccount` is false → connected accounts.

**Mistake Bank card** (`HomeBank`). Heading "Mistake Bank"; right "{due} due".

Line (first match wins, `copy.ts:148-161`, `P/chess-training/src/weakness/voice.ts:38`):

1. new user or `total = 0`: "Mistakes from your games land here as puzzles."
2. `due = 0`: "Nothing due. Next batch {whenLabel}." (without `whenLabel`: "at {atLabel}"); no `nextBatch`: "Nothing due."
3. `topTheme.source = phase`: "{n} of your {total} bank positions are from the {label lower case}." (n = 1: "is")
4. `topTheme.source = weakness`: "{label} is your top weakness ({n} in bank)."
5. any other `topTheme`: "{label} is your most common mistake ({n} in bank)."
6. "{total} positions in your bank."

Thumbs: with `due > 0`, up to 4 `thumbs`, 56 pt boards (min 44), gap 6. Tap → solve that one card (§6.1, `cardRefs: [cardRef]`, source `home`). New or empty bank: 4 dashed squares.

Button (`copy.ts:171`): new or empty → "How It Works" (opens `/how-we-grade`); `due > 0` → "Review {due} · About {m} min", `m = max(1, round(0.75 × due))`, starts the due session; else "Open Mistake Bank".

**This week card** (`HomeWeek`). Heading "This week"; seven 10 pt dots with letters M T W T F S S (`days[0]` = Monday), filled with the accent when true; the row's accessible name is `week.aria`. Line: "No games yet" when both are 0, else "{games} games · {puzzles} puzzles" (singular forms at 1). Sub-line for new users "Play once to start your streak."; otherwise "{ratingLabel.week}." when present ("Blitz 1176 → 1184 since Monday."). Link "See Profile".

**Play card.** Heading "Play"; "Quick Match · 5+3" (online, 5+3 selected), "Challenge a Friend", "Play a Bot".

**Recent games** (≤ 8). Heading "Recent games", link "All Games" when there is at least one. Row min height 56: result pill 52 wide (mono 11 pt; "Win" good colour, "Loss" bad colour, "Draw" neutral), "{opponent} ({opponentRating})", second line "{chip} · {dateLabel}" or "{dateLabel}". Tap → review of `gameRef`. Empty: "Your games appear here after you play or import them." and "Import From Chess.com or Lichess".

### 3.4 Interactions

| Action | Result |
|---|---|
| Pull down **[NATIVE]** | Refetch `/api/home` and badges. |
| "Review {n} · About {m} min" | `POST /api/train/sessions {"kind":"bank","source":"home"}` then the runner. (The web link carries no source, so it is recorded as `hub`, and a thumb as `solve_one`; `source` is telemetry only and does not change which session is reused. Send `home`.) |
| Thumb | `{"kind":"bank","source":"home","cardRefs":["m_…"]}` |
| Everything else | navigation only |

No optimistic updates on Home except the realtime patches (§13).

---

## 4. Train hub

**Purpose.** Today's plan and every way to train. Tab root.

**Source.** `GET /api/train/today` (`TrainToday`, `CT/train.ts:207-261`). View `W/components/train/hub/TrainHubView.tsx:104-202`, text model `W/components/train/hub/model.ts`, behaviour `TrainHubScreen.tsx:38-140`.

### 4.1 Layout on a phone

Top bar "Train". The V3 board also shows a 30 pt avatar at the right that opens Profile. Scroll area padding 4 / 16 / 12, gap 14. A sticky button above the tab bar.

1. **Streak row** (`model.ts:117-120`): 18 pt flame; "{current}-day streak" or "No streak yet" (weight 500); at the right, mono 12 pt upper case: "{plannedMinutes} min today". If `weekdayLabel` ends in "'s plan" (the hours between midnight and 04:00): "{plannedMinutes} min · Wednesday's plan".
2. **Plan card.** Heading "Today’s plan", or "Done for today" when `done ≥ total > 0`; right "{done} of {total} done" (good colour when complete). Then the steps. Then, when `state = nothingdue`, one text line: `due.waitingLine` if present, else "Next {count} reviews arrive {day} at {atLabel}." (1: "Next 1 review arrives …"; no batch: no line).
3. A 429 countdown, only after a refused start.
4. **All training** card.
5. **Sticky button** (top border, padding 8 / 16).

Not on phones: the due strip, the mastery bars, the plan footnote, "Best {n} · resets if you skip 2 days".

**Step row**, 64 pt: number, icon, `title`, `subtitle`, tag, arrow. Tag (`model.ts:18`): `status due` → "Due now" (warn), `next` → "Step {i+1}" (neutral), `done` → "Done" (good, tick). Icons: bank = landmark, puzzles = puzzle piece, lesson and review = open book, import = arrow right. Accessible name: "Step 1 of 2, due now: {title}, {subtitle parts}, about 2 minutes" (`due now` / `up next` / `done`). Tap → the step's `href` through the deep-link mapper (§14).

`title` and `subtitle` come from the server. Examples (`TR/plan.ts`): "Review 3 due mistakes" / "Mistake Bank · ~2 min"; "3 fork puzzles at your level" / "Your top weakness · rating 1512 · ~4 min"; "Review your last game" / "vs tal_fan_77 · the coach found 3 moments · ~1 min"; "Import games" / "Connect Chess.com or Lichess · ~1 min"; "Legend lesson: Morphy's Opera Game" / "Development beats material · ~4 min".

**All training rows** (`model.ts:90-101`, `learn-rows.ts`):

| Row | Sub-line | Tap |
|---|---|---|
| Mistake Bank | "{due} due · {total} positions from your games" (1: "position"); total 0: "Mistakes from your games land here" | Bank |
| Puzzles by Theme | up to 3 themes "Forks 62% · Pins New"; none: "Pick a theme and start" | puzzle runner with the theme sheet open |
| Weakness drills (only when `allTraining.weakness`) | "{label} · {inBank} in your bank" | `weakness.href` |
| Legend lessons (only when `lessons` is present and not empty) | "Morphy 2 of 5 · Tal 0 of 4" | first `nextSlug` → that lesson, else the legends list |
| Opening lines (only when `openingLines.total ≥ 1`) | due: "{due} due"; else "Next due {nextDueLabel}" or "{total} lines saved" | due: `POST sessions {"kind":"openings","source":"hub"}`, label "Starting…" while it runs, 429 "Too many starts. Try again in a moment."; else the openings guide |

**Sticky button** (`model.ts:79-87`): text is always `plan.cta.label` from the server ("Start Today's Plan · ~6 min", "Continue Today's Plan · ~4 min", "Keep Going: Fork Puzzles").

- `start`, `continue`: `POST /api/train/sessions {"kind":"daily","source":"plan"}`, spinner in the button, then the runner. Not optimistic.
- `keep_going`: secondary style, opens `cta.href ?? keepGoing.href`; no button when both are null.
- No button when there are no steps.

### 4.2 States

| State | Look |
|---|---|
| Loading | streak bar, heading bar, three 56 pt rows, a 48 pt button block |
| `default` | as above |
| `nothingdue` | plan line shown; button "Keep Going: …" |
| New member (`plan.basis = new`) | same layout; first step is "Review your last game" or "Import games" |
| Start refused (429) | countdown under the plan, button disabled until 0 |
| Start failed | toast with the error; the button works again |
| Offline | cached plan; start is disabled with "Needs a connection" unless a session is cached (§9.6) |

### 4.3 Timers

- Every 60 s while the screen is visible, and on every return to the foreground: compute the training day from the anchored clock (§1.3). If it differs from `dayKey`, refetch and show the plan skeleton.
- Release timer: if `nextBatch.at` is more than 0 and at most 24 h away, fire at that moment and refetch today and badges (`model.ts:147`).

---

## 5. Mistake Bank

**Purpose.** Every position from the member's own games that they got wrong, on a review schedule.

**Source.** `GET /api/train/bank` (`BankPage`, `CT/train.ts:321-352`; row 281-304). Model `W/components/train/bank/model.ts`, view `BankView.tsx:296-448`, behaviour `BankScreen.tsx`.

The payload never contains the best move. Do not add a call that would reveal it.

### 5.1 Layout on a phone

Top bar "Mistake Bank", back → Train.

1. **Tags row** (`model.ts:416`): "{due} due today", or when `dueRaw > due` "{due} today · {dueRaw} due" (ink style when `due > 0`). In the empty and caught-up bodies also "{all} in bank". When a batch is known: "Next batch {day}".
2. **Tab row:** segments "Due · {n}" and "All · {n}" (n left out when a large filtered bank does not know it); mono count at the right "{n} due" / "{n} in bank" ("50+ in bank" while more pages can load); a filter button (sliders icon with a badge of active filters). First tab is **All**.
3. **List** with sticky group headers.
4. **Sticky button** above the tab bar.

**Row**, 72 pt (`BankRow.tsx`): 56 pt board (`fen`, `orient`, `lastMove`); overline `theme.label`; right "Due" (warn tag) or `nextLabel` ("Tomorrow", "Sat", "Nov 6"); 16 pt judgement icon + "You played {playedSan}"; "vs {opponent} · {playedAtLabel} · move {moveNo}"; five 7 pt mastery dots, gap 3, `mastery` filled (spoken "Mastery 2 of 5"). Board accessible name: "{theme} position from your game vs {opponent}, move {moveNo}". With `bank-remove`, a "⋯" button (spoken "More for {theme}, move {n}") with "Remove From Bank" in the danger colour.

Tap a row → `POST sessions {"kind":"bank","source":"solve_one","cardRefs":["{cardRef}"]}` → runner. Phones have no detail pane.

**Groups** (`model.ts:157-173`). All tab: "Due today · {n}", then "Scheduled later · {n}". When the daily cap holds cards back, the due header is "Due · {n} · {today} today, {rest} on later days" with `n = counts.dueRaw`, `today = min(n, counts.due)`. Due tab: one group; it has a header only in that capped case. Below the Due list phones show "Scheduled later · {total}" with 5 rows and a button "Browse All {all} Positions" that switches the tab.

Keep the server's order (next review first).

### 5.2 Filters

Button opens a sheet "Filter Positions": chips of active filters under "Active" (each spoken "Remove filter {label}"), then single-choice chip groups "Theme", "Phase", "Source" built from `facets` ("{label}" with count `n`). A second tap clears a chip. Changes apply live. Buttons: "Clear All" (keeps the tab) and "Show {n} Positions" ("Show 1 Position"; "Show Positions" when unknown).

- `meta.complete = true`: filter on the device, exactly (`model.ts:122`).
- otherwise: one request per filter with `theme`, `phase`, `source`, `view`; old rows stay at 60 % opacity, a thin progress line after 200 ms; the next page loads 600 pt before the end ("Loading more positions…").

No match: "Nothing matches these filters" + "Clear Filters". Due tab empty: "Nothing is due right now" + "Show All Positions".

### 5.3 The button (`model.ts:194-211`)

`pool` = rows that pass the filters, `visible` = pool narrowed by the tab, `est(n) = max(1, round(0.75 n))`.

1. Unfiltered, a due row exists, `page.start.kind = resume`: "Continue Review · {remaining} Left · ~{est} min"
2. Unfiltered, a due row exists, `start.kind = new` and `n > 0`: "Review {n} Due · ~{est} min"
3. Filtered: `d = min(due rows in pool, counts.due)`; `d > 0`: "Review {d} Due · ~{est} min"
4. Else practice: `why` = "Cap Reached" when due rows exist, else "Nothing Due". One visible row "Drill This Position · {why}", more "Drill These {n} · {why}".
5. No visible row: no button.

Body (`model.ts:422`): `{"kind":"bank","source":"bank","filter":{theme?,phase?,source?},"practice":<true in case 4>}`; leave `filter` out when there is none. Spinner while it runs; 429 → countdown in place.

### 5.4 Empty bank (`state = empty`, `BankStates.tsx:23-80`)

- Example card, 55 % opacity board 72 pt, dashed border: overline "Example", "Loose piece · vs your opponent · move 19", FEN `r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19`.
- Serif 26 pt: "Your mistakes will land here after you review a game". Text: "Every review adds the moments where a better move was there. Each one comes back on a schedule until you find it every time."
- Row "Review Your Last Game" / "vs {opponent} · reviewed" or "· not reviewed yet" when `emptyCtas.lastGame` → that review.
- Row "Import Games From Chess.com or Lichess" / "We find mistakes in your last 100 games" when `emptyCtas.hasLinkedAccount` is false → connected accounts.
- Sticky "Play a Game to Fill Your Bank" → Play.

### 5.5 Caught up (`state = caughtup`, and the member has not chosen a tab or filter; `model.ts:217,367`)

52 pt circle with a check (good colour); "All caught up"; text = "You reviewed today’s {n} positions." with `n = cap − capRemaining` (0: "Nothing is due today.") + " The next batch of {count} arrives {day} at {atLabel}." or, without a batch and with held-back cards, " {dueRaw − due} more wait for tomorrow.". Then a lesson row when `lesson` ("Legend lesson on your top theme", "{title} · {minutes} min"), then "Browse All {all} Positions". Sticky "Train {focusTheme.label} While You Wait" → puzzles with that theme, source `bank`. The "Coming up" chart (`upcoming`) is not shown on phones.

### 5.6 Remove (flag `bank-remove`, `BankScreen.tsx:113-166`)

1. Hide the row at once. Adjust the head on the device (`pageAfterRemovals`, `model.ts:397`): `all`, `due`, `dueRaw` go down, `all = 0` → empty state, `due = 0` → caught up.
2. Undo toast, 6 s: "Removed from your Mistake Bank" · "Undo".
3. After 6 s, or when the screen or app goes away, send `DELETE /api/train/cards/{cardRef}`.
4. On failure put the row back: "Couldn’t remove that position."

### 5.7 Loading and refresh

Skeleton: tag bar and 9 ghost rows (56 pt square, bars 60 % and 40 % wide). The release timer at `nextBatch.at` refetches the page as on the hub.

---

## 6. Sessions: create, resume, end

### 6.1 Bodies (`CT/train.ts:366-396`, all strict: an unknown key is a 400)

| From | Body |
|---|---|
| Plan button; bank step `/train/bank/session?plan=1` | `{"kind":"daily","source":"plan"}` |
| Home "Review {n}" | `{"kind":"bank","source":"home"}` |
| Home thumb | `{"kind":"bank","source":"home","cardRefs":["m_…"]}` |
| Bank button | §5.3 |
| Bank row | `{"kind":"bank","source":"solve_one","cardRefs":["m_…"]}` |
| Review complete, "drill this game" | `{"kind":"bank","source":"review_complete","gameRef":"c…"}` |
| Puzzles, no theme (the server picks the focus theme) | `{"kind":"puzzles","source":"hub"}` |
| Puzzles with a theme | `{"kind":"puzzles","source":"hub","theme":"fork"}` |
| Plan's puzzle step (`&n=3`) | `{"kind":"puzzles","source":"plan","theme":"fork","count":3}` |
| Theme sheet in the runner | `{"kind":"puzzles","source":"picker","theme":"pin"}` |
| "Start Again" | `{"kind":"practice","fromSessionRef":"c…"}` (no `source` key) |
| Weakness drill | `{"kind":"weakness","source":"weakness","pattern":"rc:timePressure","size":10,"mix":true}` |
| Opening lines | `{"kind":"openings","source":"hub"}` |

`cardRefs` 1 to 20; `count` 1 to 10. URL to body mapping for deep links: `W/features/train/session-spec.ts:34-73` (§14).

### 6.2 Server behaviour the client must know (`W/lib/train/sessions.server.ts`)

- **Reuse.** The same body (`source` ignored) on the same training day, with an active session younger than 2 h that has items left → 200 with that session and its `resumeIndex` (711-735). Not for `practice`.
- **One puzzle stream.** Starting a `puzzles` session abandons the member's other active one.
- **Which cards.** `bank` with no filter = due cards, at most the cap left today, at most 20. `cardRefs`/`gameRef` ignore the cap and the due date. `practice: true` = up to 20 cards of the filter with no schedule effect. `daily` = the due cards of the plan (≤ 10) + its puzzles.
- **Empty is a success.** 201 with `items: []` and `empty`: `caughtup`, `cap_reached` or `nothing_matches`.
- `stream: true` only for `puzzles` without `count`.

### 6.3 Idempotency key rule (`W/components/train/hub/session.ts:16-49`)

Create one UUID v4 per tap. Reuse it only while a request with the same body is in flight or timed out (within 10 s). Forget it after any answer. On 422 `idempotency_key_reused` retry **once** with a new key. Never use one key for two taps after an answer: the 24 h replay would return the old session.

### 6.4 Errors on create

| Answer | Inline (hub, bank, drill sheet) | Full screen (opening the runner from a link) (`W/components/train/runner/SessionError.tsx:18-56`) |
|---|---|---|
| 429 `session_limit` | countdown | "Take a Short Break" / "You've started a lot of sessions this hour. Try again {shortly \| in a minute \| in {n} minutes}." |
| 429 `daily_puzzle_limit` | countdown | "That's Today's Puzzles" / "You've solved 400 puzzles today. More tomorrow." |
| 502 `upstream_unavailable` | toast | "Puzzles Are Unavailable" / "Puzzles are unavailable right now. Your Mistake Bank still works." |
| 502 with `details.kind = "disabled"` | toast | "Puzzles Are Taking a Break" / "Puzzles are taking a break. Your Mistake Bank still works." |
| 503 `unavailable` / `maintenance` | toast | "Training Is Unavailable" / "We couldn't start this session. Try again shortly." |
| 404 | toast, go back | card or game gone, or not yours, or flag off |

Buttons on the full screen: "Open Mistake Bank" for the three puzzle errors, else "Back to Train".

### 6.5 Empty session screen (`EmptySession.tsx:10-14`)

| `empty` | Title | Body |
|---|---|---|
| `caughtup` | "All Caught Up" | "Nothing is due right now. Your next positions come back on their schedule." |
| `cap_reached` | "Today's Reviews Are Done" | "You reviewed today's positions. The rest come back tomorrow, so FSRS keeps each day short." |
| `nothing_matches` | "Nothing Matches These Filters" | "No position in your bank matches this filter. Clear a filter to see positions again." |

"Back to Train" (primary), "Open Mistake Bank" (text, not for puzzle sessions).

### 6.6 Resume

Opening `/train/session/{ref}` or a stored session: `GET …/{ref}`. `status = active` → runner, else → summary. Start index = `max(payload.resumeIndex, highest index of an item of this session in the outbox + 1)`; first re-apply the queued pass-1 "Again" copies (§8.3) so the indices match (`runner-store.ts:331-342`). If the app still holds the running state of that session in memory, keep it; never replace it with an older payload.

### 6.7 End (`TrainerRunner.tsx:309-329`)

1. Flush the outbox; wait at most **3 s**.
2. `POST …/end {"reason":"done"}` when every item was handled, `"user"` for "End Session". Ignore a failure.
3. Open the summary with `n` = number graded in the whole session (start index + graded now). If nothing was graded and the member ended it, go to the hub instead.
4. Mark today, bank, home and badges stale.

Offline at the end: skip step 2, show the done block, open the summary when the connection returns (§9.6).

---

## 7. The runner

One full-screen flow for `daily`, `bank`, `puzzles`, `weakness`, `practice` (items `mistake`, `review_position`, `puzzle`) and a second one for opening lines (§7.10). The tab bar is hidden. Sources: `W/features/train/{machine,validate,runner-store,useGrade,rating}.ts`, `W/components/train/runner/*`.

`mode` = "puzzles" only when `payload.kind = puzzles`; every other kind is "bank" mode (`runner-store.ts:122`).

### 7.1 Layout on a phone, top to bottom

1. **Top bar:** back; title "{header.title} · {i} of {n}" (pass-2 copies count; `header.title` is "Mistake Bank", "Puzzles", "Weakness drill" or "Practice"). In puzzles mode, after the title, an icon button "Choose a theme" (shapes icon).
2. **Status block**, 56 pt (44 when the content height ≤ 620, 40 when ≤ 440). Line 1: status, 20 pt weight 500, one line. Line 2 left: "{THEME} · {sourceLabel}" 10 pt, up to 2 lines. Line 2 right: rating line, mono 11 pt.
3. **Board**, full width up to `screenWidth − 32`, never under 220.
4. **Line under the board**, 36 pt, only for items with `context` and content height > 620: "You play White · See It in Your Game" → review of `context.gameRef` at `context.gamePly` (`from=bank`).
5. **Sheet**, fills the rest, scrolls, padding 12 / 16, gap 10, top border.
6. **Control bar**, 64 pt + safe area (56 when short), padding 8 / 16.

Rating line (`TrainerLabelBar.tsx:14-28`): bank mode or no rating "Streak {n}"; puzzles "Rating {r}{ +d| −d} · Streak {n}" (real minus sign, delta only right after a solve). After a miss or a shown solution: "Rating 1512 · streak reset" / "Streak reset". When done: "Session done".

**Sheet content, in order** (`TrainerPanel.tsx:78-121`):

- coach line, when there is one
- "Hint used · counts as Hard", when a hint was used
- grade bar, when graded
- else, bank mode: the **"From your game" card**: overline "From your game"; `context.gameLabel`; "You played {playedSan} · {Inaccuracy|Mistake (warn)|Miss|Blunder (bad)}"; then `context.costText`, but until the member has tried once: "Best move hidden until you try." Below it the rule line (hidden on short screens) "Solved first try: back in {good.label}. Missed: back in under 10 minutes." from `preview`; no rule line for practice.

"Tried" = any move played, or the solution shown, or graded. **Nothing on screen may name the best move or its evaluation before that** (`machine.ts:317`).

**Coach line:** 26 pt round "C" avatar in the accent colour, text, and a "VERIFIED" tag when verified. Box: idle = background colour, 1 px border; good = good colour 8 % fill, 35 % border; bad = bad colour 6 % fill, 30 % border. Fades in over 150 ms.

**Control bar** (`TrainerControls.tsx:105-129`):

| State | Buttons |
|---|---|
| solving | "Hint" → "Show Arrow" → "Hint Used" (disabled) with a lightbulb, and a 52 pt "⋯" |
| wrong | "Try Again" (primary, 1.6 parts) and "Solution" (1 part) |
| graded | text "Grade it above to get the next puzzle" / "…next position" |
| done | the done block's buttons are in the sheet |

Content height ≤ 440: the four grade buttons move into the control bar, 44 pt high, four across. Content height ≤ 620: the grade bar comes before the coach line.

### 7.2 Preparing an item (`validate.ts:91-122`)

Replay with a chess library: `fen` → `setup[0]` (puzzles) → every ply of `solution`. Any illegal ply = **broken item**: skip it, toast "Skipped a position we couldn't load." (warning), send `POST /api/reports` with reason `illegal_move`, go on. `accept` moves that are illegal or equal to `solution[0]` are dropped. The member plays the side to move after the setup. Member plies are 0, 2, 4…; replies are 1, 3, 5….

Prepare the next item while the current one is solved, and have its board ready, so grading shows the next position at once (web target 50 ms).

### 7.3 States and timers (`machine.ts:18-140`)

| State | Enter | Status text | Leaves |
|---|---|---|---|
| `setup` | item has a setup move | "Watch the last move…" | after **400 ms**, the setup move slides, then `solve` |
| `solve` | member's turn | "White to move" / "Black to move"; after the first move "Keep going: White to move" | move, hint, show solution |
| `reply` | right move, plies left | "Good. Black replies…" (the opponent's colour) | after **450 ms** the reply is played, then `solve`; or `graded` if it was the last ply |
| `wrong` | any other legal move | "Not quite." | "Try Again" → `solve` at the same ply; "Solution" → `sol` |
| `sol` | solution asked for (from `solve`, `wrong` or `reply`) | "Here is the solution" | one ply every **600 ms** to the end, then `graded` |
| `graded` | solved or shown | "Correct." / "Solution shown" | a grade tap → next item |

Move input is open only in `solve` on an even ply. The board shows the wrong move until "Try Again". Slides take 180 ms (0 with reduced motion).

### 7.4 Judging a move (`validate.ts:131-142`, `TR/mates.ts:23-51`)

1. equals `solution[ply]` → **best**
2. ply 0 and in `accept` → **accept**
3. `solution[ply]` gives checkmate and the member's move also gives checkmate, at any member ply → **accept** (alternative mates)
4. else → **wrong**

Compare lower-case UCI. A promotion must carry its piece (`e7e8q`); show the promotion picker first.

`best` on the last ply, or `accept` at any ply, ends the item at once (`solvedBy`). A wrong move adds 1 to `wrongs`; its UCI is kept, at most 10.

### 7.5 Marks (`machine.ts:147-154,190-235`)

| Mark | Value |
|---|---|
| wrong move, from / to square | `rgba(210,120,110,.45)` / `rgba(210,120,110,.55)` |
| hint 1: ring on the piece to move | `rgba(3,105,161,.9)` |
| hint 2: ring + arrow from → to | arrow `#0369a1` |
| solved: target square | `rgba(110,187,140,.5)` + badge on it: "best" (spoken "Best move"), or "good" for an accepted other move (spoken "Good move") |
| solution shown: last target | `rgba(120,160,210,.45)`, no badge |

Last move and a king in check are marked as on every board.

**Hints are per item, not per move** (`machine.ts:108,233`): after hint 1 on move 1, the ring also shows on the member's next move, and the button already reads "Show Arrow".

### 7.6 Coach text (`machine.ts:237-315`)

| State | Text | Tone | Verified |
|---|---|---|---|
| solve, hints ≥ 1 | hint text; with 2 hints add " The arrow shows the move." | idle | as below |
| wrong, the move is the one played in the game (`ply 0`, equals `context.playedUci`) and `text.wrongGameMove` exists | `text.wrongGameMove` | bad | `text.verified` |
| wrong, other | "Not the move. {hint text}" | bad | no |
| sol | `text.correct` | idle | `text.verified` |
| graded | `text.correct` | good; idle if shown | `text.verified` |

Hint text for member move k (`k = ply / 2`): k = 0 → `text.hint` (`text.verified`); k > 0 → `text.stepHints[k]` (verified), or "Find the next move. Check every capture and every check first." (not verified).

### 7.7 "⋯" menu (`TrainerMenu.tsx:78-116`), spoken "More: solution, skip, end session"

| Item | Does |
|---|---|
| "Show Solution" | disabled when graded or already showing |
| "Skip for Today" | next item at once; for items with `cardRef`: `POST cards/{ref}/skip {sessionRef}`; failure toast "Couldn't skip that position. It stays due." |
| "End Session" | §6.7 with `user`. No confirmation. |
| "Report a Problem" | dialog below |
| "See It in Your Game" | items with `context` |
| "Analyse with the Coach" | flag `coach`, items with `context`. Not solved yet: confirm "Analyse with the Coach?" / "This shows the answer. Continue?" / "Cancel", "Continue" → show the solution and open the coach at that ply |

**Report dialog:** "Report a Problem"; "What is wrong?" single choice: "The solution is wrong" (default, `wrong_solution`), "There is a better move" (`better_move`), "A move is illegal" (`illegal_move`), "The explanation is wrong" (`text_wrong`), "Something else" (`other`); "Anything else we should know? (optional)" ≤ 500 characters; "Cancel", "Send Report". On send: advance (as a skip, no skip call), then `POST /api/reports {targetType: "puzzle"|"mistake", targetRef: puzzleId or cardRef, reason, note?, fen}`. "Thanks, we'll look at this position." / "Couldn't send the report. Try again later."

### 7.8 Puzzle streams (`useSessionExtend.ts:20-87`)

- Extend when `stream` and 2 or fewer items are left after the current one, one request at a time.
- `after` = the last item in the list with **`pass = 1`**. Never a pass-2 id ("i8b"): that returns items already held and loops until the rate limit is hit.
- Add only unknown `itemId`s. Nothing new, or `stream: false` → the stream has ended (40 items is the limit).
- 409 `session_ended` → end quietly. Any other failure → at the end show "No more puzzles right now."
- At the end while a request runs: "Loading more puzzles…".
- `widened` (`{from, to}`: the rating window was widened): the web prints nothing for it and only sends it to analytics. Do the same.

**Theme sheet** (`ThemePicker.tsx`), bottom sheet at 90 % height, title "Choose a Theme", label "Theme · your mastery". Recommended themes first, else the server's order; the first 7 rows show, the rest under "More Themes" in the groups Tactics (`tactics`, `material`, `special`), Mates, Endgames, Defence. Row min 52: label; "New" (`pct` null) or "62%"; 3 pt bar; "{attempts} puzzles" (1: "puzzle"; this is how many the member has tried, not how many exist), or disabled with "No puzzles at your level yet" when `available = 0`. Selected row: accent at 10 %. Data: `payload.themes`, else `GET /api/train/themes` ("Loading themes…", "Themes are unavailable right now."). A choice creates a new session (source `picker`); on failure stay in the old session: "Puzzles are unavailable right now. Your Mistake Bank still works." (`disabled`: "Puzzles are taking a break. Your Mistake Bank still works.").

### 7.9 Done block (`DoneBlock.tsx:8-50`)

"Session done · {graded} of {total} graded. Next reviews are scheduled." (puzzle stream: "Session done · {graded} graded. Next reviews are scheduled."); "Saving your results…" while this session has queued attempts; the note "No more puzzles right now." when it applies; "See Session Summary"; "Start Again" (graded > 0 and kind is not `practice`), failure "Couldn't start a practice session. Try again."

### 7.10 Opening lines (`OpeningLinesRunner.tsx`, `opening-line.ts`)

Used when `kind = openings`, or every item is `opening_line`. Title "Opening lines · {i} of {n}"; panel "Line {i} of {n}", serif `item.opening.name`, `item.sourceLabel`. The drill itself is the Learn section's line drill fed with `item.opening` (`CT/learn.ts:120-130`: `slug, eco, name, startFen, userColor, plies {san, uci, fens}, ideas[], intro`); no request is needed.

When the line ends: "Line complete." + grade bar. Suggested: "Good" with 0 wrong and 0 shown moves ("Clean run. Good is suggested."), else "Again" ("2 wrong moves and 1 shown move. Again is suggested.").

Attempt: `kind: opening_line`, `cardRef: o_…`, `puzzleId: null`, `wrongMovesUci: []`, `hintsUsed = min(2, shown)`, `solutionShown = shown > 0`, `solved = !solutionShown`, `firstTry = no wrong and none shown`. No skip, no extend, no "Start Again".

---

## 8. Grading, FSRS and rating

### 8.1 Grade bar (`GradeBar.tsx`)

Label "How well did you know it?". Buttons "Again", "Hard", "Good", "Easy", 2 × 2 on phones, min 56 pt, gap 6. Under each label the interval `preview[grade].label` ("< 10 min", "4 days", "3 weeks"), shown only if it contains a digit. The suggested grade has the primary style. The member can pick any grade. Spoken: "Good, next review in 4 days, suggested"; without a preview "Good, practice: no schedule change". Under the buttons one note.

Suggested grade and note (`TR/grade.ts:24-60`), first match:

| Case | Suggested | Note | Rating score |
|---|---|---|---|
| solution shown | again | "You saw the solution, so Again is suggested: it comes back in under 10 minutes." | 0 |
| 1 wrong / n wrong | again | "One wrong try, so Again is suggested." / "{n} wrong tries, so Again is suggested." | 0 |
| hint used | hard | "Solved with a hint, so Hard is suggested." | 0.5 |
| `review_position` solved with an accepted other move | good | "Good enough. The engine's best was {san}." | 1 |
| clean | good | "Solved first time. Pick Easy if it felt instant." | 1 |

`firstTry` = no wrong move, no hint, not shown. Solve streak: +1 on a first try, unchanged with a hint, 0 after a wrong move or a shown solution (it drops at once, not at the grade). Pass-2 copies never change it.

**There is no auto-advance.** Every item waits for a grade tap, puzzles too. `TrainPrefs.autoGrade` exists in the API but no screen uses it.

### 8.2 FSRS stays on the server

Never compute FSRS on the device. The four intervals are computed when the session is built and shipped as `preview` (each `{label, due, days}`); `previewAfterAgain` holds the ones for a second pass. `preview = null` means "practice: no schedule change". After a grade with a preview, info toast (3 s, replaces the previous one): "Back in 4 days", "Back in under 10 min" (`useGrade.ts:63`).

### 8.3 Again → second pass (`TR/grade.ts:81-108`, `runner-store.ts:107,247`)

Again on a **pass-1 item with a preview** inserts a copy: `itemId + "b"`, `pass: 2`, `preview = previewAfterAgain`, `previewAfterAgain = null`, at `min(index + 4, length)`. No copy if it exists already or the list has 40 items. The server does the same, so ids match. A pass-2 item is never copied again.

### 8.4 Puzzle rating preview (`W/features/train/rating.ts`, `P/game-core/src/rating/glicko2.ts:33-111`)

Only for `kind = puzzle`, pass 1, session kind ≠ `practice`, and when `header.rating` is not null. Runs when the item becomes graded, before the grade tap. Glicko-2, one opponent: rating = `item.rating`, RD = 50, score from §8.1. Constants: scale 173.7178, base 1500, τ 0.5, RD clamped to 50-350, volatility ≤ 0.1, ε 1e-6, Illinois iteration. Delta shown = `round(new) − round(old)`. Use 64-bit floats and port the loop as it is.

The server's `AttemptsResult.rating` (full state `{value, rd, vol, provisional}`) replaces the local state, but only from the newest puzzle attempt sent by this screen (`runner-store.ts:295-305`).

### 8.5 What a grade does, in order (`useGrade.ts:78-121`)

1. Ignore a second tap while one is running.
2. Build the attempt (§9.1) and **write it to disk**.
3. Ask the sender to flush now.
4. Go to the next item. Do not wait for the network.
5. Interval toast.
6. Optimistic: `bankDue − 1` in the badge, `me` and Home when the item is pass 1, has a preview, its `cardRef` starts with `m_`, and `countsTowardCap`.
7. Mark today, bank and home stale.
8. Move the screen reader focus to the status line.

From server results: `theme.milestone` → achievement toast "Milestone · {theme lower case} {50|70|90}%".

---

## 9. Attempt outbox and offline

### 9.1 The attempt (`CT/train.ts:573-596`, `useGrade.ts:36-60`), strict

| Field | Value |
|---|---|
| `clientAttemptId` | new UUID; send lower case and match the echo case-insensitively |
| `sessionRef`, `itemId` | from the payload (`"i3"`, `"i3b"`) |
| `cardRef`, `puzzleId`, `kind`, `cardReps` | copied from the item. The server needs `cardRef`, or `puzzleId` with `sessionRef`. |
| `solved` | `!solutionShown` |
| `firstTry` | §8.1 |
| `hintsUsed` | 0-2 |
| `wrongMovesUci` | ≤ 10, lower case |
| `solutionShown` | bool |
| `timeMs` | now − time the item appeared, clamped 0 … 3 600 000 |
| `grade` | the tapped grade |
| `suggestedGrade` | §8.1 |
| `reviewedAt` | now, `2026-12-24T09:15:02.123Z` |
| `stale` | only `true`, when older than 14 days at send time |

### 9.2 Queue (`W/lib/offline/outbox.ts:33-52,191-248`)

Durable, **one queue per user** (key by `user.ref`), at most 500 entries, the oldest dropped first. Entry `{id, at, attempt}`; writing the same id replaces it. Send in order of `reviewedAt`, then `at`. **[NATIVE]** a table in the local database, committed before the screen advances.

### 9.3 Sending

- When: at once after each grade; else at 3 waiting or 4 s after the last write; at session end; on going to the background; on becoming online; on foreground; at app start.
- One sender at a time; batches of ≤ 50 and ≤ 65 536 B; loop until empty.
- **[NATIVE]** on background use a short background task (iOS `beginBackgroundTask`, Android `WorkManager` with a network constraint, unique work per user).

### 9.4 Answers (`outbox.ts:295-308`)

Each attempt gets a result, and **every result is final**: remove the entry for `ok`, `duplicate`, `conflict` and `rejected`.

| Failure of the request | Do |
|---|---|
| 402 `subscription_required` / `payment_update_required` | stop, keep the queue, paywall |
| 401 | keep, refresh the token, one more try after 2 s |
| 429 | keep, try again after `retryAfterSec` |
| 400, 413, 422 | send the entries one by one; drop a single one that is refused again |
| everything else (network, timeout, 5xx, 403, 2xx without `results`) | keep, retry after 1 s, 4 s, 15 s, then wait for the next trigger |

### 9.5 Server rules that explain odd results (`W/lib/train/attempts.server.ts:43-101,367-387`)

- `reviewedAt` is clamped to between 7 days ago and 5 minutes ahead, and never before the session started. Older than 14 days or `stale` → `rejected` / `too_old`.
- The first grade of a session item wins; a second one → `conflict`.
- `cardReps` differs from the card (another device graded it) → `conflict`: nothing rescheduled.
- A first wrong move that is in fact a solving move → `rejected` / `bad_item`. This is what a wrong move-legality or mate check on the client looks like in the data; log it.
- `card.scheduled = false` = practice, logged only.

After each batch use `bankDue`, `capRemaining`, `planDone` (bit i = step i done) and `rating` at once, then mark today, bank, home and weakness stale.

**Sign-out:** try to flush, then delete the queue and all caches. Never send user A's queue with user B's token (`W/lib/offline/attempts-sync.ts:61-66`).

### 9.6 What works offline

| | Offline |
|---|---|
| Solve, hint, solution, grade a loaded session | yes |
| Resume one of the three newest stored sessions | yes |
| Start a session, extend, theme change, skip, remove, report, recompute | no: "Needs a connection" |
| End | go to the done block; send `end` and open the summary when online |
| Summary, weakness, hub, bank, home | last cached copy |

**[NATIVE]** Skip and Remove may be queued too: both endpoints are idempotent.

**[NATIVE] optional:** when the app is online and idle, create nothing by itself. A daily session built early to have it offline would freeze its items, start its 2 h reuse window and count against 30 per hour.

---

## 10. Session summary

**Source.** The answer of `POST …/end`, or `GET /api/train/sessions/{ref}?include=summary` (`SessionSummary`, `CT/train.ts:538-566`). View `W/components/train/summary/*`. No phone board.

If `graded = 0`, `stats.skipped = 0` and there is no local count, go to the hub.

**Layout:** scroll column, padding 16 / 16 / 24, gap 20; the next steps are pinned at the bottom.

1. Overline `eyebrow` ("Session summary · Mistake Bank + forks").
2. `title`, serif 32 pt: "Session complete.", "Done for today.", "A perfect session."
3. `subtitle`, 15 pt.
4. Saving line (below).
5. `milestone.label` as a good-tone tag ("Milestone · forks 70%").
6. Tiles, value mono 32 pt: "{solved} / {total}" "Solved"; "{firstTry}" "First try"; "{withHint}" "With a hint" (`variant = perfect`: "Hints"); "{skipped}" "Skipped" only when > 0.
7. Card "How you graded them · next review": four rows Again, Hard, Good, Easy; bar width `round(n / max(3, largest n) × 90)` %; count; `intervalLabel` ("—" when none). Note: "Again brings a position back today; Easy pushes it out more than a week. The schedule is FSRS."
8. "Themes covered": chips "{label} · {n}".

**Pinned next steps**, rows of 52 pt: lesson (primary) when `next.lesson`; "Continue With Puzzles" with `next.puzzles.note` under it → `next.puzzles.href`; "Back to Train".

**Saving** (`summary/model.ts:5-14`, `SummaryScreen.tsx:26-48`): `n` = graded on the device. While `n > graded`: "Saving your results…" and refetch every 1 s, at most 5 times; then "Some results are still syncing."

States: loading skeleton; error (§1.5); offline "Needs a connection" + "Back to Train".

The server's title and subtitle rules are in `W/lib/train/sessions.server.ts:870-1004`; the app only prints them.

---

## 11. Weakness Profile and drills

**Purpose.** What costs the member points compared with players of their rating, and drills for it.

**Source.** `GET /api/train/weakness` (`WeaknessPayload`, `CT/weakness.ts:190-238`). All copy `W/components/train/weakness/copy.ts:11-123`; model `model.ts`.

**Phone form:** one scroll column, padding 4 / 16 / 16, gap 14. Top bar: back "Train", title "Weakness profile", info button "How this is calculated" (`/how-we-grade#weakness`). The weekly plan (`weekPlan`) and the strengths box are not on phones; strengths are the fourth tab.

`status` chooses the body.

### 11.1 `insufficient`

1. Bullet offer when `offers.includeBullet`: "You have {n} bullet games from the last {months} months. Include them?" + "Include bullet games" → recompute `{"timeClasses":["BULLET","BLITZ","RAPID"]}`.
2. Tag "Preliminary" (warn).
3. Title: `analysed = 0` and `inScope = 0` "Play or import 20 games and we can tell you what keeps costing you points"; else "{max(1, 20 − analysed)} more games and we can tell you what keeps costing you points" (1: "1 more game and …").
4. 8 pt meter at `min(analysed, 20) / 20`, caption "{x} / 20 games analysed" (spoken "{x} of 20 games analysed").
5. Primary: "Import games from Chess.com or Lichess"; when an account is linked and no import runs (`model.ts:138`) "Check for new games". Both open connected accounts.
6. "Or play {20 − inScope} more games here" when above 0 → Play.
7. "What we can see so far": up to 3 `preliminary` cards: `label`, "Seen in {seenIn} of {of} games", tag "Preliminary". None: "Nothing Yet" / "Patterns show after 5 analysed games."
8. "Under 20 games a pattern can be chance." + "How this is calculated".

### 11.2 `computing`

Overline "Building your profile"; title "Analysing {target} games", or "Analysing your {target} newest games" when `inScope > target`; when `target > 20`: "Your profile appears after the first 20; the rest keep improving it."; bar at `progress.pct`; "{pct}% · {eta}" with eta (`TR/weakness/progress.ts:45-50`): null "Working…"; under 90 s "about a minute left"; under 5 400 s "about {round(s/60)} minutes left"; else "about {round(s/3600)} hours left"; when `stalled` "Taking longer than usual. We’ll keep going in the background."; "You can leave this page. We’ll show a dot on Train when it’s ready."; then the four `steps` with `label` and "done" / "in progress" / "waiting".

- Announce to screen readers only at 25, 50, 75 and 100: "Profile {pct}% built", "Your profile is ready".
- `progress.orphaned`: send one recompute `{}` per screen visit; ignore a 429.
- Turning ready while on screen: tag "Ready", "Your profile is ready", the headline, button "See your weakness profile".

### 11.3 `ready`

1. Overline `scopeLabelShort`; `headline.short` serif 22 pt; "VERIFIED" tag (good). With `updating`: chip "Updating with {n} new games…" or "Updating…".
2. List label (`copy.ts:61`): `most_frequent` "Most frequent in your games, by count · per 100 moves"; `vs_band` "Top {n} by points lost · per 100 moves vs {band.label}"; `own_only` the same without "vs …".
3. Rows of `top` as an accordion, one open, the first open at start. Closed row: `rank`, `label`, `trendLabel`, two 5 pt bars with one-decimal values (you = accent; band = `rgba(0,0,0,.25)`, only in `vs_band`), "under 1 min" when `unit = per100_under1min`, chevron. Common scale: `max(1, 1.15 × largest value of all shown rows)` (`model.ts:13`). Spoken: "You 4.2 per 100 moves, rating band 3.1".
4. Open row: 96 pt example board (`example.fen`, `orient`), `where`, button "Drill · {inBank} in bank" ("Drill" at 0) → drill sheet, link "Legend lesson: {title}".
5. When `more` is not empty and the mode is not `most_frequent`: "{n} more patterns found. All {total} have drills." + "See all" / "Show fewer".
6. "Breakdown" tabs: "By phase", "Clock", "Openings", "Strengths". No Clock tab when `breakdown.clock` is null, with the note "These games have no clock data, so there is no Clock tab."
   - By phase: `sentence`; 3 rows "You 88 · band 84" ("You 88" without a band; "Not enough moves yet"), 6 pt bars, bad colour when you < band; legend "You", "Players rated {band}".
   - Clock: `sentence`; 4 columns 120 pt high, height `max(2, round(per100 / max × 100))` %, 0 for null; spoken `ariaLabel`.
   - Openings: columns "Family", "Games", "Score"; note "Most played" / "Most points lost" / "Best score"; empty "Not enough games per opening yet."
   - Strengths: "What you already do well"; the sentences, or "Nothing stands out yet. Strengths show once a pattern holds across 20 games."

The top pattern changed between two ready payloads → toast "Your weakness profile changed: {label} is now your top pattern."

**Seen:** when `status ≠ computing`, `version > seenVersion` and the "ready" flash is gone: `POST …/seen {version}` once per version; turn the Train dot off at once (keep it when `bankDue > 0`).

### 11.4 `failed`

- `failure.retryable`: "We couldn’t build your profile" / "Something went wrong while comparing your games. Your games and Mistake Bank are fine." / "Retry" → recompute `{}`. This one is optimistic: the screen turns to `computing` at once with `pct = round(15 + 0.7 g + (g ≥ 100 ? 1 : 0))`, `g = min(100, floor(100 × min(analysed, 20) / 20))`, "Working…", and goes back to `failed` on an error (toast "Couldn’t rebuild your profile") (`W/features/train/weakness/useRecomputeWeakness.ts:21-70`). After success refetch the profile and mark today stale. After a second failure add "If this keeps happening, contact hello@playchess.tech" and "Event ID {8 characters}". 429: "Your profile was asked for recently. Try again in {m:ss}".
- not retryable: "Profile updates are paused" / "We’re not building new profiles for a short while. Your games and Mistake Bank are fine. Check back later today." No button.

### 11.5 Drill sheet (phone: bottom sheet, up to 70 % height)

Title "Drill {row label, first letter lower case}". Segments "10 positions" / "20 positions" (first is default). Checkbox "Fill with matched Lichess puzzles" (default on). Then the mix line and the button. Rules (`TR/weakness/drill.ts:107-137`):

```
matchable = row.matchable
mixEff  = matchable && (mix || inBank == 0)
own     = mixEff ? min(round(size * 0.6), inBank) : min(inBank, size)
puzzles = mixEff ? size - own : 0
total   = own + puzzles
near    = rating == null ? "at your level" : "near {rating}"      // WeaknessPayload.rating
mixLine = mixEff ? (own == 0 ? "{puzzles} matched Lichess puzzles {near}"
                             : "{own} from your games + {puzzles} matched Lichess puzzles {near}")
                 : "{own} from your games only ({inBank} in your bank)"
button  = "Start drill · {total} positions · ~{round(total * 0.5)} min"
```

The checkbox is locked with a reason when: pattern `rc:timePressure` "Matched puzzles have no clock, so this drill uses your own positions only"; not matchable "No matching puzzles for this pattern"; `inBank = 0` "None of your {noun} positions are in your bank; this drill uses matched puzzles". `total = 0`: button disabled, "No positions to drill yet. They’re added as your games are reviewed."

`{noun}` is not in the payload. Table (`TR/themes.ts:402-446`): fork fork · pin pin · skewer skewer · discoveredAttack discovered-attack · doubleCheck double-check · sacrifice sacrifice · exposedKing exposed-king · kingsideAttack kingside-attack · queensideAttack queenside-attack · hangingPiece free-piece · trappedPiece piece-trap · backRankMate back-rank mate · smotheredMate smothered-mate · mateIn1/2/3 mate-in-1/2/3 · promotion promotion · advancedPawn advanced-pawn · rook/pawn/bishop/knight/queenEndgame rook-/pawn-/bishop-/knight-/queen-endgame · queenRookEndgame queen-and-rook-endgame · rc:recapture recapture · rc:defendedTarget defended-piece · rc:pawnStructure pawn-structure · rc:kingSafety king-safety · rc:development development · rc:missedThreat threat · rc:timePressure time-pressure. Unknown pattern: leave the noun out ("None of your positions …"). §18.4 removes this table.

Start: `{"kind":"weakness","source":"weakness","pattern","size","mix": mixEff}`. 400 with `details.reason` `empty_drill` or `unknown_pattern`, and other failures: "Couldn’t start the drill". 429: "Too many sessions. Try again in {m:ss}".

A drill link for a pattern that is not in the ready profile opens the profile without the sheet.

### 11.6 Updates

Socket events patch the payload (§13). Only when computing or updating **and** the socket is down **and** the app is in front: refetch after 5 s, then every 3 s for 20 times, then every 10 s, stop after 15 min (`W/lib/api/queries/weakness.ts:33`).

---

## 12. Streaks and milestones

**Three different streaks. Do not mix them.**

| Streak | Field | Rule |
|---|---|---|
| Day streak | `TrainToday.streak.current` / `best` | training days in a row; one missed day is forgiven: gap of 1-2 days adds one, a longer gap restarts at 1, and it shows 0 after more than 2 days (`TR/streak.ts:19-34`). Server only. |
| Solve streak | `header.solveStreak` in a session | §8.1. Client counts, starts from the payload. |
| Week dots | `TrainToday.streak.week` (trained), `HomeWeek.days` (played or trained) | Monday first |

Attempt results carry `dayStreak`; refresh the hub from the server instead of computing it.

**Milestones** (`GET /api/me/milestones`, `CT/players.ts:55-69`): `{achieved ≤ 100, next ≤ 20}` of `{kind, key, title, detail, fen, href, progress, target, achievedAt}`. Panel (`W/features/profile/MilestonesPanel.tsx`) on Profile: achieved list with small boards from `fen`, then "Next" at 45 % opacity with a progress bar `progress / target`. All text from the server.

Catalogue (`P/domain/src/milestones/definitions.ts`): `FIRST_REVIEW` "First game reviewed" · `REVIEWS_100` "First 100 games reviewed" · `RATING_PEAK` "New {pool} high: {peak}" · `STREAK_7` "7-day training streak" · `BANK_FIXED_50` "50 mistakes fixed" · `MATE_LIKE_LEGEND` · `LEGEND_SET` · `TOURNAMENT_PODIUM`.

Awarded live by the socket event `milestone:awarded` → achievement toast, 6 s, title and detail.

Theme milestones (50 / 70 / 90 % mastery) are separate: they arrive in attempt results and the session summary, never in the milestones list.

---

## 13. Realtime (user room; `P/contracts/src/socket/user.ts:40-181,316`)

| Event | Payload | Do |
|---|---|---|
| `bank:due_changed` | `{v, bankDue, dueRaw, total, nextAt}` | write `bankDue` into badge, me, Home; refetch today, bank, Home (rule below) |
| `mistakes:added` | `{v, games, added, cardsAdded, total, bankDue}` | same |
| `analysis:done`, `analysis:batch` | review fields + `bankAdded {count, plies} \| null`, `bankDue \| null` | same when the bank fields are present; `bankAdded` also fills the game-over line |
| `analysis:progress` | `{gameRef, gradedPlies, totalPlies}` | Home Continue card, only for the game shown as analysing, only upward |
| `import:progress` | `{v, runRef, provider, phase, seen, imported, total, analysed}` | Home import row, same provider, never lower |
| `import:finished` / `import:failed` | | Home: remove the row and refetch / refetch now |
| `weakness:progress` | `{v, pct, step, etaSec, stalled, analysed, target, importDone, importTotal}` | patch `progress` |
| `weakness:ready` | `{v, snapshotKey, status, version, bumped, topLabel}` | refetch weakness; `bumped` → Train dot on |
| `milestone:awarded` | `{v, kind, key, title, detail}` | toast, milestones stale |

**Refetch rule** (`W/lib/realtime/handlers/train.ts`, `invalidateThrottled.ts`): at most one refetch per key per 30 s (the last one always runs); nothing while the app is in the background, only mark stale. After a reconnect with a gap: mark all of these stale. **Never refetch a session payload from an event.**

Game-over line (`W/components/train/slots/bank-line.ts`): "+1 position added to your Mistake Bank (move 13)." / "+2 positions added to your Mistake Bank (moves 13, 19)."; move = `floor((startPly + ply) / 2) + 1`.

---

## 14. Deep links

Server payloads carry **web paths** (`href`). Native needs one mapper from path to screen, used for payloads, universal links and push. Families in this area:

| Path | Native target |
|---|---|
| `/home`, `/train`, `/train/bank` | Home, hub, bank (`?view=due\|all&theme=&phase=&source=`) |
| `/train/bank/session?plan=1` | create `daily` |
| `/train/bank/session?card={key}` · `?cards=a,b` · `?game={ref}` · `?theme=&phase=&source=own\|missed&practice=1` · none | create `bank` (`session-spec.ts:34-61`) |
| `/train/bank/session?s={ref}`, `/train/puzzles?s={ref}`, `/train/session/{ref}` | resume, §6.6 |
| `/train/session/{ref}/summary?n={n}` | summary |
| `/train/puzzles?theme={key}&n={1-10}&source={source}&pick=1` | create `puzzles`; `pick=1` opens the theme sheet |
| `/train/weakness`, `/train/weakness/{slug}?from=` | profile; with the drill sheet of the row whose `slug` matches |
| `/review/{ref}?ply=&from=` | review |
| `/learn/lessons/{slug}?from=`, `/legends`, `/learn/openings` | Learn |
| `/play…`, `/play/legend/{slug}`, `/position/{ref}`, `/games`, `/profile/{ref}`, `/settings/connected` | their sections |
| `/how-we-grade` (`#weakness`) | web page in an in-app browser, or a native page |
| `/pricing…` | the native paywall |

An unknown path opens the web page in an in-app browser. **Opening a session-creating link creates a session: never prefetch or preload it.** Validate `theme`, `card`, `ref` with the patterns in §2.1 and ignore bad values, as the web does.

---

## 15. Boards against code

Phone boards `V3iPhone*` and `V3Android*` have the same content; only sizes differ (status and home insets 54/34 against 36/24; runner board `min(358, height − 456)` on 393×852 against `min(380, height − 428)` on 412×915; theme sheet insets 102/106 against 84/96).

| Subject | Board | Code (use this) |
|---|---|---|
| Button case | mixed | Title Case for buttons and headings; the Weakness Profile keeps sentence case |
| Bank filter button | in the top bar | in the tab row. On native the top bar is a fair choice; keep the badge. |
| "Scheduled later" rows on the Due tab | compact, 64 pt, 48 pt board | same row as the list. The compact row is fine. |
| Hub avatar | 30 pt at the right of the top bar | not in the web app's phone hub |
| Grade bar | 2 × 2 | 2 × 2 (four across only at very low heights) |

---

## 16. Sounds and haptics

**The web trainer is silent and has no haptics.** Sounds exist only for games (`W/lib/hooks/useChessSound.ts`: move, capture, check, castle, promote, game-start, game-end, illegal, tenseconds, notify). **[NATIVE]** proposal, matching `05-design-system.md` §6 and off when the app's sound switch or the ringer is off:

| Moment | Sound | Haptic |
|---|---|---|
| Setup move, reply, solution step | move / capture / check | none |
| Member's move, right | move / capture / check | light impact |
| Wrong move | illegal | error |
| Item solved (best or accept) | the move's own sound | success |
| Solution finished, shown | none | none |
| Hint | none | selection |
| Grade tap | none | selection |
| Summary, `variant = perfect`; milestone toast | none | success |

---

## 17. Analytics

Keep the web's event names so funnels join; add a platform property. Send only with consent. Screens: `home_viewed {state, due, has_continue}`, `home_continue_clicked {kind}`, `home_bank_cta_clicked {due}`, `home_import_clicked {surface}`, `train_hub_viewed {state, due_shown, due_raw, plan_done, plan_total, streak}`, `train_plan_started {steps, est_min, resumed}`, `train_hub_link_clicked {target}`, `bank_viewed`, `bank_filter_applied`, `bank_solve_one_clicked {mastery}`, `bank_see_in_game_clicked`, `bank_card_removed {undo}`. Runner: `train_session_started {kind, source, theme, size, items, counts_toward_cap, resumed, widened}`, `train_item_shown {kind, theme, rating, pass, index}`, `train_item_graded {grade, suggested, overridden, first_try, hints, wrongs, time_ms, interval_days, kind, pass, offline}`, `train_session_completed` / `train_session_abandoned {kind, solved, total, perfect, duration_s}`, `train_summary_next_clicked {target}`. Sync: `train_attempt_conflict`, `train_offline_flush`, `train_plan_step_completed`, `puzzle_rating_changed`, `theme_milestone_reached`, `streak_extended`, `streak_reset`. Never send usernames, FENs or refs.

---

## 18. Backend changes

**Nothing blocks native here.** Every screen above can be built on the current API with a bearer token. The changes below are improvements, except 18.2, which is needed for training reminders.

1. **Server clock (small, recommended).** Today the web takes `serverNowMs` from page rendering; JSON clients only have the `Date` header. Add `serverNow: IsoDT.optional()` to `TrainToday` (`CT/train.ts:207`), `BankPage` (`CT/train.ts:321`) and `HomeData` (`CT/home.ts:118`), filled in `W/lib/train/today.server.ts` (the returned object of `getTrainToday`, from `now`), `W/lib/train/bank-page.server.ts` and `W/lib/home/home.server.ts`. Until then use `Date`.
2. **Native push for `MISTAKES_DUE`, `REVIEW_READY`, `WEEKLY_PROGRESS` (needed for reminders).** The kinds, switches, quiet hours and reminder times exist (`P/domain/src/notify/dispatch-rules.ts:36`), but `POST /api/me/push-subscriptions` takes only Web Push (`CT/notifications.ts:22-28`: an https endpoint and `p256dh`/`auth` keys; platforms `web`, `ios_pwa`, `android`, `desktop`, `CT/notifications.plain.ts:70`), and the worker sends only Web Push (`apps/analysis-worker/src/notify/{webpush,dispatcher}.ts`). (critic) Settled: a separate `/api/me/push-devices` route (R9, `10` §9.5), not a second body on this one. APNs and FCM tokens need: a second body shape and platform values in `CT/notifications.ts` and `notifications.plain.ts`; storage in the push subscription model of `P/db/prisma/schema.prisma` (a migration file); `W/app/api/me/push-subscriptions/route.ts` and `W/lib/notify/subscriptions.server.ts`; two senders beside `webpush.ts`. The notifications analyst owns the design. The tap target of `MISTAKES_DUE` is `/train/bank/session` or `/train`.
3. **402 body.** `details.upgradeUrl` (`W/lib/api/route.ts`) is a web price page. Keep it for the web; native reads `details.reason`. If store rules forbid even receiving the link, leave it out when the request says it is native.
4. **Drill noun (small).** Add `noun: z.string().max(40).optional()` to `WeaknessRow` (`CT/weakness.ts:105`), filled from `weaknessNoun(r.pattern)` (`TR/themes.ts:496`) in the row builder `TR/weakness/payload.ts:89-99`. It removes the table in §11.5. `WeaknessRow` is a strict object, so web and server must ship together, and the field must be optional.
5. **Session source.** The server stores `source`; no new value is needed. To separate platforms use analytics, not a new enum value.
6. **Hrefs.** Keep them as paths. Add a contract test that lists every path family the train and home payloads can emit (`TR/plan.ts:25-287`, `W/lib/train/today.server.ts:108,350`, `W/lib/train/sessions.server.ts` summary `next`, `W/lib/home/home.server.ts` `startHere`, `P/domain/src/milestones/definitions.ts`), so a new one cannot reach old apps unseen.
7. **Compatibility rule for released apps.** Web clients update at once, store apps do not. From the first store release, in `CT/train.ts`, `CT/home.ts`, `CT/weakness.ts`: do not remove or rename a field, do not make a request field required, add enum values only where clients have a fallback. The minimum-version answer is 426 `client_upgrade_required` from the `x-rc-client` header (critic: `01` §11.1 A1).

---

## 19. Owner decisions

1. **Flags at store launch:** `home`, `train`, `weakness`, `bank-remove`, `learn-v3`, `account-v3`, `coach` on for all native users, or some off? Apple reviews what the reviewer's account sees.
2. **Sounds and haptics in the trainer** (§16): the web has none. Add them?
3. **The word "FSRS"** appears in member copy (cap reached, summary note, waiting line). Keep, or rewrite for both web and native?
4. **Grade labels and no auto-advance:** every puzzle needs a grade tap. Keep that for puzzle streams on phones, or use the unused `autoGrade` setting to advance after a clean solve?
5. **Lichess credit.** The web hides "Puzzles from the Lichess open database (CC0)" on phones. CC0 does not require it. Suggestion: show it in the theme sheet's footer and on the licences page.
6. **Milestone copy** still waits for sign-off (phase 10 plan §14 Q8).
7. **Reminder push:** `mistakes_due` push is on by default (`CT/notifications.plain.ts:41`). When does the app ask for permission: after the first finished session (suggestion), or in onboarding?
8. **Undo on "End Session":** no confirmation on the web. Keep?

---

## 20. Risks

1. **Chess library differences.** Alternative mates, promotions and legality must match chess.js, or good moves are called wrong and the server answers `bad_item`. Share a fixture set (§21).
2. **Glicko port.** A different loop or 32-bit floats show deltas that jump when the server answers.
3. **Extend loop.** Using a pass-2 id as `after` once spent the whole 120-per-minute write limit and blocked grading.
4. **Lost grades.** Advancing before the attempt is on disk loses it when the OS kills the app.
5. **Long offline use.** Grades older than 7 days are dated 7 days ago; older than 14 days are refused; intervals shown offline come from the time the session was built.
6. **Two devices.** The same card graded on both → the second is a `conflict` and is dropped silently. Do not show an error; refresh.
7. **Token expiry in the background.** A flush after a long sleep gets a 401 first: refresh, then retry, never drop.
8. **Rate limits with retries.** 30 sessions per hour: a retry loop with a new idempotency key each time locks the member out for an hour.
9. **Frozen plan.** Any early `GET /api/train/today` (widget, background refresh) at 04:01 freezes the day's plan before the night's games are analysed. Do not call it from widgets or background jobs; use `/api/me/badges`.
10. **Spoilers.** `solution`, `accept` and `costText` are in the payload while the member solves. Keep them out of logs, crash reports, accessibility labels and screenshots of errors.
11. **No phone boards** for Home, summary, drill sheet and three weakness states: a design pass is needed before pixel review.

---

## 21. Test list

Share JSON fixtures from the web tests so both apps and the web judge alike:

1. `prepareItem` / `judgeMove`: setup move, promotion with and without piece, castling as `e1g1`, `accept` at ply 0 only, alternative mate at ply 0 and ply 2, illegal solution ply → broken.
2. State machine: every row of §7.3, hint kept over plies, solution from `wrong` and from `reply`.
3. Suggested grade, note, first try, streak: §8.1 table.
4. Again copy: position `min(i + 4, n)`, id, previews swapped, none on pass 2, none at 40 items, none in practice.
5. Glicko: 20 states from `glicko2` with preset `PUZZLE`, equal to 1e-6.
6. Resume: queued attempts with a pass-1 Again and a graded pass-2 copy give the web's index.
7. Outbox: kill the app right after a grade; 402, 401, 429, 400, 413, 5xx; user switch; 500-entry cap; same id twice.
8. `after` is never a "b" id.
9. Day word at 23:59, 00:30, 03:59, 04:01 local, across a DST change, and with the device clock two days off.
10. Bank button labels: all five cases of §5.3; group headers with `dueRaw > due`.
11. Drill preview: `inBank` 0, 3, 6, 25 × size 10, 20 × mix on, off × matchable yes, no.
12. Accessibility: largest text size on hub, bank rows, grade bar; screen reader through one full item.
