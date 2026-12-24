# 08 — Game Review, archive, share, legend compare, practice, AI coach

Build spec for iOS (SwiftUI) and Android (Compose). Everything here was read from the code on branch `native-apps`; where a design board or plan differs, the code's value is given.

**Path shorthand in citations**

| Short | Path |
|---|---|
| `C/` | `packages/contracts/src/` |
| `CA/` | `packages/chess-analysis/src/` |
| `GC/` | `packages/game-core/src/` |
| `W/` | `apps/web/` |
| `R/` | `apps/web/features/review/` |
| `CO/` | `apps/web/features/coach/` |

Contents: 1 Shared rules · 2 Wire types · 3 Evaluation, icons, board drawing · 4 Game-over review card · 5 Review screen · 6 Key moments · 7 Review complete · 8 Share analysis · 9 Shared position · 10 Legend compare · 11 Practice · 12 Games archive · 13 AI coach · 14 Backend changes · 15 Native decisions and test list

---

## 1. Shared rules

### 1.1 Transport

- Base: the web origin. Auth: `Authorization: Bearer <Clerk session token>`. The route wrapper resolves the user with Clerk `auth()` (W/lib/api/context.ts:122-126); middleware runs Clerk on API routes and never redirects them; the cross-site guard only applies to cookie sessions and anonymous writes (W/lib/auth/route-classes/rules.ts:79). Clerk tokens are short-lived: fetch a fresh one per request, and again before each SSE request.
- Success `{"data": …, "meta"?: …}`. Error `{"error":{"code","message","fields"?,"details"?,"retryAfterSec"?,"requestId"}}`. Default client timeout 15 s (W/lib/api/client.ts:24).
- `private-etag` GETs: send `If-None-Match`; a 304 keeps the cached body.
- `Idempotency-Key`: lower-case UUID v4. Same key + same body replays (header `Idempotent-Replayed`); same key + other body → 422 `idempotency_key_reused`.
- Modes: **user** = signed in; **member** = active trial or subscription.
- 401 → sign-in. 402 `subscription_required`, `details.reason` ∈ `trial_available | trial_used | expired | payment_failed | paused` → paywall (§13.11 has the coach copy). 402 `payment_update_required` → update payment. 503 `maintenance` → maintenance state.

### 1.2 Feature flags

`GET /api/me` → `flags: Record<string, boolean>` (C/http/me.ts:96). Hide the entry when false; never show a dead button.

| Flag | Gates |
|---|---|
| `review-share` | Share Analysis, `/api/review/{ref}/share` (404 when off) |
| `review-lapsed-read` | A lapsed user may read A1, A2, A8, A9, G1 (writes stay member) (W/lib/services/analysis/reader.ts:16) |
| `review-llm-text` | "THE COACH IS WRITING…" state |
| `coach` | Every coach entry and endpoint (404 when off) |
| `coach-voice` | Listen on coach answers |
| `coach-feedback` | Report menu on coach answers |
| `coach-hint-llm`, `coach-legend-chip` | Server only |
| `train` | Mistake Bank toggle and bank lines on Complete |
| `learn-v3` | "Another Position" on Compare |
| `play-hub-v3` | Share Position |
| `import-v3` | Source tabs, import banner and import link in the archive |
| `account-v3` | Bulk review, Export PGN, push prompt after a review |

### 1.3 Realtime

Socket.IO events arrive in the user's room. Every payload has `v: 1` (C/socket/analysis.ts). Screens that need it: game-over card, Review, Archive, Compare, Coach.

| Event | Payload (besides `v`) | Client action |
|---|---|---|
| `analysis:queued` | `gameRef, position, etaSec` | status queued |
| `analysis:progress` | `gameRef, from, gradedPlies, totalPlies, evals[], best, j, depthP50` | merge (§5.4) |
| `analysis:writing` | `gameRef, at?, of?` (≤ 8, both or neither) | writing line |
| `analysis:done` | `gameRef, analysisVersion, accuracy, momentsCount, headline, coachLine, isClean, bank:null, bankAdded?{count,plies}, bankDue?` | refetch A1; patch A2 and archive row |
| `analysis:failed` | `gameRef, gradedPlies, totalPlies, failedAtPly, retryable, retryAt, code` | failed state; keep graded moves |
| `analysis:batch` | `done, failed, queued, refs[≤20], bankAdded?, bankDue?` (at most one a minute) | archive refetch |
| `compare:ready` | `gameRef, status: ready\|failed` | refetch A9 and A2 |
| `games:changed` | `gameRef?` | archive refetch |
| `review:text_ready` | `gameRef, color, status: ready\|fallback, promptVersion` | refetch A1 and A2 |
| `entitlement:changed` | see C/socket/user.ts:84 | refetch `/api/me`; coach paywall on/off |

Progress frames: every 2 plies or 300 ms, ≤ 8 plies each (C/socket/analysis.ts:16-20). After a reconnect (`session:hello`) refetch the visible query; events are not replayed.

### 1.4 Server-sent web paths

The server returns web paths in data. Map them to native routes; never open them in a web view.

| Field | Shape | Native route |
|---|---|---|
| `compareHref` | `/review/<ref>/legend` | Compare |
| `replayHref`, `practice.href` | `/practice?game=<ref>&ply=<n>[&from=]` | Practice |
| `backHref` | any app path | pop, else map |
| `drillHref` | `/train/bank/session?game=<ref>` | Train session |
| `details.upgradeUrl` | `/pricing?…` | Native paywall |

Deep links to accept: `/review/<ref>[?ply&m&tab&from]`, `/review/<ref>/complete`, `/review/<ref>/share`, `/review/<ref>/legend[?tab&ply]`, `/review/<ref>/coach[?ply&explain=1&q&from]`, `/coach[?q&from]`, `/practice?game|position|fen`, `/games[?…]`, `/r/<code>`, `/s/<code>`. Builders: C/http/plain.ts:75 ff., W/lib/coach/links.ts:34-56.

### 1.5 Endpoints

Rate limits are per user. "RL" = 429 `rate_limited` with `retryAfterSec`.

| Id | Method and path | Mode | Body / query | Success | Errors to handle |
|---|---|---|---|---|---|
| A1 | GET `/api/review/{ref}` | user* | – | ReviewDTO | 404 (also not your game), 402 |
| A2 | GET `/api/review/{ref}/status` | user* | – | ReviewStatusDTO | 404, 402 |
| A3 | POST `/api/review/{ref}/analyse` | member | `{"reason":"opened"\|"regrade"}` | 202 (200 if done) `{status: queued\|running\|done, position, etaSec}` | 409 `skipped`, 410, RL 10/60 s shared with A4, A9b |
| A4 | POST `/api/review/{ref}/retry` | member | `{}` | 202 `{status:"queued", resumeFromPly, etaSec}` | 409 `already_running`/`not_failed`, 410 |
| A5 | PATCH `/api/review/{ref}/progress` | member | §6.6 | 204 | 400, 404, 409, 413; RL 120/60 s shared A5-A7 |
| A6 | PATCH `/api/review/{ref}/moments/{ply}` | member | `{"inBank":bool}` | `{ply, inBank, card:{ref,dueAt,dueLabel}\|null}` | 409 `not_bankable` |
| A7 | POST `/api/review/{ref}/complete` | member | `{}` | `{accuracy, moments, found, revealed, isClean, bestThisMonth, completedAt}`; repeat safe | 409 `analysis_not_done` |
| A8 | GET `/api/review/{ref}/pgn` | user* | – | `text/x-chess-pgn; charset=utf-8`, attachment | 409 before done |
| A9 | GET `/api/review/{ref}/legend[?include=explanation]` | user* | – | LegendCompareDTO | 404 |
| A9b | POST `/api/review/{ref}/legend/compute` | member | `{}` | 202 `{status:"computing"}` | 409 `already_ready`, 410 after 3 attempts |
| A10 | POST `/api/review/{ref}/share` | member | `{showUsername=true, momentPly?, from}` + optional Idempotency-Key | 201 new / 200 same live link: ShareDTO | 409 `analysis_not_done`; RL 5/60 s; 20 a day (`details.bucket:"share-daily"`) |
| A11 | PATCH `/api/share/{code}` | user, owner (critic: not member) | `{showUsername}` | ShareDTO | 404, 410; RL 10/60 s |
| A11d | DELETE `/api/share/{code}` | user, owner (critic: a lapsed member can still revoke) | – | 204 | 404 |
| G1 | GET `/api/me/games` | user* | §12.2 | GameRowDTO[] + meta | 402 |
| G2 | POST `/api/me/games/review-batch` | member | `{"refs":[≤50]}`, Idempotency-Key **required** | `{queued,…}` | RL 10/3600 s |
| G3 | GET `/api/me/games/export.pgn?refs=a,b` (≤500) or `?all=1` | member | – | PGN text | – |
| PR1 | GET `/api/practice/context` | member | exactly one of `game`(+`ply`), `position`, `fen` | PracticeContextDTO | 400 `illegal_position`, 404 |
| SP1 | POST `/api/shared-positions` | member | §9 | 201 `{code,url}` | 409 `live_game`, 422, 429 |
| SP2 | GET `/api/shared-positions/{code}` | public | – | SharePublic | 404, 410 |
| SP3 | DELETE `/api/shared-positions/{code}` | user, owner (critic: not member) | – | 204 | 404 |
| CO1-9 | `/api/coach/*` | member | §13 | – | – |

\* lapsed members get 402 unless `review-lapsed-read` is on.
Registry: C/http/registry/review.ts:26-27 (limits), :49-188; share.ts:6-59; archive.ts:16; practice.ts:11; play.ts:128-158; account.ts:451-466; coach.ts:28-178.

---

## 2. Wire types

All names, nullability and limits are from the zod contracts. `Uci` = `/^[a-h][1-8][a-h][1-8][qrbn]?$/`; `Ref` = `/^c[a-z0-9]{20,31}$/`; `Color` = `"w"|"b"`; instants are UTC ISO strings ending in `Z`. Decode unknown fields leniently and unknown enum values to a safe default.

### 2.1 ReviewDTO (C/http/review.ts:299)

```
v: 1
ref: Ref
status: "none"|"queued"|"running"|"done"|"failed"|"skipped"
game: {
  mode: "online"|"friend"|"bot"|"legend_bot"|"tournament"|"imported"
  source: "replay"|"chesscom"|"lichess"
  startFen: string            // replay moves from here
  startPly: int >= 0          // absolute ply of the first move (0 = White's move 1)
  tc: { label, timeClass: string|null, initialSec: int, incSec: int }
  result: "1-0"|"0-1"|"1/2-1/2"|"*"
  endLabel: string            // "resigned", "on time" …
  playedAt: ISO, playedAtLabel: string
  opening: { eco, name } | null
  legend: { name, compareHref } | null
}
players: { w: PlayerCard, b: PlayerCard }
you: Color
moves: string                 // space-separated UCI
san: string                   // space-separated SAN, same count
clocks: int[]                 // ms left after each ply; may be empty
analysis: {
  version: int, engineLabel, depthLabel
  gradedPlies: int, totalPlies: int
  evals: int[]                // §3.1; evals[i] = position BEFORE ply i; up to totalPlies+1
  best: string                // space-separated UCI; "-" = unknown; token i = best move at ply i
  j: string                   // one char per ply (§3.2)
  accuracy: { w: int|null, b: int|null }
  phaseAccuracy: { w: [opening, middlegame, endgame], b: … }  // -1 = phase not reached
  phases: { middlegamePly: int|null, endgamePly: int|null }
  counts: { w: int[13], b: int[13] }   // index = judgement code
  failure: { failedAtPly, retryable, retryAt: ISO|null, code } | null
  queue: { position, etaSec } | null
} | null
review: {
  textStatus: "pending"|"template"|"ready"|"fallback"|"composed"
  textJobQueued?: bool
  summary: { t: string, v: bool }[]   // <= 4
  coachLine: { t, v } | null
  phaseLine: string, headline: string|null
  isClean: bool
  bestPly: int|null, bestDecision: string|null
  moments: MomentDTO[]                // <= 3
  progress: { momentIndex: 0…3, startedAt: ISO|null, completedAt: ISO|null }
} | null
share: { code, url, expiresAt, showUsername } | null
```

`PlayerCard {name, rating: int|null, initials (1-2), kind: "member"|"bot"|"external"|"legend", isYou, provisional?}`.
Failure `code`: `engine_failed | worker_stalled | timeout | internal`.
**Ply index:** every `ply` in review payloads is an offset from the start position of this game (0 = first move played here), not an absolute ply. Move number = `floor((startPly + i) / 2) + 1` (CA/codec.ts:302).

### 2.2 MomentDTO (C/http/review.ts:140)

```
ply: int; moveLabel: "17." | "17…"; judgement: judgement key
playedUci, playedSan, bestUci, bestSan
accept: Uci[1…3]          // moves that count as found (within 2 win% of best)
line: string              // best line, 1-8 UCI; line[0] is the best move
lineSan: string
winBefore, winAfter: 0…100   // mover's POV
intent: "attack"|"defend"|"trade"|"improve"|"unsure"
ask: string               // the question
why: {t,v}[1…3]
plan: { attack, defend, trade, improve, unsure: string }  // feedback per chip
inBank: bool
card?: { ref, dueLabel } | null   // absent = Mistake Bank off
result: "found"|"found_retry"|"revealed"|null
attempts: int
```

### 2.3 ReviewStatusDTO (C/http/review.ts:365)

```
v: 1
analysis: { status, gradedPlies, totalPlies, failedAtPly: int|null, retryable, retryAt: ISO|null, code|null, etaSec: int|null }
review: { ready, accuracy: int|null, momentsCount: 0…3, isClean, coachLine: string|null, coachLineVerified?: bool }
comparison: LegendSummaryDTO | null
bank: { count, plies: int[] } | null
```

`LegendSummaryDTO {status: "facts_ready"|"narrating"|"ready"|"failed", legendName, legendResult: "white_won"|"black_won"|"draw", matched, compared, divergence: {ply, moveLabel, userSan, legendSan, by: "user"|"opponent"}|null, rows: {n, yours, legend, mark: "match"|"split"|"none"}[≤6], outcomeLine, compareHref, replayHref|null}`.

### 2.4 ReviewCompleteView (C/http/review.ts:494)

Needs a new endpoint (§14 B1).

```
v: 1; ref
header: { eyebrow, opponentName, resultLabel }
accuracy: int|null
moments: { ply, moveLabel, fenAfter, playedSan, bestSan, judgement, why0: string|null, result|null, inBank? }[≤3]
found, reviewed: 0…3
isClean, bestDecision: string|null, brilliant: int
standouts: { ply, moveLabel, fenAfter, san, judgement, caption }[≤3]
bestThisMonth, partial, shareEnabled: bool
added?: 0…3; nextDueAt?: ISO|null; nextDueLabel?: string|null; drillHref?: string|null   // absent = train off
```

### 2.5 LegendCompareDTO (C/http/legend.ts:101)

```
v:1; ref; status: "facts_ready"|"narrating"|"ready"|"failed"; attempts: 0…3; analysisStatus
legend: { name, fullName, year: int|null, title, positionRef }
you: Color; players: {w,b}; startFen; startPly; matched; compared
divergence: { ply, moveLabel, by, userUci, userSan, legendUci, legendSan, fenBefore } | null
evalAtDivergence: { userWin: 0…100, legendWin: 0…100 } | null
legendResult; legendTotalMoves: int|null; userResult: "win"|"loss"|"draw"
summaryLine; paragraph (≤600); outcomeLine
yourLine:   { uci: "e2e4 …", rows: { n: "12.", w: SAN|null, b: SAN|null, mark }[] }
legendLine: same
practice: { ply, href, botElo }
hasExplanation; explanation: StaticExplanation|null; audioUrl: URL|null; updatedAt
```

`StaticExplanation {fen, segments: {visuals[], narration, startTime, endTime}[], alignment?: {words[], startTimes[], endTimes[]}}`; times in seconds. `explanation` is null unless `?include=explanation`.
Visual: `{type, squares?, color?, from?, to?, san?, count?, square?, symbol?, icon?, score?, description?, triggerTime?}`, `type` ∈ `highlight | arrow | showMove | clearVisuals | resetBoard | undoMoves | annotateSquare | annotate | showEvalBar`.

### 2.6 GameRowDTO (C/http/games.ts:291)

`{ref, color, result: "win"|"loss"|"draw", opponent: {name, rating|null, kind, provisional?}, headline|null, opening: {eco,name}|null, positionTitle|null, tc: {label, timeClass|null}, playedAt, playedAtLabel, ratingDelta: int|null, source, finalFen, analysisStatus, momentsCount: 0…3, accuracy|null, hasComparison}`.

### 2.7 Share, practice

- `ShareDTO {code, url, imageUrl, expiresAt, showUsername}` (C/http/share.ts:47). Code `/^[0-9a-hjkmnp-tv-z]{8}$/`. Links live 30 days. Image 1200 × 630 PNG.
- `PracticeContextDTO {source: "game"|"position"|"fen", fen, sideToMove, humanColor, title, fromLabel|null, botElo, backHref, compareHref|null, planLine|null}` (C/http/practice.ts:50).

---

## 3. Evaluation, icons, board drawing

### 3.1 Stored evals (CA/codec.ts:13, :205-262)

White's point of view.
- `|e| < 29000`: centipawns (clamped ±9999).
- `|e| ≥ 29000`: mate, `n = 30000 − |e|` moves, sign = the winner. `n = 0` is checkmate on the board.

```
cpOf(e)    = |e| >= 29000 ? sign(e)*1000 : clamp(e, -1000, 1000)
winPct(e)  = 50 + 50 * (2 / (1 + exp(-0.00368208 * cpOf(e))) - 1)     // White, in [2.46, 97.54]
viewer POV = you == "w" ? winPct : 100 - winPct
```
(CA/winpct.ts:9-28)

Eval shown at board position `k` (0 = start, after ply `k−1`): use `evals[k]` only when `k ≤ gradedPlies`, else "not graded" (R/model.ts:126).

- **Score text**, viewer POV: `+0.4`, `−1.3` (U+2212 minus), `M3`, `−M3` (R/model.ts:150).
- **Words**, White POV cp: > 250 "White is winning"; > 80 "White is better"; mirrored for Black; else "About level"; mate 0 "Checkmate" (R/model.ts:139-147).

### 3.2 Judgements (CA/codec.ts:30-68)

`j` alphabet `".BGbEgkFNIMSX"`; index = code. Ignore `j[i]` when `i ≥ gradedPlies`.

| Code | Char | Key | Label | Colour (light and dark) | Asset (`W/public/board_icons/svg/`) |
|---|---|---|---|---|---|
| 0 | `.` | – | Not graded | – | – |
| 1 | `B` | `brilliant` | Brilliant | `#19a69f` | `brilliant.svg` |
| 2 | `G` | `great` | Great | `#5b8bb5` | `great_find.svg` |
| 3 | `b` | `best` | Best | `#7d9d3e` | `best.svg` |
| 4 | `E` | `excellent` | Excellent | `#7d9d3e` | `excellent.svg` |
| 5 | `g` | `good` | Good | `#83997a` | `good.svg` |
| 6 | `k` | `book` | Book | `#a88865` | `book.svg` |
| 7 | `F` | `forced` | Forced | `#83997a` | `forced.svg` |
| 8 | `N` | `interesting` | Interesting | `#5b8bb5` | none: disc in that colour with "!?" |
| 9 | `I` | `inaccuracy` | Inaccuracy | `#b68e33` | `inaccuracy.svg` |
| 10 | `M` | `mistake` | Mistake | `#ce8025` | `mistake.svg` |
| 11 | `S` | `miss` | Miss | `#e06b4f` | `missed_win.svg` |
| 12 | `X` | `blunder` | Blunder | `#ca3431` | `blunder.svg` |

Icon map: W/components/board/badge-icons.ts:5-18. Colours: W/app/globals.css:395-397. The icons are the owner's own artwork: use them, do not redraw them or substitute other icons (critic: confirmed by `ARCHITECTURE.md` R20; ignore the "draw in code" note in `05` §8.7). End-of-game icons: `winner.svg`, and `checkmate_`, `resign_`, `draw_` + `white|black`, coloured by the king on the square (BadgeLayer.tsx:14).

Grading happens on the server; clients never classify. For help text only: error when the mover's win% drops ≥ 5 (inaccuracy), ≥ 10 (mistake), ≥ 15 (blunder) (CA/classify.ts).

### 3.3 Reason line (port of CA/text/reasons.ts:52-104)

Shown after "19.Qd2 · Miss." for the current move. `bestSan` = the SAN of `best[i]` in the position before ply `i`: it needs the chess **rules** port of `04`, not an engine (critic).

| Judgement | Text (without a known best move) |
|---|---|
| Book | Known opening theory. |
| Forced | The only legal move. |
| Best | The engine’s top choice. |
| Excellent | Almost as good as the engine’s move, {best}. (Almost as good as the engine’s move.) |
| Good | Fine; {best} was a little better. (Fine; the engine had a slightly better move.) |
| Great | The only move that keeps {the win \| the draw \| the hold}. — mover's win% before: ≥ 70, ≥ 40, else |
| Brilliant | A sound sacrifice. |
| Interesting | An interesting try. |
| Inaccuracy, Mistake, Blunder | Engine preferred {best}. (The engine had a better move.) |
| Miss | Missed {best}, a mate in {n}. / Missed {best}, which wins a {piece}. / Missed {best}. (Missed a chance here.) |
| Not yet graded, running | Still analysing this move. (R/model.ts:168) |

Miss gain: if the stored eval before the ply is a mate for the mover → "a mate in n"; else if the best move captures and the static exchange on that square wins material → the captured piece. If the exchange evaluator is not ported, use "Missed {best}." (a true, shorter form).

### 3.4 Board layers

Order, bottom to top: last move, highlights, selection, premove, check, rings, dots, pieces, arrows, badges.

**Badge** (BadgeLayer.tsx:33-42): 34 % of a square, at the top-right corner of the square, pushed out 9 %, clamped inside the board. In % of the board:
`left = min((col+1)*12.5 − 4.25 + 1.125, 95.75)`, `top = max(row*12.5 − 1.125, 0)`; `col`,`row` are display coordinates after orientation.

**Arrows** (ArrowLayer.tsx:44-87), in an 800 × 800 space (square = 100): round-capped shaft 18 wide; start inset 20, tip inset 14; head a triangle 42 long, 52 wide; shaft ends at the head's base. Knight moves draw an L, long leg first, head on the last leg.

| Colour name | Value | Shaft / head opacity |
|---|---|---|
| default | `rgba(251,191,36)` | 0.45 / 0.55 |
| `pv-1`…`pv-5` | `#6ebb8c #78a0d2 #dcaa64 #aa82c8 #d2786e` | 0.50 / 0.65 |
| any other token or raw colour | as given | 0.85 / 0.90 |

Authored colour words map green→pv-1, blue→pv-2, yellow and orange→pv-3, purple→pv-4, red→pv-5 (ArrowLayer.tsx:24-31).

**Square highlights** (globals.css:386-391), light: green `rgba(110,187,140,.40)`, red `rgba(210,120,110,.38)`, blue `rgba(120,160,210,.38)`, orange `rgba(220,170,100,.40)`, purple `rgba(170,130,200,.35)`, yellow `rgba(235,185,60,.38)`. Dark alphas: .30, .28, .28, .30, .25, .28.
Last move: light `oklch(0.879 0.169 91.605 / 0.3)` = `#FFD230` at 30 % (critic: converted value, as in `05` §8.4), dark amber-500 at 25 %. Ring: 3 px inside the square, `bad` colour.

Tokens used below (light / dark): bg `#FAF9F6`/`#000`, surface `#FFF`/`#0A0A0A`, text `#1A1A1A`/`#FFF`, text-soft 62 % of text, border 8 %/10 %, border-strong 15 %/20 %, fill `#f5f3f0`/`#161616`, accent `#3D3229`/`#FFF`, accent-fg `#FFF`/`#000`, good `#4f6b3a`/`#8fae74`, warn `#8a5a12`/`#d39b45`, bad `#a3412e`/`#e07b63`, sky `#0369a1`/`#0ea5e9` (globals.css:276-371, :404-488). Corners are square. Fonts: Geist (text), Geist Mono (moves, numbers, labels), Instrument Serif (headings).

---

## 4. Game-over review card

Lives on the finished-game screen. Source: R/game-over/model.ts. One A2 query keyed by game.

**Seed** (`:61-84`): when the game ends, seed the status from `game:result.review {status: "queued"|"skipped", etaSec}` or from the bot-game complete response. A cached status other than `none` always wins over a seed; a seed's legend block may fill a missing one. Then fetch A2.

**States** (`:137-186`):

| Status | Primary button | Line under the result |
|---|---|---|
| queued | disabled "Analysing · 0%" + spinner | "Waiting for the engine · about N s" (§5.5) + progress bar |
| running | disabled "Analysing · N%", N = min(99, floor(graded·100/total)) | "Analysing · move X of Y" + bar |
| done | "See What the Coach Thinks" (`coach` on) or "See Your Review" | "Accuracy 91 · 1 moment to learn from" / "Accuracy 97 · Clean game"; then coach line ≤ 160 chars, VERIFIED tag only if `coachLineVerified` |
| failed | "Open Review" | "Review paused · retrying" (retryable) / "Review paused" |
| skipped, or < 6 plies played | none | none |
| none, ended < 60 s ago | as queued | as queued |
| none, older | "Open Review" | – |

Plies played = result ply − start ply. All primaries go to the Review screen. Announce "Analysis ready" to assistive tech when it turns done.

**Live updates**: socket events; when the socket is down poll A2 at 2, 4, 8, 15, 15… s, stop after 180 s; if no event for 45 s while running, read A2 once. If the game is a legend game and the block is missing at done, read A2 once more.

**Reopened finished game** (`:208-218`): "Too short to review." (no link) · "Open Review · analysing N%" · the done CTA · "Open Review".

**Legend block** (`:242-292`), when `comparison != null`, whatever the analysis state. Label "Legend comparison". Sentence (count in bold, moves in mono, legend's move in sky):
- no divergence: "You followed Morphy to the end."
- by user: "You matched Morphy for **2 of 3** moves, then left Morphy’s path with 12.Ba4 (Morphy played 12.O-O-O)."
- by opponent: "You matched Kasparov for **6 of 6** moves before the game left Kasparov’s path on 25…Kb6 (the original game went 25…Kxd4)."
- by opponent, `compared == 0`: "The game left Kieseritzky’s path on 18.Nb6 before your first move (the original game went 18.Bxd7)."

Table columns: move, You, {Legend}, ✓ or ×. Then `outcomeLine`, "Compare with {name}" → Compare, and "Replay from Move N" → Practice when `replayHref` and a divergence exist.

---

## 5. Review screen

Route `/review/<ref>`. Purpose: grade a finished game, step through it, then guess the key moments. Sources: R/components/ReviewScreen.tsx, ReviewPanel.tsx, ReviewFooter.tsx, StatusCards.tsx, SummaryPanel.tsx, R/copy.ts, R/model.ts, R/review.css.

### 5.1 Phone layout

Tab bar hidden. Top to bottom:

1. **Top bar**: back; title "Review · vs {opponent}" (mono, uppercase label); trailing coach icon "Ask the Coach" (rule in §5.8).
2. **Opponent strip**, 40 pt high (36 when the free height ≤ 620): avatar initials, name, rating (`≈` prefix for bots, `?` suffix when provisional), and at the right a 96 × 8 horizontal eval bar. Your own strip is hidden on phones; your accuracy is in the sheet (review.css:44, :57).
3. **Board**, full width, floor 220 pt.
4. **Move strip**, 48 pt (Summary mode only): 7 plies centred on the current one, mono 13, 44 pt targets, current cell tinted accent 14 % (review.css:208-211).
5. **Pinned status card** when queued, running, failed or skipped.
6. **Sheet**: grab handle 36 × 4, padding 8/16/12, gap 10; scrolls; min height 132 and at least 40 % of the free height (review.css:47-55, :212, :265). "More below" cue at the bottom edge when content is cut; tap scrolls 80 %.
7. **Footer**, 64 pt + safe area. Summary: grid `44 | 1fr | 44 | 44`, gap 8, padding 8/16 = previous move, primary, next move, ⋯ menu. Moment: `44 | 1fr | 44` = previous moment, primary, next moment (disabled until answered).

Sheet content in Summary mode: accuracy line + game meta label → coach block → clean note or "No turning points…" note → eval graph → current-move line (badge, "19.Qd2", reason).

Tablet landscape may show both player strips, a 14-wide vertical eval bar, a Coach/Moves switch, the counts table and the phase line; these are not on phones.

**Horizontal eval bar**: track `#2a2a2a`, fill `#d9d4cb`, width = White's win%, anchored left, or right when the board is Black at the bottom; 250 ms ease-out (review.css:131-133). Ungraded: 50 %. Accessibility: "White winning chances 64 percent, +0.4 for you" / "Evaluation not graded yet".

### 5.2 Board in Summary mode

Position after ply `p` (−1 = start). Last move highlighted; badge of ply `p` on its target square; check ring; **no arrows** (R/components/ReviewBoardColumn.tsx:50-93). Piece animation 120 ms. Opens on the last ply (ReviewScreen.tsx:97). Accessibility label: "Game review board. After 19.Qd2" / "Game review board. Start position". Swipe left/right on the board or strip may step moves; long-press on the step buttons may jump to first/last (web has separate First/Last buttons on desktop only).

### 5.3 States

| State | Pinned card | Sheet | Primary button |
|---|---|---|---|
| none / queued | spinner "Waiting for the engine · about N s", engine line, note | current-move line only | "Analysing… 0%" disabled |
| running | spinner "Analysing · move X of Y" + "N%", 4 pt bar, "Stockfish 18 · depth 18 · on our server", note | moves graded so far | "Analysing… N%" disabled |
| writing (after `analysis:writing`) | "Finding your key moments…", "… · 2 of 4" when `at/of` given; pct = 95 + floor(4·min(at,of)/of) | same | "Analysing… N%" disabled |
| failed, retryable | bad tone: "Couldn’t finish analysis", failure line, countdown, link "What Happened?" | moves stay; graded ones keep badges | "Retry Analysis" |
| failed, terminal | "We couldn’t analyse this game. Your moves are still here." | same | "Report a Problem" → help/contact |
| skipped | "This game is too short to review." | current-move line | "Back to My Games" |
| done, moments, not completed | – | summary | "Start Review · 1 Moment" / "Start Review · N Moments" |
| done, `isClean` or no moments | – | good-tone note | "Done" → Complete |
| moment open | – | §6 | §6 |
| not found | full page: "We Couldn’t Find That Review" / "The link may be wrong, or this game isn’t one of yours." / "Back to My Games" | – | – |
| locked (402) | paywall for `details.reason` | – | – |
| refresh failed | banner "Couldn’t refresh the review. Your progress is saved." + "Try Again" | cached | as before |

Copy (R/copy.ts:7-65, :68-90; R/model.ts:241-273):
- Note while analysing: "You can step through the moves already. Badges and the coach appear as each move is graded, usually within half a minute." Hide it when height ≤ 620.
- Moves, not plies: X = max(1, ceil(graded/2)), Y = ceil(total/2) (R/progress.ts:6). Percent = round(graded/total·100).
- Queue: "Waiting for the engine", + " · about N s" (min 1), or " · about N min" from 60 s.
- Failure line: "The engine stopped at move X of Y." then "Moves A to B are graded below." / "Move A is graded below." / "No move was graded before it stopped."
- Countdown to `retryAt`: "Trying again in N s." → "Trying again now."
- Toasts: "Couldn’t start the analysis. Try again." (action "Retry"); "Retry failed. Try again in a minute."
- Current move, ungraded: "Not graded yet"; after a failure "Not graded" + "The engine did not reach this move."; start: "Start position".
- No moments: "No turning points to review in this game."
- Clean: "No blunders, mistakes or misses. Nothing to drill from this one." + `bestDecision`. If you lost, replace `bestDecision` with the clean-loss line unless the summary already has one (R/copy.ts:153, CA/text/clean.ts): "You kept the balance; the result came from elsewhere." / "You kept the balance; the game ended by resignation, not on the board." / "You kept the balance; the clock decided this one." / "You kept the balance; the game ended when you left it."
- Accuracy: "Accuracy 85 · opp 89"; one side only "Accuracy 85"; none → omit (R/copy.ts:106).
- Meta: "Rapid 10+0 · C59 Two Knights · 0–1 resigned" (R/copy.ts:135).

### 5.4 Loading and live data (R/useReviewData.ts, R/live.ts)

1. Load A1 (cache first). Replay `moves` from `startFen` into FENs, last moves and checks.
2. `status none` and you are a member → POST A3 `{"reason":"opened"}`, showing queued at once. 409 `skipped` → skipped. 410 → terminal failure. Other error → back to `none` + start-failed toast.
3. `status done` and `analysis.version < 1` → A3 `{"reason":"regrade"}` silently (current grading version is 1).
4. Merge `analysis:progress` (CA/codec.ts:358-397):

```
if no analysis, or status is done/skipped        -> ignore (done refetches)
if ev.gradedPlies <= graded                      -> ignore (stale)
if ev.from > graded                              -> refetch A1 (gap)
else splice at ev.from: evals (pad 0), best tokens (pad "-"), j (pad ".")
     gradedPlies, totalPlies = ev's; failure = null; queue = null; status = running
```

   Throttle gap refetches to the next checkpoint: spacing `s = min(40, max(10, ceil(total/7)))`, next = `(floor(graded/s)+1)·s` (C/http/plain.ts:33-47).
5. `analysis:done` → refetch A1. If the user is on the last ply and has not touched the panel, cross-fade to the summary over 300 ms; never move a user who is stepping (ReviewScreen.tsx:137-151). Then ask for notifications permission context `review_complete` (flag `account-v3`).
6. Socket down for 3 s → poll A2 at 2, 4, 8, 15 s…, stop at 180 s, only in the foreground. When A2 shows more plies than the cache, refetch A1. Socket up but silent for 45 s while running → read A2 once.
7. On foreground: refetch A1 when not done.
8. Retry (A4): show queued at once. 409 `already_running` → keep. 410 → terminal. Else restore the failed card + toast.
9. Lapsed reader: no A3-A7 calls; hide Start Review writes behind the paywall.

### 5.5 Eval graph (R/components/EvalGraph.tsx:38-104, R/model.ts:323-370)

- Full width × 72 pt, logical size 540 × 72. Show when at least one ply is graded.
- Point `k` (0…gradedPlies): `x = k/totalPlies·540`, `y = 72 − viewerWinPct(k)/100·72`. Down-sample to 240 points.
- Layers: mid line at y = 36 (text 20 %); area from the curve to the bottom, accent 12 %; line accent 1.5; vertical ticks 2 wide in the judgement colour at `x(i+1)`, **your moves only**, for brilliant, inaccuracy, mistake, miss, blunder; dashed 3/3 line at the current ply.
- Tap or drag: `ply = floor(x/width·totalPlies)`; ignore ungraded plies.
- Axis captions: "Move 1" · "Tap the graph to jump" (web: "Click…") · "End".
- Accessibility: "Evaluation graph. Ticks mark your errors; select a move on the graph to jump." Expose as an adjustable element whose value is "19.Qd2, Miss".

### 5.6 Coach block (R/components/CoachLine.tsx)

28 pt accent avatar "C"; paragraph 15/22 from `summary` (or a moment's text). Tag above it: "VERIFIED" in good colour when `textStatus` is `ready` or `fallback` and every sentence has `v = true`. "THE COACH IS WRITING…" when `textStatus == "template"`, `textJobQueued == true`, flag `review-llm-text`, and not verified. When `review:text_ready` brings new text, swap with a 150 ms fade. Moves in the text are mono (§13.7).

### 5.7 Menu (⋯), in order (R/components/ReviewMenu.tsx:89-134)

1. Flip Board
2. Share Analysis — flag `review-share`; disabled until done → §8
3. Share Position — flag `play-hub-v3`; disabled until done → §9, `{sourceGameRef, sourcePly}` of the board; sheet title "From your game", subtitle "Move 23 · White to move"
4. Ask the Coach — §5.8
5. Download PGN → A8, share sheet, file `replaychess-<white>-vs-<black>-<yyyy-mm-dd>.pgn` (C/http/plain.ts:53). A8 answers 409 before done, so disable it until done
6. Compare with {Legend} — when `game.legend` → §10
7. How We Grade Moves → help page
8. Back to the Game → finished game

### 5.8 Opening the coach (R/components/ReviewCoach.tsx:36-52, W/lib/coach/links.ts:63-76)

Entry shown when flag `coach`, member, and status done.
- In a moment: `{ply: moment.ply, explain: true}`; label "Ask About This Move".
- Otherwise with review ply `p`: if the move's judgement is inaccuracy, mistake, miss or blunder → `{ply: p, explain: true}`; else `{ply: max(0, p+1), explain: false}`. The coach's `ply` is the position **before** that ply.

---

## 6. Key moments

Sources: R/moments.ts, R/useMomentWalkthrough.ts, R/useReviewProgressSync.ts, R/components/KeyMomentStepper.tsx, R/bank.ts.

### 6.1 Flow

Start Review opens moment `resumeIndex` = `completedAt ? 0 : clamp(progress.momentIndex, 0, n−1)` (moments.ts:310). Deep link `?m=1…3` opens that moment. Phases: `ask → tried* → found | found_retry | reveal`, `ask ⇄ pickLine` (chip chosen), and `line` after an answer.

**Grading a guess** (moments.ts:51), local, no request: correct iff the UCI (with promotion piece, lower case) is in `accept`. No wrong try before → `found`; else `found_retry`. `acceptedAs` = `best` if it equals `bestUci`, else `alt`. Wrong tries are unlimited. The board accepts any legal move of the side to move.

### 6.2 Board per phase (moments.ts:183-259)

| Phase | Position | Marks | Caption |
|---|---|---|---|
| ask, pickLine | before the move | previous move highlighted | Before move 17 · White to move |
| tried | before the move | `bad` rings on the tried from and to squares; the piece goes back | same |
| found, found_retry | after your accepted move | last move; green highlight on the target; `best` badge if it was the best move, else a best arrow | You found Qc1 |
| reveal | after the move you played | last move; its judgement badge; best arrow | After 17.b3 · arrow shows Qc1 |
| line, step 0 | before the move | previous move | Best line from move 17 |
| line, step n | after n line plies | last move | Best line · Qc1 Bg4 … |

Best arrow colour `#7d9d3e`. The eval bar follows the position (before = `k`, after = `k+1`); in `line` keep `k`.

### 6.3 Panel, top to bottom (KeyMomentStepper.tsx:75-165)

1. "Moment 1 of 3 · Move 17" and progress dots 18 × 3, current 28 × 3.
2. Coach block: `ask` while asking (never VERIFIED), `why` after.
3. While asking: wrong-try note (bad tone) "Not quite: {san} isn’t the move here. Try again, or reveal the answer."; hint "Play your move on the board, or pick your plan"; chips **Attack · Defend · Trade · Improve a Piece · Not Sure** (44 high; tap again to unpick; group label "What were you considering?"); for the chosen chip, note `plan[key]`.
4. After: when found, good-tone note "You found it: {best} is the engine’s move. In the game you played {played}." or "You found it: {san} is as good as the engine’s {best}. In the game you played {played}."; rows "You played 17.b3 · Inaccuracy" (badge) and "Best was Qc1 · green arrow" (best badge); buttons "Show Line"/"Replay Line" and "Ask About This Move"; best line text with played plies full colour, the rest 45 %; Mistake Bank toggle.

### 6.4 Footer

Primary: asking → "Reveal the Answer"; answered → "Next Moment", last → "Finish Review" (busy "Finishing…"). Left arrow "Previous Moment"; on the first moment it returns to the summary.

**Show Line**: from the position before the move, play `line` one ply every 600 ms; with reduced motion jump to the end. "Replay Line" once finished.

### 6.5 Mistake Bank toggle

Visible when flag `train` is on or `card` is present in the payload (even null). Label "Add this position to my Mistake Bank", on = `inBank`. A6, optimistic. Toasts: "Added to Mistake Bank · next review {tomorrow}" (day words lower case, weekdays keep their capital) / "Added to Mistake Bank" / "Removed from Mistake Bank" with "Undo". Errors: "This position can't be added to your Mistake Bank" (`not_bankable`), else "Couldn't update your Mistake Bank"; roll back. Afterwards mark train, home and badge data stale.

### 6.6 Progress sync (A5)

`{"momentIndex": 0…3, "events": [{"type","ply","at","uci"?,"correct"?,"chip"?}]}`; types `viewed` (once per opened moment), `attempt` (uci, correct), `plan_picked` (chip), `revealed`, `show_line`. At most 50 events and 8 192 bytes per request.
Debounce 1 s; flush at once on background, leave and finish; retry once after 5 s; drop the batch on 400, 404, 409, 413. Persist unsent events locally. `momentIndex` never goes back from the server's value.

### 6.7 Finish (useMomentWalkthrough.ts:90-113, :241)

Flush A5 → wait for pending A5 and A6 → A7 → open Complete. Wait at most 31 s in total; open Complete even if a call failed. Ignore a second tap. Mark games, train and home stale.

---

## 7. Review complete

Route `/review/<ref>/complete`. Data: ReviewCompleteView (§2.4), **needs endpoint B1**. 409 `analysis_not_done` → go to Review. Sources: R/complete/copy.ts, CompleteView.tsx, CompleteMoments.tsx.

Layout, one column, padding 12/16: eyebrow (`header.eyebrow`), serif title 32, lead 17, stat tiles (3 columns, gap 8), primary button 48, action rows 52, then the moment list.

| View state | When (first match wins) | Title | Lead |
|---|---|---|---|
| nothing | `isClean` | Clean game | `bestDecision`, or "Nothing big to fix in this one."; with bank: "Nothing went into your Mistake Bank. " + that |
| noMoments | no moments | No turning points in this game. | Nothing big to fix in this one. |
| partial | `partial` or `reviewed < moments.length` | Review complete | "2 of 3 moments reviewed" + tail |
| default | else | Review complete | "3 moments reviewed" ("1 moment reviewed") + tail |

(R/complete/copy.ts:15-119.) "With bank" = the field `added` is present. Tail without bank: a full stop. With bank: " · 3 added to your Mistake Bank. The first one comes back tomorrow." (second sentence only with `nextDueLabel`) or " · nothing added to your Mistake Bank."

**Tiles** (`:131-151`), value over label:

| View state | Without bank | With bank |
|---|---|---|
| default, partial | Accuracy · Moments · Found | Accuracy · To drill (`added`) · Moments |
| nothing | Accuracy · Brilliant · Best this month "✓" (only when true) | Accuracy · To drill 0 · Brilliant |
| noMoments | Accuracy · Best move ("19.Qd2", first standout, if any) | same |

Accuracy null → "—".

**Primary** (`:76-86`): in default and partial, `added > 0` and `drillHref` → "Drill This Mistake · ~1 min" / "Drill These 3 Mistakes · ~2 min" (minutes = max(1, ceil(n·40/60))) → Train session. Bank on, moments exist, `added == 0` → "Back to Home". Else "Play Again" → Play.

**Rows**, in order: "Finish the Last Moment"/"Finish the Last N Moments" (partial; opens the first moment whose `result` is null) · "Ask the Coach About This Game" (coach entry; `from=complete`) · "Share Analysis" (`shareEnabled`) · "Review Again" (moments > 0; `?m=1`) · "Back to My Games".

**List**: heading "The moments" (or "Your best moves" from `standouts`). Item: 72 pt mini board of `fenAfter` (tap → that moment), 22 pt badge, "You played 17.b3 · best was Qc1", `why0`, result line "Inaccuracy · you found it | you found it on retry | you saw the answer | not reviewed yet", tag "Added"/"Not added" when `inBank` is present. Standout item: move in mono + `caption`. Footnote under the list: clean and `bestThisMonth` → "Accuracy 97 is your best this month."; no moments and no standouts → "Nothing big to fix in this one." (CompleteView.tsx:86, :177).

---

## 8. Share analysis

Route `/review/<ref>/share`. Sources: W/features/share/copy.ts:2-34, state.ts, ShareScreen.tsx, preview.ts.

**Nothing is created until the user taps Create Link.** Seed: `ReviewDTO.share` (needs `imageUrl`, B2).

| State | Shows | Actions |
|---|---|---|
| idle | preview card, "Nothing is public yet. Create a link when you want to share this review." | Create Link, username toggle, Copy PGN |
| generating | "GENERATING…" on the card | none |
| ready | link without scheme, image | Copy Link, Share…, Download Image ("1200 × 630 PNG"), Copy PGN with Comments, toggle, Stop Sharing This Link |
| error | "Couldn’t create the link. Try again." | Try Again |
| rate_limited | "You’ve made a lot of links today. Try again in {wait}." | waits, then Try Again |
| revoked | "Link turned off. Anyone opening it now sees an expired page." | Create a New Link |

Wait label: ≥ 3600 s → "N h" (ceil); ≥ 60 s → "N min"; else "N s".
Title "Share analysis", heading "Share this review", body "People with the link see the board, the graded moves and the coach’s notes. They don’t need an account." Toggle "Show My Username". Bottom bar on phones: Create Link or Copy Link. "Back to Review".
After copy: "Link Copied" for 2 s, caption "COPIED · LINK WORKS FOR 30 DAYS"; "PGN copied". Errors: "Couldn’t copy. Select the link and copy it yourself.", "Couldn’t update the link. Try again.", "Couldn’t turn the link off. Try again."

**Calls**: Create → A10 `{showUsername, from}`, with an Idempotency-Key kept until success or revoke; drop the key after a revoke, or the old response replays. Toggle before a link: local only; after: A11 PATCH, optimistic. Stop: DELETE, optimistic. 410 on PATCH → revoked.
**Image**: `imageUrl` from the server; add `&download=1` to save. File `replaychess-review-<code>.png`. The first request can take a moment: preload up to 2 s, then show the native preview.
**System share**: url + text "My game, graded move by move on Replay Chess".

**Preview card** (preview.ts:35-61): 1.91:1; wordmark "ReplayChess", "Game review". Board after the key move = the moment with the largest `winBefore − winAfter` (earliest on a tie), last move, best arrow, badge, no coordinates, your orientation. Names "White vs Black"; you with the toggle off = "A Replay Chess player"; a member opponent = "Opponent (1203)". Result with en dash, "½–½" for draws. Caption "Key moment: 19.Qd2. {why[0]}" or `bestDecision`.

Opening `/r/<code>` in the app: today it is a public HTML page with no JSON endpoint. (critic) B7 is being added as `GET /api/share/{code}` (public; 410 `gone` when revoked or expired) → `{code, url, imageUrl, expiresAt, review}`. Claim `/r/*` as an app link only once that endpoint is live; before that leave it to the browser.

---

## 9. Shared position `/s/<code>`

Sources: W/features/play/share/copy.ts:7-65; C/http/position-share.ts:27-57.

**Create** (sheet "Share This Position"): SP1 `{ exactly one of positionSlug | fen | sourceGameRef (+ sourcePly), note? }`, Idempotency-Key required. "Note (optional)", placeholder "Find what I missed", helper "Links and contact details are removed." (send ≤ 400 characters; 140 are kept). Create Link → "Creating link…" → Copy Link / Link Copied / Share…. Footer "Anyone with the link can see this position. You can stop sharing it at any time."
Errors: 409 `live_game` "You can share this position after the game ends."; 422 "This position can't be shared."; 429 `share_daily_limit` "You've shared 20 positions today. Try again tomorrow."; else "Couldn't create the link. Try again."

**View**: SP2 (public) → `{code, fen, sideToMove, title, subtitle, themes[], note|null, sharer|null, positionSlug|null, defaultTc{initialSeconds,incrementSeconds}, imageVersion, createdAt}`. Eyebrow "Shared position · from {name}" ("a Replay Chess player" / "Shared by you"); title or "A Shared Position"; note in curly quotes; ≤ 6 tags (side to move, subtitle, themes); "Play it out from this exact position against a friend or the engine."

| Viewer | Buttons |
|---|---|
| member | Challenge a Friend → POST `/api/challenges` `{"startFrom":"shared","sharedCode":code,"tc":"5+0","color":"random","rated":false}` → challenge screen. Play vs Bot → POST `/api/games` `{"start":{"kind":"shared","code":code}}` → game |
| owner | same + "Stop Sharing" (SP3; toast "Link stopped working.") |
| signed out | "Start 7-Day Free Trial", "Sign In"; "Members play shared positions against a friend or the engine. Start your 7-day free trial to play this one." |
| not entitled | per reason: trial_available "Members only" / "Start your 7-day free trial to play this position."; trial_used "Membership ended" / "Your free trial has been used. Renew to play this position against a friend or the engine."; expired "Your membership has ended. Renew to play…"; payment_failed "Payment issue" / "Your last payment didn't go through. Update your payment method to play this position."; paused "Membership paused" / "Your membership is paused. Resume it to play…" |

Busy "Creating game…"; failure "Couldn't create the game. Try again."
404/410: "This Position Isn't Available" / "The link may be old, or the person who shared it removed it." / "Browse Legend Positions".

---

## 10. Legend compare

Route `/review/<ref>/legend`. Data: A9; `?include=explanation` when the Explanation tab is open and `hasExplanation`. Refetch on `compare:ready` and `analysis:done`. Sources: W/features/legend-compare/model.ts, CompareScreen.tsx, explanation.ts, CompareTables.tsx.

**Layout**: opponent chip, board, tab strip, scrolling sheet, footer. Orientation = `you`. Position index `pos` counts plies on the shown line.

**Tabs**: Explanation · Your Moves · {Name}’s Moves · Practice. Opening tab: Explanation, or `?tab=explanation|your_moves|legend_moves|practice`. Your Moves switches the board to your line, {Name}’s Moves to the legend's; the others keep the line. Opening position = `divergence.ply`, else the end of your line (model.ts:98-121). Stepper "Your line" / "Morphy’s line", ‹ ›, "Move 12.Ba4" / "Start"; "Go to Move 12" returns to the split.

**Board** (`:147-185`): at `pos == divergence.ply`, on either line, draw two arrows: the game's move grey `rgba(90,90,90,.85)`, the legend's sky. Accessibility: "Position after 11…Nf6. White to move: you played 12.Ba4, Morphy played 12.O-O-O. The grey arrow is the game’s move, the blue arrow Morphy’s." ("the game went" when by the opponent).

**Explanation tab**: player (only with explanation and `audioUrl`) → `paragraph` → eval row → segments.
- Eval row (`:285`): "Win chances after the split: you X% · Morphy Y%" (whole %). While pending: "Working out the win chances after the split…" (analysis done) or "Win chances after the split appear when the game’s analysis finishes." None when the opponent left the path or `status == failed`.
- When `facts_ready`, analysis done, no eval, `by == user`, `attempts < 3`: send A9b once on opening (`:304`).
- No walkthrough: "This position has no narrated walkthrough yet. Your moves and Morphy’s are in the other tabs."
- Player: play/pause, bar, "0:51 / 2:10 · narrated", speed 0.75× 1× 1.5×. Start only on tap. Load failure: "Audio unavailable. The text below is the same explanation."; segments stay tappable. Stop when leaving the tab.
- Segments: time in mono, text; the current one emphasised; while playing, bold the spoken word from `alignment` (`start ≤ t < end`). Tap seeks there.

**Narration board at time t** (explanation.ts:64-161): start from `explanation.fen`; current segment = last with `startTime ≤ t`. Apply all visuals of earlier segments in order. In the current one, apply first every non-`showMove` visual with no `triggerTime` or `triggerTime ≤ t`, then `showMove`s in array order up to the last reached one. Without audio apply the whole segment.

| Visual | Effect |
|---|---|
| highlight | squares → colour word (default yellow) |
| arrow | from → to, colour (default yellow) |
| showMove | play `san` (or UCI fallback); set last move |
| undoMoves | undo `count` (≥ 1); clear last move and badges |
| clearVisuals | clear highlights, arrows, badges, last move |
| resetBoard | back to `fen`; clear last move, badges, eval bar |
| annotate, annotateSquare | badge on `square`: `!!` brilliant, `!` great, `!?` interesting, `?!` inaccuracy, `?` mistake, `??` blunder, or a judgement word |
| showEvalBar | `score` centipawns, White POV, + `description` |

Any manual step ends narration mode.

**Tables**: columns number, White, Black, mark (✓ match, × split; none on the legend's table). Legend header "White · Morphy"; the legend's column in sky. Divider "Paths split here" above the split row. Tap a move → that position: `pos = ((n−1)·2 + (black ? 1 : 0)) − startPly + 1`. Leads: "You left Morphy’s path on 12.Ba4. {outcomeLine}" (by user), else `paragraph` + `outcomeLine`; "Morphy won in 17 moves. Morphy’s moves are in blue and marked in the last column." / "Morphy won this game."

**Practice tab**: "Play on from move N against the engine and try Morphy’s move yourself." (by user) / "Play on from move N against the engine."; button "Practice from Move N"; "Engine 1400 · untimed · not rated".

**Footer**: "Practice from Here" (primary) → on your line, `ply = min(pos, plies − 2)`, `from=compare`; else `practice.href`. "Share" (flag). "Ask" (coach entry) → coach at `divergence.ply ?? practice.ply`, `from=compare`; hidden for skipped analysis. "Another" (flag `learn-v3`) → legend positions.
Error: "Couldn’t load the comparison." + Try Again.

---

## 11. Practice from a position

Route `/practice`. Members. Play on against an on-device engine, untimed, unrated, unlimited take-back. Sources: W/features/practice/*, GC/bot/*.

### 11.1 Screen

Engine chip on top (avatar "E", "Engine 1400", status), board, your chip, scrolling panel, bottom bar 64 pt with 48 pt buttons: **Compare** (when `compareHref`), **Take Back**, **Reset**, **Hint**. Clocks show "∞". Orientation = `humanColor`; the user can flip.

Panel: `fromLabel`; serif `title`; intro "Engine 1400 plays Black. Untimed and unrated; take back as often as you like." or, when the engine moves first, "Engine 1400 plays White. The engine moves first."; status row; `planLine` with "C" mark; hint text; played moves in mono (tap to view a position).

| Status | Engine chip | Your chip | Row |
|---|---|---|---|
| loading | Loading | Waiting for the engine | "Starting the engine · 34%" (native: no percentage, the engine is bundled) |
| failed | Not started | – | "Engine didn’t start." + Retry (drop the web's WebAssembly sentence) |
| your move | Ready | Your move | "Engine ready · your move as White" |
| engine | Thinking | Engine to move | "Engine thinking…" |
| viewing | Ready | Viewing | "Viewing an earlier move. Play from the live position." + "Back to the Game" |
| over | Ready | Game over | result + Reset |
| offline | – | – | "Offline. The engine still works; hints from the coach are unavailable." (adapted) |

Results: "Checkmate · you won", "Checkmate · the engine won", "Stalemate · draw", "Insufficient material · draw", "Threefold repetition · draw", "Fifty-move rule · draw" (runner.ts:118).

Rules: keep the whole history from the start FEN, so threefold works. **Take Back** (runner.ts:94-105) drops two plies, or one while the engine is thinking; never below the start; keeps the engine's first move when it opened. **Reset** returns to the start. Save the game locally per target (same start FEN, ≤ 400 moves).

Errors: `illegal_position` → "This position isn’t legal" / "A practice position needs one king for each side, no pawns on the first or last rank, and the side that just moved must not be in check." 404 → "We couldn’t find that position" / "Practice opens from one of your finished games, a legend position or a position you paste in." / "Go to My Games".

### 11.2 Hint

Two levels per position, local and free; a new position resets them. Find the best move with full strength: `UCI_LimitStrength false`, `Skill Level 20`, `MultiPV 1`, `go movetime 300`.
- Level 1: "Hint: look at your knight on c3."
- Level 2 (button "Show the Arrow"): + " The arrow shows where it goes." and an arrow in `#0369a1`.
With the coach on, replace the text with CO-6's: POST `/api/coach/hint` `{"fen","level":1|2,"bestUci","pv":[]}` → `{text, verified, highlight}`. Show the local text first; cache by position + move + level; ignore failures. Templates: "Look at your knight on c3." / "Rxf5 wins the loose bishop on f5." / "Rxf5 is the engine’s move here." RL 30/60 s.

### 11.3 Engine strength (GC/bot/strength.ts)

`botElo` picks the nearest rung.

| Elo | Setup | Nodes | MultiPV |
|---|---|---|---|
| 1200 | Skill Level 5 + weakening (60 % alternative ≤ 120 cp worse, 14 % random) | 1 050 | 3 |
| 1400 | UCI_LimitStrength, UCI_Elo 1400 | 20 000 | 1 |
| 1600 | UCI_Elo 1520 | 40 000 | 1 |
| 1800 | UCI_Elo 1790 | 70 000 | 1 |
| 2000 | UCI_Elo 2140 | 120 000 | 1 |
| 2200 | UCI_Elo 2340 | 250 000 | 1 |

If the build's UCI_Elo minimum is above a rung: Skill Level 7, 12 000 nodes. Play the engine's `bestmove`. Reply no sooner than 450 ms + random 0-400 ms. Lower rungs are in the play/bots document. The same engine serves bot games.

---

## 12. Games archive

Route `/games`. Sources: W/features/games/*. No aside, bulk mode or double-tap on phones (tablets may add them).

### 12.1 Layout

Overline "Review", serif "My games", search "Opponent or opening" (max 40), Filter button with a count, active-filter chips, source tabs (flag `import-v3`), import banner, list.

**Row**, min height 56, padding-x 12, gap 10, grid `52 | 1fr | auto | 28`:
1. Result tag WIN / LOSS / DRAW (mono, bordered; good, bad, neutral).
2. Opponent name + rating (`?` when provisional); second line = note.
3. `playedAtLabel`.
4. Rating delta "+8", "−6" (U+2212), "0", "—" for null.

Note (model/rows.ts:35-54): done with `headline` → headline; done → "Reviewed · accuracy N" / "Reviewed"; queued, running → spinner "Analysing"; failed → "Analysis paused"; skipped → "Too short to review"; none → "Not reviewed yet".
Tap → Review with `from=archive`.

### 12.2 Query (G1)

`q` (≥ 2 characters, else ignored), `result=win,loss,draw`, `tc=bullet,blitz,rapid,classical`, `moments=1`, `source=replay|chesscom|lichess`, `tournament=<slug>`, `cursor`, `limit` 0-30 (default 30; 0 = counts only). `meta {nextCursor|null, filteredTotal?, counts?{all, replay?, chesscom?, lichess?}}`; the last two come on page 1 and with `limit=0`.
Search debounce 250 ms; clearing is immediate. Fresh for 60 s. Load the next page near the end of the list. On a filter change keep the old rows at 60 % and show a thin progress line after 200 ms.

**Filter sheet** "Filters": active chips; Result (All, Wins, Losses, Draws; single choice); Time control (Bullet, Blitz, Rapid, Classical; multi); checkbox "Only games with moments to review"; "Clear All"; primary "Show N Games" / "Show 1 Game" / "Show Games" from `limit=0`, debounced 150 ms.

**Source tabs**: All · Replay Chess · Chess.com · Lichess with counts. A provider tab shows when its count > 0, it is linked, or it is selected; no tabs when no provider qualifies (model/sources.ts:23-41).
**Import banner**: "IMPORTING 212 / 480" with a bar.

### 12.3 States

- Loading: 9 ghost rows; "Loading your games…".
- Empty: "No games yet"; "Play or import games. Every game you finish gets a coach review here." (import on) / "Play a game and the coach reviews it here."; "Play a Game", "Import from Chess.com".
- Filtered empty: "No games match ‘q’." / "No games match these filters."; "Clear Search" / "Clear Filters".
- Provider empty: "No Lichess games yet. They appear here as they import." (linked) / "No Lichess games yet. Link your account to import them."; Replay tab: "No Replay Chess games yet. Play a game and the coach reviews it here."
- Error: "Couldn’t load your games." + Try Again. Next page: "Loading more games…" / "Couldn’t load more" + Try Again.

Live (data/useArchiveLive.ts:23-92): `games:changed`, `analysis:batch` → refetch at most every 10 s (trailing); `analysis:queued|progress|done|failed` patch the row (`done` sets accuracy, headline, momentsCount).

---

## 13. AI coach

Routes `/review/<ref>/coach?ply=&explain=1&q=&from=` (one thread per game) and `/coach?q=&from=` (general). Members with flag `coach`. Sources: CO/coachMachine.ts, CO/useCoachStream.ts, CO/CoachScreen.tsx, CO/CoachPanel.tsx, CO/CoachConversation.tsx, CO/CoachBubble.tsx, W/lib/coach/copy.ts, C/http/coach.ts.
`from` ∈ `moment | summary | complete | bank | palette | phone_topbar | shortcut | compare`.

### 13.1 Endpoints (C/http/registry/coach.ts:28-178)

| Id | Call | Notes |
|---|---|---|
| CO-1 | GET `/api/coach/context?scope=game&gameRef=<ref>[&ply=<n>&explain=1]` or `?scope=general` | CoachContext, no-store. `plyView` **only when `ply` is sent** (W/lib/coach/context.server.ts:594-598) → B3 |
| CO-2 | GET `/api/coach/threads/{threadRef}/messages?before=<cursor>&limit=20` | `{items (oldest→newest), nextCursor}`; max 30 |
| CO-3 | POST `/api/coach/messages` | SSE; 5/60 s, shared with CO-4 |
| CO-4 | POST `/api/coach/messages/{ref}/retry` `{}` | SSE; `ref` = the coach message |
| CO-5 | GET `/api/coach/messages/{ref}` | CoachMessageView |
| CO-6 | POST `/api/coach/hint` | §11.2 |
| CO-7 | POST `/api/coach/messages/{ref}/feedback` | `{"rating":"up"\|"down","reason"?:"wrong_move"\|"wrong_eval"\|"unclear"\|"other","note"?≤300}` → 204; 10/60 s |
| CO-8 | GET `/api/coach/suggestions?scope=general` | `{suggestions[≤4]}` |
| CO-9 | POST `/api/coach/messages/{ref or clientId}/stop` | no body → 204; 20/60 s; also works after the membership ends |

### 13.2 Types (C/http/coach.ts)

```
CoachContext {
  scope: "game"|"general"
  thread: { ref, title } | null
  messages: CoachMessageView[≤20]            // oldest → newest
  nextCursor: string|null                     // older messages, for CO-2 before=
  game: { ref, opponentName, userName?, userRating?, opponentRating?, userRatingLabel?, opponentRatingLabel?,
          userColor, result, openingName|null } | null
  latestGame?: { …same names, userColor } | null   // general scope: whose board is shown
  analysis: { status: "done"|"running"|"failed"|"none", gradedPlies, totalPlies }
  quota: CoachQuota
  limits: { questionMaxChars: 500 }
  plyView?: PlyView
}
PlyView {
  ply
  position: { fen, sideToMove, orient, lastMove: {from,to,san}|null, label }   // "After 18…Bg3 · White to move"
  explain: { ply, san, judgement (UPPER CASE), label, question, cached } | null
  starter: { sentences: string[≤3] } | null
  suggestions: { key, label }[≤4]
  engineLine: EngineLine | null
}
EngineLine { fen, moveNo, sideToMove, san[1…8], uci[1…8], evalText }          // evalText is White's view, "+2.7"
CoachQuota { state: "ok"|"low"|"reached"|"ended", scope: "day"|"month"|"trial"|"cost"|null,
             period: "month"|"trial", remainingToday, remainingPeriod, resetsAt, label }
CoachMessageView {
  ref, role: "user"|"coach", kind: "chip"|"typed"|"whatif"|"explain"
  status: "streaming"|"complete"|"fallback"|"failed"|"aborted"
  ply: int|null, text: string|null
  sentences: { t, v, c?: { san, source }[≤12] }[≤24]
  verified, fallback: Fallback|null, annotations: Annotation|null
  rating: "up"|"down"|null, createdAt, retryable?  // absent = true
}
Fallback { reason: "unverified"|"timeout"|"upstream"|"refusal"|"engine_unavailable"|"paused", text ≤300, engineLine|null }
Annotation { arrows: {from,to,tone: "pv-1"|"pv-2"|"neutral"|"bad"}[≤4], squares: string[≤6], line: {fen,san[],uci[]}|null }
```

### 13.3 Screen (CO/coach.css, CoachPanel.tsx)

Tab bar hidden. Board on top, conversation below, composer at the bottom.
- Board size = max(56, min(clamp(184, 30 % height − 24, width − 32), space left when the sheet keeps its minimum)); sheet minimum 252, 380 at a limit, 360 in the paywall. Keyboard open → board shrinks to 56 (or hide). Toggle "Expand conversation" / "Show board".
- Title "Ask the coach"; context line "After 18…Bg3 · vs X" / "Your game vs X" / "About your recent games".
- Log: padding 10/16, gap 14. User bubble right, ≤ 85 % width, padding 8/12, border-strong. Coach: 26 pt accent avatar, no bubble.
- Footer, top to bottom: limit note, notice, suggestion chips (44 high, padding 14, scroll sideways), composer (48-108 high, 16 pt text, Send 48 × 48), counter, labels (mono 10 uppercase: left quota, right engine).

Order of the log (CoachConversation.tsx:255-308): spinner for older pages; explain card (when no history); intro + starter when empty; history; explain card (after history); live turns. Opens at the bottom with history, else at the top. Load older when within 40 pt of the top and keep the position. Follow new text only when within 48 pt of the bottom; otherwise show a "New answer" chip.

**Copy**
- Intro: "What would you like to know about this position?" (general "…about your games?") + "Ask in your own words, pick a question below, or play a move on the board to ask “what if”. Every answer is checked against the engine before you see it."
- With a starter: `starter.sentences`, then "Ask me why, pick a question, or play a move on the board to ask “what if”. Every answer is checked against the engine before you see it."
- Explain card: "Explain this move" · "19.Qd2 · Miss · from your review" · "The coach will explain why this move was marked, using the engine’s line." · button "Explain 19.Qd2" (`explain.label`).
- Not ready: "The coach can answer once the review is ready" + " · Analysing N%" + bar + "Back to review". Analysis failed: "The review couldn't finish, so the coach has nothing to check against yet." + "Retry analysis".
- General, no analysed game: "The Coach Needs a Game to Look At" / "Play a game or import yours, and the coach will go through it with you." / Play a Game / Import Games.
- Load error: "The Coach Couldn’t Load" / "Check your connection and try again." / Try Again.
- Board hint "Play a move to ask “What if…?”"; marker "What if Nd5?" + "Back to position".
- Engine row (collapsed): "Show the engine’s best line" / "Engine only, no explanation" → "Engine line: 19.Rxf5 Bh2+ 20.Kh1 (+2.7)".

### 13.4 Sending a question

```
POST /api/coach/messages
Accept: text/event-stream
Content-Type: application/json
{ "clientId": "<uuid>", "scope": "game", "threadRef": "<ref>"?, "gameRef": "<ref>", "ply": 36,
  "kind": "chip"|"typed"|"whatif"|"explain", "chipKey"?: "plan", "question": "What’s the plan here?", "whatIfUci"?: "c3d5" }
```

The body is strict: unknown keys → 400. Max 32 768 bytes. Game scope needs `gameRef` and `ply`. In the general scope leave them out, except for a what-if (send the latest game's ref and the board's ply) (coachMachine.ts:326-339).

| Action | kind | question | extra |
|---|---|---|---|
| Typed | typed | the draft | – |
| Suggestion chip | chip | `label` | `chipKey = key` |
| Move played on the board | whatif | "What if Nd5?" (SAN) | `whatIfUci` |
| Explain card button | explain | `explain.question` | – |
| `?q=` deep link | typed | q | sent once on opening |

Clean the question: line breaks → space, strip control characters, collapse spaces, trim. Over 500: show the counter in red ("520 / 500"; the counter shows from 450) and disable Send; never cut silently.
**`clientId` makes the ask idempotent**: resend the same body to get the same answer replayed, never a second charge. Use that for retries:
- No response headers after 4 s → send the same request once more and use whichever answers first; let the loser drain, do not cancel it (a cancel can stop the shared answer) (useCoachStream.ts:95-140).
- Network error or 5xx before the stream → resend once after 1 s.

Suggestion keys: `why_marked`, `why_good`, `plan`, `threat`, `legend_style`, `what_if`, and general ones. Show `label` as sent; do not hard-code.

### 13.5 SSE grammar (C/http/coach.ts:302-342, W/lib/sse.ts)

`id: <n>\nevent: <name>\ndata: <one-line JSON>\n\n`, UTF-8. Comment lines `: ping` every 15 s. Parser: accept LF, CRLF, CR; decode across chunk borders; ignore comments and unknown fields; drop an unterminated last event. **No bytes for 25 s = connection lost.** The body ending without a terminal frame = network error. Turn off response buffering (OkHttp: read the source line by line; URLSession: `bytes(for:)`), and set the request timeout above 60 s for these two routes only.

| Event | Data | Client |
|---|---|---|
| `meta` (first, once) | `{threadRef, userMessageRef, coachMessageRef, model: "llm"\|"stored"\|"template", replay}` | keep the refs. `replay == true` → caption "Same answer as before" above the text (CoachBubble.tsx:120) |
| `status` | `{phase: "thinking"\|"engine"\|"writing"\|"rechecking", label?}` | thinking row; show `label` ("Checking Nd5 with the engine", "Re-checking the answer"), else "ANALYSING…". Keep it ≥ 400 ms |
| `sentence` | `{i, text, verified:true, checks:[{san,source}]}` | append. `i` must equal the number of sentences held, else protocol error |
| `annotation` | `{arrows, squares, line, i}` | store for the answer |
| `retract` | `{fromIndex, reason:"unverified"}` | delete sentences with index ≥ `fromIndex`; show "Re-checking the answer" |
| `fallback` | Fallback | show the fallback answer |
| `quota` (just before `done`) | CoachQuota | replace the quota everywhere |
| `done` (terminal) | `{verified, counted, truncated, stopped}` | complete, or stopped |
| `error` (terminal) | `{code: "upstream_error"\|"upstream_timeout"\|"internal", retryable}` | failed |

A replay sends meta(`replay:true`) → status writing → sentences → annotations → fallback? → quota → done(`counted:false`). Text arrives by whole sentences, not tokens; fade each in over 120 ms. The server ends an answer by 45 s.

### 13.6 Client state machine (CO/coachMachine.ts:33-60)

`loading → suggested | explain | typing | not_ready | paywall | ratelimit`; asking: `sending → thinking → engine → streaming ⇄ retracting → complete | fallback | stream_error`; plus `in_flight`. A question may be sent only when idle, online, no limit, no paywall, no active answer. One answer at a time.

**Errors before the stream** (`:801-864`):

| Response | Behaviour |
|---|---|
| 401 | drop the bubble, restore the draft, sign in |
| 402 | paywall, restore the draft |
| 409 `in_flight` | note "Still answering your last question on another device." (web says "in another tab"); resend after `retryAfterSec` (default 2 s), give up after 100 s |
| 409 `analysis_not_done` | not-ready state |
| 409 other | failed; read CO-5 to recover |
| 422 `illegal_moves` | drop the bubble; notice "That move isn’t legal here." |
| 404 | "This conversation is no longer available. Go back and open it again." (web: "Reload the page…") |
| 429 `rate_limited` | "Too many questions at once. Try again in N s." counting down; then "You can ask again." |
| 429 `fair_use_limit` | §13.10; `details {resetsAt, scope}` |
| network, other | "The coach couldn’t answer." + Try again |

**Stop**: button "Stop answer" replaces Send. POST CO-9 with `coachMessageRef`, or `clientId` before `meta`. Keep reading up to 2 s for `done{stopped:true}`, then close. Checked sentences stay, caption "Stopped", "Try again" offered. A stopped answer is never replaced by a later recovery.

**Retry**: "Try again" shows on stopped, failed and fallback answers when `retryable`. With a `coachMessageRef` → CO-4; before `meta` → resend the same body and `clientId`. 409 `already_completed` → read CO-5; `not_retryable` → hide the button.

**Lost connection and backgrounding**: keep the checked sentences and show "Connection lost. The part above was checked." When back online or in the foreground, call CO-5 with `coachMessageRef`: `complete`, `fallback` or `aborted` → replace the partial answer; `streaming` or `failed` → keep what is shown (coachMachine.ts:743-771). The web reads once; on native read again every 3 s while `streaming`, for at most 90 s (the server closes a dead answer after 90 s). Without a ref, resend with the same `clientId`. The web sends Stop on page close and after 60 s hidden. On native: iOS begins a background task, Android keeps the call; if the system ends it, recover with CO-5 on return. Send Stop only when the user leaves the screen on purpose.

**Merging with history**: context messages refetch on focus (stale after 60 s). Skip a cached message whose `ref` equals a live turn's `userMessageRef` or `coachMessageRef`.

Draft: save per game (debounce 300 ms, ≤ 500) and restore. When `explain=1`, prefill the draft with `explain.question`.

### 13.7 Answers: sentences and move chips

A complete answer = its verified sentences joined by spaces + a tag line. Only sentences with `v = true` (stored) or received as `sentence` frames are shown; unchecked model text never reaches the client.

**Finding moves in a sentence** (W/components/coach/SanText.tsx:20-60). Text is plain; never parse it as Markdown or HTML.

```
PIECE  = [KQRBN][a-h]?[1-8]?x?[a-h][1-8]
PAWNX  = [a-h]x[a-h][1-8](?:=[QRBN])?
PROMO  = [a-h][18]=[QRBN]
CASTLE = O-O-O|O-O
NUMBERED = \d{1,3}(?:\.\.\.|…|\.)\s?(?:CASTLE|PIECE|PAWNX|[a-h][1-8](?:=[QRBN])?)[+#]?
CORE   = (?:CASTLE|PIECE|PAWNX|PROMO)[+#]?
MOVE   = (^|[^A-Za-z0-9])(NUMBERED|CORE)(?![A-Za-z0-9])
```

A bare pawn move ("b3") counts only when `checks` names it, because it looks like a square.

**Which chips are "checked"**: strip the move number and `+`/`#` from the token ("19…Rxf5+" → "Rxf5"); if a check in the same sentence has the same bare SAN, the chip is checked. Style all moves in mono; checked chips get an accessible hint and a long-press popover (hover on the web):

| source | Text |
|---|---|
| `engine` | Checked: legal here, from the engine’s line |
| `game` | Checked: the move played in this game |
| `tool` | Checked: legal here, confirmed by the engine |
| `whatif` | Checked: legal in this what-if line |

Chips are not tappable on the web. Do not add a tap-to-play action from the text alone: a SAN in a sentence may belong to a later position in a line.

**Actions under an answer** (CoachAnswerActions.tsx:52-100), only when complete or stopped: "VERIFIED" (green, check icon) if `verified`, or "Stopped"; "Show on board" / "Hide arrows" / "Go to This Position"; "Listen" (flag `coach-voice` and setting `prefs.sound.coachVoice`; on-device speech, English voice, rate `prefs.sound.voiceRate`); Copy (answer + newline + `https://…/review/<ref>/coach?ply=<n>`; toast "Copied" / "Couldn’t copy the answer"); ⋯ report.

**Report** (flag `coach-feedback`): "Report a wrong answer"; reason required: Wrong move, Wrong evaluation, Unclear, Other; "Anything else (optional)" ≤ 300; Cancel / "Send report" → CO-7 `rating:"down"`. Toast "Thanks. We review flagged answers every month". The web has no thumbs-up button.

(critic) **"Report This Answer"** must be on every coach message in the apps (`ARCHITECTURE.md` R16), whatever the flag `coach-feedback` says: `POST /api/reports {targetType:"coach_answer", targetRef:<message ref>, reason: "offensive"|"wrong"|"other", note?}` (auth `user`, being added). The CO-7 feedback above is separate and optional.

(critic) **AI permission.** Before the first coach question the app shows the AI consent sheet and stores the answer in `PATCH /api/me/preferences {patch:{ai:{permission:"allowed"|"declined", version:1}}}` (R16). Without `allowed` for the current version, a request with an `x-rc-client` header gets 403 `forbidden`, `details {reason:"ai_permission_required", version}` from CO-3 (send) and CO-4 (retry): show the sheet, not an error. `POST /api/coach/hint` still answers, with its template text (`apps/web/lib/coach/ai-permission.server.ts`).

**Fallback answer**: `text` split after the first ")." → line 1 "I’m not certain about this one. Here is the engine’s best line instead: 19.Rxf5 Bh2+ 20.Kh1 (+2.7)." and line 2 the reason (W/lib/coach/copy.ts:164-208). Render the server's text; do not rebuild it. "Try again" when retryable.
**Failed answer**: "The coach couldn’t answer." (or the connection-lost note when sentences exist) + " Here is the engine’s best line instead: {line}." when `engineLine` exists.

### 13.8 Board and annotations

Board (CO/boardOverlay.ts:62-110): `position.fen`, orientation `orient`, last move, check ring. The side to move can be moved while a question may be sent; a legal move sends a what-if and draws a `neutral` arrow; "Back to position" clears it. Illegal: shake + "That move isn’t legal here." for 2.5 s.

Tones: `pv-1` → `#7d9d3e`; `pv-2` → `#78a0d2`; `neutral` → default amber; `bad` → `bad` colour. Annotation squares → yellow highlight.

**Show on board** applies the answer's annotation, filtered for the board on screen (W/lib/coach/drawable.ts:51-75):
1. Keep an arrow only if it is a legal move in the shown position **and** some sentence names that bare SAN in its `checks` as playable from here.
2. "Playable from here" (`:14-36`): the SAN is not directly after another move in a run of moves ("19.Qd2 Rxf5": Rxf5 is not), and if it has a number, the number and colour equal the board's next move.
3. Keep `line` only if the first four FEN fields match.
4. Nothing left → no button. If the answer's `ply` differs from the board's, the button is "Go to This Position" and reloads the coach at that ply.

During a stream, merge `annotation` frames: ≤ 4 distinct arrows, ≤ 6 squares, first `line` (coachMachine.ts:949).
General answers with `ply == null` draw nothing.

### 13.9 Composer

Placeholders: "Ask about this position" / "Ask about your games"; offline "Needs a connection"; paywall "Membership ended"; fair-use pause "Paused for fair use"; burst or in flight "One moment". Send label "Send question". Disabled input while limited, in the paywall, offline, not ready or in flight.

### 13.10 Limits

Server values: member 30 a day, 150 a month; trial 10 a day, 40 in total; plus cost caps (C/limits.ts:12). They can change by environment: **show `quota.label`, never your own number**. Labels: "ENGINE-CHECKED ANSWERS"; ≤ 5 left "4 LEFT TODAY" / "LEFT THIS MONTH" / "LEFT IN TRIAL"; "FAIR-USE PAUSE"; "MEMBERSHIP ENDED".

Reached (W/lib/coach/copy.ts:99-148), with a link "About fair use" → help:

| period / scope | Note |
|---|---|
| member day | You’ve reached today’s fair-use limit for coach questions. It resets at midnight in your time zone. |
| member month, cost | You’ve reached this month’s fair-use limit for coach questions. It resets on 1 Dec. |
| trial day | You’ve used today’s 10 trial questions. They reset at midnight in your time zone. |
| trial total, cost | You’ve used the coach questions included in your trial. Full fair use starts with your membership on 1 Dec. |

Footer while paused: "FAIR-USE PAUSE · RESETS 00:00 · IN 5H 12M"; ≥ 24 h away "… · RESETS 1 DEC"; trial total "… · MEMBERSHIP STARTS 1 DEC". Old answers stay readable. The input opens again when `resetsAt` passes or a `quota` frame says ok. "10" in the trial note is the server default and is not in the payload: use the copy without the number ("You’ve used today’s trial questions.").

### 13.11 Paywall in the coach (W/components/billing/RenewSheet.tsx:39-73)

Shown over the composer; history stays readable; "Not now" closes it and leaves a "Renew" button. The line under "Not now" is "Your games and reviews are saved", or "Past reviews stay readable" with `review-lapsed-read`. "$5 / month" is the web price; with store billing use the store's localised price.

| reason | Title | Body | Button |
|---|---|---|---|
| trial_available | Start your free trial | Ask the coach about every game for 7 days, free. Cancel any time. | Start 7-day free trial |
| trial_used | Your membership has ended | Your free trial has been used. Renew to keep asking the coach; your games, reviews and Mistake Bank are saved. | Renew membership · $5 / month |
| expired | Your membership has ended | Renew to keep asking the coach; your games, reviews and Mistake Bank are saved. | Renew membership · $5 / month |
| payment_failed | Your last payment didn’t go through | Update your payment method to keep asking the coach. | Update payment method |
| paused | Your membership is paused | Resume your membership to keep asking the coach; your games, reviews and Mistake Bank are saved. | Resume membership |

The web's coach reducer has no `paused` case and treats it as `expired` (coachMachine.ts:280-284); native should handle `paused`. If the membership ends during an answer, let the answer finish, then show the paywall. `entitlement:changed` lifts it.

---

## 14. Backend changes

| # | Change | Files |
|---|---|---|
| **B1** required | `GET /api/review/{ref}/complete` → ReviewCompleteView. Today only the web page's server component can read it. Add the endpoint entry (id `review.completeView`, auth `user`, cache `private-etag`, lapsed gate as A1), a `GET` in the route file that calls `getReviewComplete` with `shareEnabled` = flag `review-share`; add the id to the registry test | `packages/contracts/src/http/registry/review.ts`, `apps/web/app/api/review/[ref]/complete/route.ts`, `apps/web/lib/data/review.ts:52`, `packages/contracts/src/http/registry/registry.test.ts` |
| **B2** required | Add `imageUrl` to `ReviewShareInfo` and fill it in `reviewShareOf` and where A1 builds `share`; the A1 row query must also select the share's `imageVersion` (the image URL carries `?v=<version>`). Until then: when `dto.share` is set, POST A10 with the same `showUsername` and no `momentPly`; it answers 200 with the same live link and its `imageUrl` | `packages/contracts/src/http/review.ts:291`, `apps/web/lib/services/analysis/share.ts:101`, `apps/web/lib/services/analysis/review-dto.ts:427`, `apps/web/lib/services/analysis/review-sql.ts:42` |
| **B3** required | Let CO-1 return the default `plyView`: add `view: z.enum(["0","1"]).optional()` to `CoachContextQuery`, and in `getCoachContext` pass `plyView: query.ply !== undefined \|\| query.view === "1"`. Without it a native client cannot open the coach from Complete, or the general thread, because it does not know a ply (the server default is the first moment, else `bestPly`, else the last ply: `packages/chess-analysis/src/coach/ply-view.ts:60`). Interim for a game: compute that ply from A1 and send it. No interim for `/coach` | `packages/contracts/src/http/coach.ts:185`, `apps/web/lib/coach/context.server.ts:594-598`, `apps/web/app/api/coach/context/route.ts` |
| **B4** verify | Clerk Bearer tokens on every route here, including the SSE POSTs and CO-9. No `authorizedParties` is set, so native tokens should pass; prove it with a test that uses `Authorization` and no cookie | `apps/web/middleware.ts:88`, `apps/web/lib/api/context.ts:122` |
| **B5** required for push | Push goes only to web-push subscriptions (`endpoint`, `p256dh`, `auth` are required; model at `packages/db/prisma/schema.prisma:2484`). "Your review is ready" (`REVIEW_READY`) needs a device-token table and APNs/FCM senders. The notifications document owns the design (critic: `/api/me/push-devices`, `10` §9.5); the review payload must carry the game `ref` | `packages/db/prisma/schema.prisma`, `apps/web/app/api/me/push-subscriptions/route.ts`, `apps/web/lib/notify/push-sink.server.ts`, `apps/analysis-worker/src/notify/dispatcher.ts` |
| **B6** required for app links | Serve `apple-app-site-association` (`/review/*`, `/coach`, `/practice`, `/games`, `/s/*`) and `assetlinks.json`. The junk-path rule answers 404 for `/.well-known/assetlinks.json`; allow it beside `apple-app-site-association` | `apps/web/lib/auth/route-classes/index.ts:41`, new files in `apps/web/public/.well-known/` or route handlers |
| **B7** optional | Public JSON for a shared review (`GET /api/share/{code}` from `getPublicShare`) if `/r/` links should open in the app | `packages/contracts/src/http/registry/share.ts`, `apps/web/lib/services/analysis/share.ts:249` |
| **B8** (critic: replaced by the `coach_answer` report of §13.7) | Add `offensive` to `COACH_FEEDBACK_REASONS` and a label, so users can report harmful AI output in the app. The column `ratingReason` is `VarChar(16)` free text, so no migration | `packages/contracts/src/http/coach.ts:447`, `apps/web/features/coach/CoachReportMenu.tsx:16`, `apps/web/lib/coach/threads.server.ts:160` |
| **B9** optional | Send the trial's daily limit in `CoachQuota` so the note can name it | `packages/contracts/src/http/coach.ts:67`, `apps/web/lib/coach/limits.server.ts` |

Schema changes are migration files applied with `prisma migrate deploy`; never `db push`.

---

## 15. Native build notes

**Chess library** (both platforms): FEN load, legal moves, SAN with disambiguation, check and mate, draw rules, attackers. Review sends no FENs for the moves; the client replays them. Run the same test vectors on both platforms and against chess.js: every game in the web fixtures must give the same SAN and final FEN.

**Web wording to change on native**: "Click the graph to jump" → "Tap the graph to jump"; "in another tab" → "on another device"; "Reload the page to start again" → "Go back and open it again"; the WebAssembly sentence → dropped; keyboard hints ("Press →") → dropped.

**Offline**: A1, A9 and the first archive page are cached and readable. Writes: A5 queues; A6, A7, share and coach need a connection.

**Accessibility**: every state change that a sighted user sees in the pinned card or the thinking row is announced politely; the board has a list of pieces and a move list alternative; judgement is never colour only (badge + word).

**Acceptance checks**
1. Open a fresh game: queued → running with badges appearing → writing → done, without a manual refresh; the same with the socket blocked (polling).
2. Kill the network mid-analysis, restore: grades catch up, no gaps in `j`.
3. Moment: wrong, wrong, right → `found_retry`; an `alt` move gives the "as good as" copy and the best arrow; promotion pieces compared.
4. Background the app during a moment and reopen on another device: it resumes at the same moment.
5. Finish with the network off: Complete still opens; `partial` is right after a refetch.
6. Share: create → revoke → create gives a new code (no stale idempotent replay).
7. Coach: `retract` removes sentences; ping-only stream stays alive past 25 s; silence of 25 s fails; airplane mode mid-answer then CO-5 recovery shows one answer, counted once.
8. Coach: the same question sent twice with one `clientId` gives one user message.
9. Coach arrows: an answer about ply 36 never draws on the board at ply 40.
10. Black-side games and games from a set position (`startPly > 0`): move numbers, eval bar anchor, compare table positions.
