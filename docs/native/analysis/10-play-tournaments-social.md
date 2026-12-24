# 10 · Play, challenges, matchmaking, game over, tournaments, presence, notifications

Scope: Play hub, bot and legend practice starts, friend challenges, matchmaking queue, match found, no opponent, shared
positions, game over and rematch, tournaments, presence, push notifications, universal links. The live board itself
(moves, clocks, study, reconnect) belongs to the game spec; this file covers how a game is started and what happens
after it ends. Settings › Notifications layout belongs to `11-profile-settings-onboarding.md`; the data behind it is in
§9 here. Colours, fonts and shared components: `05-design-system.md`.

Source prefixes used below (all inside `/Users/rohitpandit/open_source/cbt-wt/native`):
`CT` = `packages/contracts/src` · `DOM` = `packages/domain/src` · `GC` = `packages/game-core/src` ·
`WEB` = `apps/web` · `WK` = `apps/analysis-worker/src` · `WS` = `apps/web-socket/src`.
Boards: `~/.config/replay-chess/build/design-ref/project/v2/<Name>.dc.html`.

Everything here comes from reading the code and the boards. Nothing was run: Bearer calls, the socket handshake without
`Origin`, and the APNs/FCM design must be proven against the dev environment first.

Appendix A holds every wire type; Appendix B holds the copy modules verbatim (string templates and formatters to port 1:1).

---

## 1. Ground rules for the native clients

| Topic | Rule | Source |
|---|---|---|
| Base URL | dev `https://replay-chess-dev-replaychess007-1069.vercel.app`, production `https://www.playchess.tech` (critic: the apex answers 307 and the token is lost on the redirect) | `CLAUDE.md` "Environments", `ops/env/manifest.ts:217` |
| Auth | `Authorization: Bearer <Clerk session JWT>`. Works today without a backend change: every handler reads `auth().userId` | `WEB/lib/api/route.ts:397-421`, `WEB/lib/auth/viewer.ts:643`, `WEB/middleware.ts:88` |
| Cookies / Origin | Send **no** Clerk cookie and **no** `Origin` / `Sec-Fetch-Site`. The cross-site guard only acts on requests with a session cookie; "Bearer and cookieless calls are never blocked here" | `WEB/lib/auth/route-classes/rules.ts:60-88` |
| Socket origin | The server accepts a handshake without `Origin`; a foreign `Origin` is refused. Android's Socket.IO client (OkHttp) and Starscream must not add one (Starscream adds `Origin` by default: remove it or set it to the site origin) | `WS/config/env.ts:220`, `WS/app.ts:175` |
| Envelope | Success `{data, meta?}`; error `{error:{code,message,fields?,details?,retryAfterSec?,requestId}}`; 204 has no body | `CT/http/envelope.ts` |
| Membership | `auth:"member"` endpoints: 401 `unauthorized`; 402 `subscription_required` with `details.reason` `trial_available`, `trial_used`, `expired`, `payment_failed`, `paused` | `CT/http/endpoint.ts` |
| Idempotency | `POST /api/challenges`, `POST /api/shared-positions`, `POST /api/games` need `Idempotency-Key: <UUID v4>`. One key per user intent: keep the key when retrying the same tap after a timeout, make a new one when any option changed. 409 `idempotency_key_reused`, 409 `in_flight` (retry the same key after 1 s) | `CT/http/registry/play.ts:42-58,126-141`, `CT/http/registry/games.ts:17` |
| Never call | Legacy `/api/tournament/*`, `/api/matchmaking/*`, `/api/chess/*` answer 410 `gone` after launch | launch edge (P13) |
| Flags | Read `GET /api/me` → `data.flags` (record of booleans). Hide the area when its flag is off: `play-hub-v3` (hub, queue, challenges, shared positions), `learn-v3` (legend practice), `online-legend-pool` (Online tab "legend position"), `tournaments-v3`, `account-v3` (push), `review-v3` + `coach` (game-over review CTAs) | `CT/http/me.ts` MeData |
| Time | All countdowns use the server clock: store `offset = serverNow − localNow` from each ack or snapshot that carries `serverNow` | `WEB/features/play/queue/queue-machine.ts:154-156` |

Phone chrome used on every screen below (boards V3iPhone*, V4iPhone*; Android boards differ only in system bars):
background `#faf9f6`, surface `#ffffff`, fill `#f5f3f0`, text `#1a1a1a`, soft text `rgba(0,0,0,.62)`, primary `#3d3229`,
borders `rgba(0,0,0,.08)` / strong `rgba(0,0,0,.15)`, good `#4f6b3a`, warn `#8a5a12`, bad `#a3412e`, info `#0369a1`.
Fonts: Geist (UI), Geist Mono (numbers, labels), Instrument Serif (titles). Labels: mono 11 px 500, letter-spacing .12em,
upper-case. Corners are square everywhere (avatars are circles). Touch targets ≥ 44.
Tab bar: Home, Play, Train, Learn, Review (critic: five tabs, Profile opens from the avatar, `ARCHITECTURE.md` R7) (56 px, 11 px labels, active `#1a1a1a` 600). Screens marked
**no tab bar** cover it: queue, match found, challenge share and accept, shared position, game.

---

## 2. Play hub (`/play`)

**Purpose.** Pick what to play: a legend position, a bot, a friend link, or an online opponent. Member screen.
Board: `V3iPhonePlayHub`, `V3AndroidPlayHub`; code `WEB/features/play/hub/PlayHub.tsx`.

### 2.1 Layout (393 × 852, top to bottom)
1. Brand bar 44: 28 px logo, "ReplayChess" Instrument Serif 20, viewer avatar right (→ Profile).
2. Live-game banner when the viewer has a live human game: `liveGameText` + button "Return to Game" → `/game/{ref}`.
3. Opponent strip, 8/16 padding, bottom border: 36 px avatar, name 500 (`vs {name}` + mono 11 clock), sub 12 soft.
   Text per tab: `opponentBar()` (Appendix B.1).
4. Scroll area, padding 12/16, gap 12:
   - label "NEW GAME";
   - 4-segment control Legend | Bot | Friend | Online, min height 40;
   - tab content (2.3);
   - label "TIME CONTROL · BLITZ" (the pool word follows the chip) and a 3 × 3 grid, gap 4, chips 40 px, mono 13:
     `1+0 2+1 3+0 / 3+2 5+0 5+3 / 10+0 15+10 30+0`;
   - label "COLOUR" and a segment White | Random | Black;
   - card "STARTING POSITION": 96 px board, name 500, sub 13, line 12 (8 px padding, border).
5. Footer: primary button 48 px full width (label per tab), note 12 soft under it.
6. Tab bar.

iPad / tablets ≥ 600 pt portrait: a preview block (board up to 360, name 26 serif, key-value rows) replaces the strip and
the card (`WEB/features/play/hub/hub.css`, portrait ≥ 600 block).

### 2.2 State and precedence
`URL params → saved prefs (prefs.play) → defaults` (`WEB/features/play/hub/hub-state.ts:151`).

| Choice | Default | Values |
|---|---|---|
| tab | `online` | `legend`, `bot`, `friend`, `online` |
| tc | `5+3` | the nine presets |
| bot strength | saved, else nearest of 400/800/1200/1600/2000 to the viewer's blitz rating (tie → lower), else 1200 | `GC/matchmaking/fallback.ts:9-19` |
| colour | legend: the hero's side; bot: `prefs.colorBot` or white; friend: white; online: `prefs.colorOnline` or random | `hub-state.ts:137` |
| friend start | `start` | `start`, `legend` (the selected position) |
| friend rated | true | |
| online position | `legend` when a position of the day exists, else `start` | |

Every change writes the matching leaf with `PATCH /api/me/preferences` (`CT/http/registry/play.ts:181`; leaves in
Appendix A.7), debounced 500 ms, 120/min. Colour in the Legend and Friend tabs is not saved.

### 2.3 Tabs

**Legend.** Search field "Search legends…", label "LEGENDARY POSITIONS", rows: 40 px board, name, sub 12, theme tag at the
right; selected row fill `#f5f3f0` with a 2 px left border `#3d3229`. Search starts at 2 characters: every query token must
be a prefix of a token of players, event, year or themes; case- and accent-insensitive
(`WEB/lib/play/legend-play.ts:140`). Empty search: `searchEmptyTitle`, "Try a player, an event or a year.", "Clear Search".
No positions: "No Legend Positions Yet" / "Legend positions appear here once they are published."
With `learn-v3` the position is always played at its own clock: the time-control grid is locked to `card.tc` and the note
is `LEGEND_PRACTICE_NOTE`.

**Bot.** Slider with 5 stops, ticks 400 … 2000+. Caption `strengthCaption` and persona:

| Step | Caption | Persona title | Quote |
|---|---|---|---|
| 400 | Learning the moves. Leaves pieces hanging. | New bot | “I'm still learning how the knight moves.” |
| 800 | Knows the basics, misses two-move tactics. | Casual bot | “I like simple plans. Watch your loose pieces.” |
| 1200 | Knows tactics, slips under pressure. | Club bot | “I know my tactics. I get nervous when you attack.” |
| 1600 | Solid club player. Punishes loose pieces. | Strong club bot | “Leave a piece hanging and I'll take it.” |
| 2000 | Strong. Plays near engine level in sharp positions. | Expert bot | “Bring your best preparation.” |

Append " Close to your rating." when `|step − rating| ≤ 200` (`GC/matchmaking/fallback.ts:22-46`).

**Friend.** Segment "Start position | Legend position", switch "Rated". Hint `FRIEND_START_HINT`. Rated is only possible
from the standard start or a slug in `ratedSlugs`; otherwise the switch is off, disabled, with `FRIEND_CASUAL`.
With `opponent=` in the link: `opponentHintText`.

**Online.** Segment "Legend position | Start position" (hidden when `pod` is null, then `ONLINE_START_ONLY`). Hint
`ONLINE_LEGEND_HINT`. Note `onlineNote(pool, colour)`, e.g. "Rated · Blitz pool · you play a random colour".

### 2.4 The primary button

| Tab | Label | Action |
|---|---|---|
| Legend, `learn-v3` on | Play This Position | open `/play/legend/{slug}?entry=playhub&color=w\|b` (§3); random is resolved on the device |
| Legend, `learn-v3` off | Play This Position | `POST /api/games {mode:"BOT",start:{kind:"position",positionRef:<slug>},color:"w"\|"b",tc:{initialSeconds,incrementSeconds},reason:"new"}` → `/game/{ref}` |
| Bot | Play the Bot | `POST /api/games {mode:"BOT",start:{kind:"initial"},color:"w"\|"b"\|"random",botElo,tc,reason:"new"}` → `/game/{game.ref}` |
| Friend | Create Challenge Link | `POST /api/challenges {startFrom:"start"\|"legend",positionSlug?,tc:"5+3",color:"white"\|"random"\|"black",rated}` → `/play/friend/{code}?to={opponent}` |
| Online | Find Opponent | open `/play/online?tc=5%2B3&pos=legend\|start&color=white\|random\|black` (§4) |

### 2.5 States

| State | When | UI |
|---|---|---|
| loading | first load | skeleton of the same layout; button "Loading…" |
| creating | request running | button spinner "Creating game…"; every control disabled |
| error | request failed | text from `createErrorText(kind)`; button stays enabled (retry with the same key) |
| gone | 404 on a position | `GONE_TEXT`, drop the row, clear the selection |
| limit | 402 | card with `LIMIT_*` by `details.reason` (`trial_available` → trial text; `trial_used`/`expired` → ended; `payment_failed`; `paused`) + membership action (see §12 owner decisions) |
| rate | 429 | button disabled with a countdown from `retryAfterSec` |
| daily cap | 429 `details.window="day"` or `reason="challenge_daily_limit"` | `DAILY_CAP_TEXT` |
| offline | no network | button disabled, `OFFLINE_NOTE` "Needs a connection" |
| live game | `liveGame` not null | banner; Friend and Online buttons disabled with `LIVE_GAME_NOTE`; Legend and Bot allowed with `liveEngineNote` |

409 `conflict` `reason="already_in_game"` + `gameRef` from `POST /api/challenges` → show the live-game banner for that ref.

### 2.6 Data
The hub is server-rendered: its data (`HubInitial`, `WEB/features/play/hub/hub-data.ts:42-62`) has no JSON endpoint. What
exists today: positions `GET /api/positions?collection=legend-practice&limit=50` (public, `CT/http/registry/catalog.ts:137`,
`PositionCard` `CT/http/catalog.ts:79`), saved choices `GET /api/me/preferences` (ETag). What does **not** exist as JSON:
the live game, the position of the day, `ratedSlugs`, per-pool ratings. → backend change **B1** `GET /api/play/hub`.
Row text from a `PositionCard`: `positionName`, `positionSub`, `themeLabel` (Appendix B.1).

Keeping the live-game banner true after the first load (`WEB/features/play/hub/live-check.ts`): the user-room events
`games:changed {gameRef}`, `challenge:accepted` and `queue:matched` name a game; read it with `GET /api/games/{ref}` and show
the banner when `status` is `WAITING_FOR_OPPONENT` or `IN_PROGRESS`, `mode` is not `BOT`/`LEGEND_BOT` and `you.role` is
`player`; remove it when the status is any other or the answer is 403/404; keep it on network errors. Re-check on
foreground and every 15 s while the banner is visible.

### 2.7 Link parameters (native must parse them)
`tab`, `position=<slug>`, `tc=5%2B3`, `color=white|random|black`, `strength=400…2000`, `from=start|legend` (friend),
`rated=0|1`, `pos=legend|start` (online), `opponent=@name` (`^@?[A-Za-z0-9_]{3,20}$`, implies the Friend tab),
`src=home|game_over`. Invalid values are ignored one by one (`hub-state.ts:79`).
Redirects to reproduce: `/challenge/new?…` → `/play?tab=friend&…`; `/queue?…` → `/play/online` (valid `tc`) else
`/play?tab=online`.

---

## 3. Legend practice start (`/play/legend/{slug}`)

Member, `learn-v3`. Query `entry` (`catalogue|detail|legend|next|home|onboarding|lesson|playhub`), `color=w|b`.
Code `WEB/app/(app)/play/legend/[slug]/page.tsx`, `WEB/features/legend-practice/StartingGame.tsx`, `useStartLegendGame.tsx`.

1. If the member already has an unfinished practice game of this position, the web opens it instead of starting another
   (`findResumableLegendGame`, `WEB/lib/games/legend.server.ts:350`; server-only → **B2**).
2. Otherwise a full-screen "starting" state posts once: `POST /api/games {mode:"LEGEND_BOT",start:{kind:"legend_position",slug},entry,color?}`
   (one Idempotency-Key per start), then replaces itself with `/game/{ref}`.

"Starting" layout: label "LEGEND PRACTICE", serif title "Kasparov vs Topalov", sub "Wijk aan Zee · 1999 · White to move",
spinner line "Starting the game…". Errors: 404 "This position isn't available any more" + "All Positions" →
`/legends/positions`; timeout "Starting is taking longer than usual."; other "The game didn't start." + " Request {id}." +
"Try Again"; 429 countdown; 402 membership card as §2.5.
The server fixes clock (the position's own), bot level and study time; `entry:"next"`, rematch and restart have no study
phase. The response is a `GameSnapshot` with `legend: LegendBlock` (Appendix A.4). Never show `legendMove*` before the game
ended: only `reveal` / `complete.legend` carry it.

---

## 4. Matchmaking queue (`/play/online`)

**No tab bar.** Boards `V3iPhoneQueue`, `V3iPhoneMatchFound`, `V3NoOpponent`; code `WEB/features/play/queue/*`.
Params `tc` (required, else go to `/play?tab=online`), `pos` (default `legend`), `color` (default `random`).
Entry check: a live game → open it instead of queueing.

### 4.1 Layout
Top bar 44: back chevron, centred label `BLITZ 5+3 · RATED`. Opponent bar 44: 28 px avatar "?" on `#3d3229`, "Opponent",
pulsing 7 px dot + "Searching", clock box mono 17 with the preset's start time. Board 300 px centred (position of the day
or start position; Black at the bottom only when the wish is Black, after the match the assigned colour), pulse glow 1.6 s
(box-shadow 0 → 6 px `rgba(61,50,41,.18)`). Own bar: avatar, name, rating, `colorWish`, clock. Status panel (scrolls):
eyebrow, serif 24 title, text, three rows **Time** `timeRow`, **Position** `positionShort`, **Rating** `rangeText`, elapsed
`m:ss`. Footer button 48 "Cancel Search".

### 4.2 Protocol (socket)
1. Connect with a token that carries the rating claim `r` (`GET /api/socket-token`; `r` is present only with `play-hub-v3`).
2. Emit `queue:join {tc, position, color:"w"|"b"|"random", since?}`. Ack types in Appendix A.2. Ack `not_allowed` → fetch a
   fresh token once, reconnect, join again.
3. Server timings: window ±100, widens to ±200 at 20 s, neighbouring clocks of the pool merge at 20 s (`mergeAt` null when
   off), timeout 60 s, countdown 3 s, recent opponent skipped for 60 s, abort cooldown 5 min after 3 aborts in 10 min
   (`GC/matchmaking/config.ts:40-57`). Always use the times from the ack, never these constants.
4. Events: `queue:status`, `queue:held`, `queue:matched`, `queue:timeout`, `queue:moved`, `server:restarting`.
5. `queue:leave {}` on cancel and on leaving the screen.

Client constants (`queue-machine.ts:202-210`, `useQueue.ts:51`): ≥ 2,000 ms between joins; ack timeout 5,000; give up
connecting after 10,000; wait ≤ 2,000 for the leave ack; retry 3,000 after `draining`; navigate 1,000 after `startsAt`.
On reconnect send `queue:join` again with `since` = the first `joinedAt` (honoured for 70 s) so the wait carries over.

### 4.3 State machine

| State | Entered by | Shows | Leaves to |
|---|---|---|---|
| initializing | screen open / retry | "Connecting", `joining(pool)` | searching on ack; error |
| searching | join ack | "Searching", "Finding an Opponent", `studyNote` when `studySeconds>0`; `heldBanner` after `queue:held` | widened, matched, timeout, cancelling, offline |
| widened | `queue:status` | searching + `widenedBanner` | same |
| cancelling | Cancel Search | "Cancelling…", "Leaving the Queue" | back to `/play?tab=online&tc=…` |
| matched | `queue:matched` | §4.4 | `/game/{gameRef}` |
| timeout | `queue:timeout` | §4.5 | creating, initializing |
| creating | Play Against Bot | "Creating game…", "Setting Up the Engine" | game; error `bot_failed` |
| offline | network lost | "Offline", "You’re Offline", `offlineBody` | initializing when back |
| error | see below | eyebrow "Error" | |

Errors: `default` ("Couldn’t Join Matchmaking", `errorBody`, Try Again) for timeouts, connect failure, `invalid`,
`internal`; `in_game` (`already_in_game`, button "Return to Game" → `gameRef`); `rate_limited` with `retryAfterMs` > 2,000
(`rateLimitedBody`, countdown, Try Again disabled; ≤ 2,000 is retried silently); `moved` (`queue:moved`, button "Search Here
Instead"); `bot_failed`; `paywall` (`not_member` → membership card). `draining`/`server:restarting` → `restarting` banner and
automatic rejoin.

### 4.4 Match found
Opponent bar slides in (240 ms, 12 px from the left, `cubic-bezier(.2,.8,.2,1)`) with avatar, name, rating (`1212?` when
provisional). Eyebrow "Match Found" in good green with a check; serif title `vs {displayName} {rating}`; line
"You play **White** · Blitz 5+3 · rated" (`tcLine(preset, rated)`; "casual" when `rated=false`); `pairCapNote` when
`pairCap`; `mergedNote` when `merged` and `preset ≠` the queued one; position card (`preview.name`, `positionDetail`).
Countdown ring r 15 (circumference 94.25) + seconds, label "Study Phase Starts In" (`studySeconds>0`) or "Game Starts In".
At zero: "Starting" + `readyStudy(30)` / `readyStart`; 1 s later open the game. Button "Go to the Board" opens it at once.
The player must join the game room within 15 s after `startsAt`, else the game is aborted `no_show`
(`config.ts` ONLINE_JOIN_WINDOW_MS). Haptic: success on `queue:matched` (native addition).

### 4.5 No opponent
Eyebrow `timeoutEyebrow("1:00")`, title "No Opponent Found", `timeoutBody(pool, tc, merged)`. Buttons: "Play Against Bot"
(primary), "Try Again" (new search without `since`), "Back to Play".
Bot body (`fallbackTarget`, Appendix B.2): `botElo` = nearest step to the join ack's rating; colour wish (random resolved on
the device); same clock; from the queue's position when it was a legend one:
`{mode:"BOT",start:{kind:"position",positionRef:<preview.slug>},color,tc,botElo,reason:"new"}`, else `start:{kind:"initial"}`.

### 4.6 App in the background
The matchmaker drops a searcher 3 s after its socket closes. On background: if searching, disconnect cleanly (no error); on
foreground within 70 s rejoin with `since`, later start a new search only after the user taps Try Again. If the match was
made while suspended the event is lost: on foreground ask **B1** for `liveGame` first and open it. Keep the screen on
(`isIdleTimerDisabled`, `FLAG_KEEP_SCREEN_ON`) while searching.

---

## 5. Friend challenges

Rules (`CT/http/play-paths.ts:8-22`): code 8 characters Crockford base32 `^[0-9A-HJKMNP-TV-Z]{8}$` (normalise input: drop
spaces and hyphens, upper-case, O→0, I/L→1); link lives 24 h; ≤ 5 open links (the 6th cancels the oldest); 50 a day; create
10/min, accept 10/min, decline + cancel share 30/min. Rated only from the standard start or a balanced legend position
(|eval| ≤ 150 cp); a pair plays ≤ 3 rated games in 24 h, then games are casual (`GC/rating/rules.ts:18-21`).

### 5.1 Share screen (`/play/friend/{code}`, creator)
**No tab bar.** Board `V3ChallengeShare`; code `WEB/features/play/challenge/ChallengeShareScreen.tsx`.
Layout: top bar 44 "‹ Play" + label `FRIEND GAME · BLITZ 5+3` (back → `/play?tab=friend`); friend bar 44 ("?", "Your friend",
"Not joined yet" / "Joined", clock); board `min(width − 32, 38% of the height)` at 55 % opacity until joined, oriented to the
creator's side (White for random); own bar (`{White|Black|Random} · you`); scroll panel 12/16.

Panel, state `waiting`: eyebrow `shareEyebrow(dto,to)`; h1 28 serif "Challenge a Friend"; "Send this link to @x" when `to`;
field "Your Link" with "Copy Link" → "Copied" for 2 s + status "Link copied. Send it in any chat."; QR code of the URL
(caption "Scan to join on a phone."); "Share…" (system share sheet: text `shareText(name, tc)`, title "ReplayChess challenge",
URL); spinner row "Waiting for your friend · m:ss" (elapsed since `createdAt`) + `waitingSub`; "Tell me when they join" (only
while push permission is undecided; opens the prompt §9.6 with entry `challenge`); text button "Cancel Challenge".

| State | When | UI |
|---|---|---|
| waiting | `status` open or unavailable, not expired | above |
| copied | 2 s after a copy | button "Copied" |
| joined | `challenge:accepted` for this code or refetch `accepted` | "Your friend joined"; button "Your friend joined · Go to the Board"; replace with `/game/{gameRef}` after 1,000 ms |
| expired | device clock ≥ `expiresAt` or status `expired` | "Link expired", `expiredBody`, "Create a New Link" |
| cancelled | cancelled here or by the server | "Cancelled", `cancelledBody`, "New Link", "Back to Play" |
| error | new link failed | "Error", `errorBody`, "Try Again" |

`challenge:declined` → toast `declined(name)`, stay in `waiting`. No polling: refetch `GET /api/challenges/{code}` on
foreground, after a socket reconnect, and after ≥ 5 s disconnected. Cancel = `DELETE /api/challenges/{code}` (204), no
confirmation; 409 `already_started` + `gameRef` → joined; other failures `cancelFailedText(kind)`.
New Link repeats the original create body: keep it on the device with the code (the server helper `challengeOptionsOf`,
`WEB/lib/data/challenges.ts:293`, is not exposed); when it is missing rebuild it from the DTO: `startFrom`,
`position.slug`, `tc.preset`, `creatorColor`, `rated`; a `shared` start without a slug cannot be rebuilt → open
`/play?tab=friend`.
**Leaving the app is the normal case here** (the user pastes the link in a chat): the CHALLENGE push (§9) brings them back.

### 5.2 Accept screen (`/join/{code}`, public)
**No tab bar.** Boards `V3ChallengeAccept`, `V3ChallengeAcceptGuest`; code `ChallengeAcceptScreen.tsx`.
Same stage; board not dimmed (dimmed when unavailable), oriented to the invitee's side. Creator bar on top
(`{side} · waiting for you`, pulsing dot), viewer bar below. Primary button 52 px in the footer.

State, computed on the device from `GET /api/challenges/{code}` + `GET /api/me` (port of `acceptPageState`,
`DOM/play/challengeState.ts:81-101`), first match wins:

| # | Condition | Screen |
|---|---|---|
| 1 | 404, malformed code, legacy `^c[a-z0-9]{20,31}$` | unavailable (`legacyBody` for the legacy form) |
| 2 | viewer is the creator, accepted + `gameRef` | open `/game/{gameRef}` |
| 3 | viewer is the creator, open or unavailable | own_link: "Your own link", `ownTitle`, `ownBody`, "Back to the Link" → share screen |
| 4 | viewer is the creator, else | unavailable |
| 5 | accepted | the accepter's own game → open it (known after `POST …/accept` answers 200 again); else already_started: `startedTitle`, `startedBody(name)`, "Watch the Game" → `/game/{gameRef}` (signed out: "Sign In"), "Play Someone Else" |
| 6 | not open | unavailable: `expiredTitle`/`expiredBody` only when status is `expired`, else neutral copy. Neutral bars: never show the creator or clock of a dead link |
| 7 | signed out | logged_out: "Sign In to Accept {name}'s Challenge", "New Here? Start a 7-Day Free Trial", `comeBack`; return to this screen after auth |
| 8 | not a member | paywalled: `paywallLine(reason,name)` + membership action |
| 9 | else | default |

Default panel: eyebrow `acceptEyebrow`, h1 `{name} challenges you`, `acceptBody`, rows From / Time / Colour, "Accept
Challenge", "Decline". Accept → `POST /api/challenges/{code}/accept` → `{gameRef,you,rated}` → replace with the game.
While pending "Joining…"; one automatic retry on a network error or 5xx shows "Still joining…". Never accept without a tap.
Errors: 409 `already_in_game` with `gameRef` → banner "Finish your current game first." + "Return to Game"; without
`gameRef` → `creatorInGame(name)`; other 409, 410, 404, 402 → refetch and recompute; else "Couldn't accept. Try again."
Decline → `POST …/decline` (204; any signed-in user) → `/play`, toast "Challenge declined."
`rated` in the accept answer may be false although the card said rated: the game screen then shows `PAIR_CAP_NOTE`
(web knows it before the tap; native only after, unless **B4**).

### 5.3 App-wide challenge toasts (any screen, signed in)
`WEB/features/play/challenge/PlayUserEvents.tsx`:
- `challenge:accepted` for a code whose share screen is not visible: "{name} accepted your challenge" · "Go to the Board".
- `challenge:declined`: "{name} declined. The link still works for someone else."
- `challenge:invited`: "{name} challenges you to a new game (3+2)" · "Accept" → `/join/{code}`; stays 60 s.
- `queue:matched` on a device that is not searching: "Match found in another tab" · "Open Game" (native copy: "Match found on
  another device").

---

## 6. Shared positions

### 6.1 Screen `/s/{code}` (public)
Code `^[0-9a-hjkmnp-tv-z]{8}$` (lower case). `GET /api/shared-positions/{code}` → `SharePublic`; 404 / 410 `revoked` → not
found. **No tab bar.** Board `V3PositionShare`; code `WEB/features/play/share/SharedPositionScreen.tsx`.
Layout: back header; chip 44 "?" "Opponent" / "Friend or engine" / clock `clockLabel(defaultTc)`; board
`min(width − 32, 52 % of the height)`, static, oriented to `sideToMove`; own chip (name or "You", rating, side); card
(scrolls): eyebrow `eyebrowOf`, h1 28 serif `title ?? "A Shared Position"`, tag chips `tagsOf` (≤ 6), note in “…”, line
`explain` (signed out: `signedOutLine`); bottom action bar 72 px with two equal buttons.

| Viewer | Actions |
|---|---|
| member | "Challenge a Friend" → `POST /api/challenges {startFrom:"shared",sharedCode:code,tc:presetKeyOf(defaultTc),color:"random",rated:false}` → share screen · "Play vs Bot" → `POST /api/games {mode:"BOT",start:{kind:"shared",code},color:"auto",tc:defaultTc,reason:"new"}`; when `positionSlug` is set `start:{kind:"position",positionRef:positionSlug},color:sideToMove` |
| owner (`sharer.ref` = me) | "Copy Link" → "Link Copied"; "Stop Sharing" → `DELETE /api/shared-positions/{code}`, toast "Link stopped working.", then not found |
| paywalled | card `PAYWALL_COPY[reason]` + membership action |
| signed out | "Start 7-Day Free Trial", "Sign In" (return here) |
| not found | start position dimmed, `notFound*` copy, "Browse Legend Positions" → `/legends` |

Pending "Creating game…"; failure "Couldn't create the game. Try again."; 429 countdown; 402 → recompute as paywalled.

### 6.2 "Share Position" sheet
Opened from the review menu, legend compare, practice. Bottom sheet, code `SharePositionDialog.tsx`, copy `DIALOG_COPY`
(Appendix B.4). 96 px board + title; note field (≤ 140 shown as `n/140`; the server strips links and contact details);
"Create Link" → `POST /api/shared-positions` with exactly one of `{positionSlug}`, `{fen}`, `{sourceGameRef,sourcePly}` plus
`note`; then the link field, "Copy Link", "Share…". Errors: 409 `live_game` → `liveGame`; 422 `illegal_position` →
`illegal`; 429 `share_daily_limit` → `dailyCap`; else `failed`. Limits 5/min, 20/day.

---

## 7. Game over, rematch, new challenge

Boards `V3iPhoneGameOver`, `V3GameOver{,Draw,Loss,Legend,Timeout}`, `V3RematchOffer`, `V4TournamentGameOver`; code
`WEB/features/game/screen/GameOverCard.tsx`, `WEB/features/review/game-over/*`.

### 7.1 Layout
The final position stays visible: the card renders **below** the board, never over it. Top bar 44; player chips 44 with a
2 px rule (winner marked); board full width; grab handle 40 × 4; result card; control bar 56 (Previous / Next move). When the
card does not fit (short phones) it opens once as a sheet by itself, and a "Result" button in the control bar reopens it. A
card with hidden content shows a "More Below" cue.

Card order: kind label (`KIND_LABEL`) → serif 24 title → method 15 soft → rating line mono 12
`Blitz 1184 → 1192 (+8)` → slots `tournament, accuracy, bank, coach, legendTeaser, legend` (`GameOverCard.tsx:59-61`) →
primary review button → action row → share. Titles and methods: `resultCopy()` (Appendix B.5).

### 7.2 Data
| Piece | Source |
|---|---|
| result | `game:ended` (at once), later `GameState.result` |
| rating line | `game:result.ratings[me]` only; it is not in the snapshot, so it disappears after a reload. Keep it in memory for the session; later only the delta is available (`GameRowDTO.ratingDelta`, `GET /api/me/games`) |
| review progress | seed from `game:result.review` (live) or `complete.analysis` (bot), then `GET /api/review/{ref}/status` and the `analysis:*` socket events |
| accuracy | `accuracyHeadline`: "Accuracy 91 · 1 moment to learn from" / "· Clean game" |
| coach line | `review.coachLine` ≤ 160 characters, marker "C", tag "VERIFIED" when `coachLineVerified` |
| bot games | `POST /api/games/{ref}/complete` answers analysis + legend reveal |

Primary button (`review-v3` on, viewer played, not aborted): while queued or running it is disabled "Analysing · 64%";
done → "See What the Coach Thinks" (`coach` on) or "See Your Review" → `/review/{ref}`; failed or an old game → "Open Review".
Games under 6 played plies have no review button. A finished game counts as fresh for 60 s (assume queued).

### 7.3 Actions by game type

| Game | Actions |
|---|---|
| FRIEND / ONLINE, played | "Rematch" while the window is open, else "New Challenge with {name}"; "New Game"; share |
| BOT | "Rematch · as Black" (`POST /api/games {mode,start,…,parentGameRef:ref,reason:"rematch"}`), "Restart" (`reason:"restart"`), "New Game" |
| LEGEND_BOT | "Rematch · as Black" (toast "Rematch: colours swapped. You play Black."), "Restart", "Next Position" → `/play/legend/{next.slug}?entry=next`, "All Positions" → `/legends/positions` or "Back to {short}" → `/legends/{legend.slug}` when `entry="legend"`; share copies `/legends/positions/{slug}` |
| TOURNAMENT | §8.7; never a rematch |
| aborted | "New Game", or "Find Another Opponent" when `abortedBy="no_show"` (ONLINE); no review, no PGN |
| friend game cancelled as stale | creator: "New Link" (same options, same colour, no `rematchOf`), both: "Back to Play" → `/play?tab=friend` |
| spectator | "Watch Another Game" (§7.6) |

"New Game" target `newGameHref()` (Appendix B.5): ONLINE → queue with the same clock and random colour; FRIEND → hub Friend
tab; BOT → hub Bot or Legend tab.
Share: "Copy Link" (`/game/{ref}`), "Download PGN" (`GET /api/games/{ref}/pgn`, `text/x-chess-pgn`; native: system share
sheet with a `.pgn` file).

### 7.4 Rematch (socket)
Window: 60 s from `result.endedAt` (`GC/constants.ts:26`), both players still in the room. An offer lives 30 s; ≤ 3 offers per
game (`CT/socket/limits.ts:18-19`).

| Step | Command / event |
|---|---|
| offer | `rematch:offer {ref}` → `{ok,expiresAt}`; `{ok,newRef}` when the opponent had already offered |
| incoming | `rematch:offered {by,expiresAt,youPlay?}` → bar above the control bar: "{opp} wants a rematch · you’d play Black · 0:24" Decline / Accept (40 px) |
| outgoing | bar with spinner "Rematch offered · colours swap, you’ll play Black" + Cancel |
| accept / decline / cancel | `rematch:accept` → `{newRef}`; `rematch:decline`; `rematch:cancel` |
| result | `rematch:started {newRef,colors}` → replace with `/game/{newRef}`; `rematch:declined`, `rematch:cancelled`, `rematch:expired {reason:"timeout"\|"left"}` |

Errors: `not_allowed`, `expired`, `draining`, `no_offer`, `paywall`, `not_member`.
Toasts: "{opp} declined the rematch." · "Rematch offer expired." · "Rematch offer expired: {opp} left." · "The rematch window
has closed. Start a new challenge with {opp} instead." · "{opp} has left the game, so a rematch can’t be offered. Start a new
challenge instead." · "{opp} accepted. Colours swapped: you play White." · "{opp} can’t play a rematch right now." · "The
server is restarting. Try again in a minute."
Native: a backgrounded app leaves the room, so the opponent sees "has left the game". Keep the socket for the 60 s window
only while the app is in the foreground.

### 7.5 New challenge after the window
Reason line `REMATCH_CLOSED.window` or `.left(name)`; button "New Challenge with {name}" → "Creating Challenge…";
`rechallengeOf()` (Appendix B.6) builds the body: same clock, start and rated flag, colours swapped, `rematchOf: ref` (the
server sends `challenge:invited` to the opponent's sockets) → share screen. When the start cannot be repeated: hub Friend
tab with `tc`, `color`, `rated`. Failure "Couldn’t create the challenge. Try again."
The opponent gets **no push** for this today → **B7**.

### 7.6 Watch another game
Sheet from `live:list {}` (member, 1 per 2 s, cache 15 s): rows "{white} {r} vs {black} {r}" / "5+3 · move 14 · 3 watching" →
`/game/{ref}` as spectator. Empty "No live games to watch right now."

### 7.7 Opening a finished game later
More than 120 s after the end the card is replaced by "This game has already ended", `alreadyEndedLine()`, a review link
(`endedReviewLink`: "See What the Coach Thinks", "Open Review · analysing 64%", "Open Review", "Too short to review.") and
"Back to Play".

### 7.8 Waiting friend game
A friend joined but the other side is not connected: "Waiting for {name} to connect" + `ZONE.friendJoined(name, time)`
("{name} has joined. The game starts when they connect. If they haven't connected by 19:42, it is cancelled
automatically."), time from `GameState.staleAt` (30 min).

---

## 8. Tournaments (arenas)

Flag `tournaments-v3`. Boards `V4Tournaments`, `V4TournamentsEmpty`, `V4TournamentJoin`, `V4TournamentLobby`,
`V4TournamentLive`, `V4TournamentResults`, `V4TournamentGame`, `V4TournamentGameOver`, phone `V4iPhoneTournaments`,
`V4iPhoneTournamentLive` (Join, Lobby and Results have no phone board: use the phone rules below). Code
`WEB/features/tournaments/*`; every string is in Appendix B.7 (`copy.ts`), referenced here by key.
Prefixes: `B.` = `TOURNAMENT_BUTTONS`, `C.` = `TOURNAMENT_COPY`, `H.` = `TOURNAMENT_HEADINGS`.
Tournaments are not in the tab bar: entry points are Home, the Play hub's desktop nav, toasts, pushes and links. The native
app needs a visible entry (suggested: a row in the Play hub header or on Home).

### 8.1 Rules and derivations
- Arena: players press Find Match again after each game. Win 2, draw 1, loss 0; after two wins in a row the next results
  count double ("fire"). A draw before move 10 scores 0. Rank: score desc, fewer games, earlier join.
- Clocks 3+2, 5+3, 10+0; durations 30, 60, 90 min; cap 64 by default, 256 max; at least 2 players.
- Everyone can read public arenas; joining and playing needs membership (API check, not a page gate).

Port these pure functions; the server answers a `phase`, but the client re-derives it on a timer:

| Function | Rule | Source |
|---|---|---|
| `derivePhase` | CANCELLED → cancelled; COMPLETED → finished; ACTIVE → `finishing` when now ≥ endsAt else `live`; LOBBY → `lobby` when now ≥ lobbyOpensAt (default startsAt − 60 min) else `upcoming` | `DOM/tournaments/phase.ts:43` |
| `joinStateOf` | cancelled; `full` when players ≥ cap; `closed` when finishing or finished; live → `closed` when now ≥ lateJoinUntil (default endsAt − 10 min) else `late_entry`; `starting_soon` when < 10 min to start; else `open` | `phase.ts:79` |
| status from phase | upcoming, lobby → LOBBY; live, finishing → ACTIVE; finished → COMPLETED; cancelled → CANCELLED | `features/tournaments/derive.ts` `statusOfPhase` |
| `slotAt` | position in play = `floor(elapsed × n / duration)`, clamped to 0 … n−1; slot 0 before the start | `DOM/tournaments/slot.ts:44` |
| `nextSlotAt` | start of the next slot, null for the last one | `slot.ts:57` |
| default tab | `live` when `counts.live > 0`, else `upcoming` | `derive.ts` `defaultTab` |
| `mergeMine` | mark rows of `/api/me/tournaments` "YOU'RE IN"; insert the viewer's unlisted invite-only arenas (`card` not null) into their tab, sorted by start time (Finished: newest first) | `derive.ts` `mergeMine` |

### 8.2 List (`/tournaments?tab=&t=&cancelled=`)
Header: serif 36 "Tournaments" + icon button (44) "Join With an Invite Link". Segments Live / Upcoming / Finished with counts
from `data.counts` (page 1 only). Rows: 48 px board of the source position, min height 68, padding 8/10/8/6, gap 12; name 500,
`{clock.label} · {when}` soft 12, pill at the right:

| Pill | Condition | Colour |
|---|---|---|
| LIVE (with dot) | live, finishing | good |
| LOBBY | lobby | warn |
| UPCOMING, FINISHED | | neutral |
| CANCELLED | | bad |
| YOU’RE IN | registered; lock icon when `visibility="invite"` | good |

Pill style mono 11 px, .12em, padding 2/8. First tap selects a row (selected card in place), a second tap opens it. On a
phone the selected card holds: 96 px board, name, source label, `clock · when`, description, "Players n / cap" with a 6 px
bar, primary button and secondary link:

| Phase | Primary | Secondary |
|---|---|---|
| live, finishing | Enter Arena → `/t/{slug}` | Watch the Top Board → `/t/{slug}?view=board` |
| lobby | Open Lobby → `/t/{slug}` | |
| upcoming | Join → `/t/{slug}/join`; registered: Open Lobby | |
| finished | See Results → `/t/{slug}/results` | past results → `?tab=finished` |

Join gates replace the Join label: signed out "Sign In to Join"; trial eligible "Start 7-Day Free Trial and Join"; lapsed
"Renew to Join · $5 a Month" with the free-entry note (store wording: §12).
Data: `GET /api/tournaments?tab&cursor&limit=20`, `GET /api/me/tournaments?status=lobby,active,completed` (signed in).
Refresh: pull to refresh; on foreground when older than 30 s; 3 s after the next phase boundary of a visible row.
States: skeleton rows; empty per tab (`EMPTY_TAB`, `EMPTY_TAB_BODY`); error with Try Again; `cancelled=<slug>` notice; "Show More" while
`meta.nextCursor`.

Join-by-link sheet: one text field; accepts a bare code, `/join-tournament/{code}`, `/t/{slug}[/join]?c=&i=` (parser
`inviteTarget`, `derive.ts:205`); invalid → error line, stay open.

### 8.3 Join card (`/t/{slug}/join?c=&i=&autojoin=1`)
Public. Board `min(200, width)`, caption, inviter line, three KPIs (Starts in / Format / Clock), places line, button.
Data: with a code `GET /api/tournament-invites/{c}?i={tag}` → `InviteData` (`joinState`, `inviter`, `serverNow`); without a
code `GET /api/tournaments/{slug}` + `joinStateOf`. Never shown for an unknown code: 404 screen (8.8).

| State | When | Primary |
|---|---|---|
| loading | request | skeleton |
| default / starting_soon | open; < 10 min shows the start warning | Join |
| late_entry | live and still open | Join (late) |
| joining | POST running | spinner |
| joined | 200 or 201 | "You're in": Open Lobby; < 10 min to the start: opens the lobby by itself after 1.5 s |
| full, closed, cancelled | `joinState` | link to the list, or watch for a live arena |
| signed_out | no session | Sign In to Join; come back with `autojoin=1` |
| trial, paywalled | not a member | membership action |
| paused | 503 `maintenance` | disabled with the maintenance line |
| not_found / error | 404 / other | 404 screen / Try Again |

`POST /api/tournaments/{slug}/participants {inviteCode?}` → `{me,lobbyUrl}`. Errors: 409 `tournament_full`,
`registration_closed`; 403 `invite_required`; 402; 429 countdown. The autojoin intent expires after 30 min
(`WEB/features/tournaments/autojoin.ts:12`): keep `{slug,c,i,at}` in memory across sign-in and trial.
After a successful join ask for push permission if undecided (native addition; TOURNAMENT_STARTING needs it).

### 8.4 Lobby (`/t/{slug}`, phase upcoming or lobby)
Order on phones: countdown card (label, 40 px mono clock, button) → invite link field + Copy (participants; `me.inviteUrl`)
→ position card (72 px board, label, note; "n positions" when > 1) → KPIs in one line → players panel.
Buttons: not joined "Join" (gates as 8.2); host "Start Now" → `POST /api/tournaments/{slug}/start {}`; when the arena
starts "Go to the Arena". Zero reached without a `started` event: refetch every 5 s.
Players: `GET …/participants?limit=50`, search `q` ≥ 2 characters; rows 52 px, avatar, name, rating; tags HOST, YOU, JUST
JOINED (6 s); the viewer pinned first. Footer: `seedLine` ("You’re in · seed 7 of 24") with "Leave"
(`DELETE …/participants/me`, confirm sheet, 409 `already_started`), or "You haven’t joined yet".
Live updates: `player_joined`, `player_left`, `updated` (`delayed` → start moved by 10 min), `started`, `cancelled`.

### 8.5 Live arena (`/t/{slug}`, phase live or finishing; `view=standings|board`)
Board `V4iPhoneTournamentLive`. Header 44: name 22 serif; right "ENDS IN" + mono 18 clock; the last 2 minutes amber
"Ends in · last games". Segments Standings | Top Board. Pairing card pinned at the bottom (padding 12/14) in both views.
No tab bar while a search is running; otherwise it may stay.

**Standings**: rows ≥ 46 px, columns 28 / 28 / 1fr / 44 / 40 (`#`, avatar, PLAYER, GP, PTS), `2×` badge in warn when
`fire`, "(you)"; the viewer's row is pinned when off screen. `GET …/standings?limit=50&after={rank}`.
**Top board**: player bars 36 px, board, White at the bottom, "Move n", clocks run locally from
`clocks.{w,b,run,at}`; "Watch" → `/game/{gameRef}` as spectator. Null → "no game running" copy.

Pairing card (`components/PairingCard.tsx`), first line: title + `meLine` ("3rd · 14 pts"):

| View | Content | Action |
|---|---|---|
| idle | "Find Match" + streak line | `tournament:find_match {slug}` |
| searching | spinner, `C.searching(rating, m:ss)`; after 60 s also `C.searchingSlow` | "Cancel" (`B.cancelSearch`) → `tournament:cancel_search` |
| matched | opponent avatar, "vs {name} {rating}", `C.matchedLine(colour, m:ss)` | "Go to Game"; opens by itself 5 s after the event's `at` when this screen is visible |
| in_game | `C.inGameTitle`, move and clock | "Return to Game" (`me.currentGameRef`) |
| not_participant | `C.watchingLate(time)` or `C.watchingClosed` | Join (late entry) or none |

Overlays: maintenance (Find Match off), closed (`finishing`: Find Match hidden, `C.arenaClosed`), ending soon (banner),
offline (button off; a running search reads `C.reconnectingSearch`), rate-limited (off for `retryAfterMs`), search ended
(`C.searchEnded.*` by `reason`: ended, removed, moved; `cancelled` silent; `maintenance` → banner).
A dropped connection: "Reconnecting to the arena", after 25 s with a reload button.

Socket flow (`useTournamentRoom.ts`): `tournament:watch {slug}` on open and after every reconnect → ack
`{standingsVersion,liveCount,topBoard,me}`. If a search was running and `ack.me.searching` is null, send `find_match` again
(the pool forgets a player 10 s after the last socket leaves). `ack.standingsVersion ≠` local → refetch the standings after a
random 0–2 s. `tournament:unwatch` on leaving.
Deltas (`WEB/features/tournaments/standings.ts:42`): `version ≤ local` ignore; `version > local + 1` refetch with
`minVersion=version`; `= local + 1` remove the changed players, insert each at `rank − 1`, renumber; adjust the own rank.
End: `tournament:ended` → results (2 s later when the player is still in a game screen); host "End" → `POST …/end {}`.

### 8.6 Results (`/t/{slug}/results`)
Public podium and standings: `GET …/results` (409 `not_finished` → go to `/t/{slug}`). Mine: `GET …/results/me`.
Layout: eyebrow, podium in the order 2-1-3 (phone: avatars 36, step unit 24 px), own result ("3rd of 31", stats line, best
game, coach line), "Review My Games" → `/games?tournament={slug}`, "Next Tournament" → `/tournaments?tab=upcoming`; then
segments Your Games | Standings. Game rows 58 / 1fr / 56: WIN / LOSS / DRAW, "vs {opponent}" + note, "+4" → `/review/{gameRef}`.
`played=false`: only podium and standings. Arena without games: `no_games` copy. While `pendingAnalyses > 0` refetch mine on
`analysis:done` and on foreground. The results of a finished arena never change: cache them.

### 8.7 Tournament games
The game screen is the normal one plus (`WEB/features/game/screen/tournament.ts:39-157`):
- Header right "Arena · 5+3"; strip under the header: name + phone line "18:42 · 3RD · 14 PTS"; without a place
  "24 PLAYERS"; after the end "ARENA CLOSED · THIS GAME STILL COUNTS"; link "Standings" → `/t/{slug}`.
- Result card line from `game:result.tournament`: "+2 points · 3rd of 24 · 18:42 left in the arena",
  "+4 points · 2× streak · …", "0 points · early draw (before move 10) · …", "… · the arena has closed".
- Actions: "Find Match" (sends `tournament:find_match`, then opens `/t/{slug}`), "Back to Arena"; closed: "Waiting for the
  last games" until final, then "See Results"; text link "New Game". No rematch, no new challenge.
- Aborted (no first move in 30 s, or a player gone before two plies): 0 points and the game is not counted.

### 8.8 App-wide and errors
- `tournament:paired` anywhere except the visible arena: toast "Your tournament game is ready" · "Go to Game".
- `tournament:starting_soon`: toast "{name} starts in 5 minutes" · "Open Lobby"; one per `slug + startsAt`.
- `/t/{slug}` router: finished → results; cancelled → `/tournaments?cancelled={slug}`.
- 404: eyebrow "Tournament · 404", title "Tournament Not Found", body "This tournament doesn't exist, was cancelled, or is
  invite-only. If you were invited, open the invite link you were sent.", "Browse Tournaments", "Play a Game".
- **Invite-only arenas**: public reads answer 404 unless `?c={code}` is sent (`WEB/lib/data/tournaments.ts:320`); `…/me`
  answers participants, the host and admins without a code. Native rule: call `…/me` first; when it answers, take the code
  from the last path segment of `me.inviteUrl` (`/join-tournament/{code}?i=`) and send it as `c` on every read. A host who
  has not joined gets `inviteUrl: null` → **B3**.
- **App in the background while searching.** The search is dropped 10 s after the socket closes, but a pairing made before
  that is unseen by the user, and arena games have **no join deadline**: the 15 s window needs `meta.source`, which only
  queue games have (`WS/game/SessionRegistry.ts:179-181`), and the in-memory stale timer is for friend games only (`:65`). The
  game waits for both players and the opponent is stuck in it; the only end found is the 30 min sweep of games the socket
  server no longer holds (`packages/db/src/live/staleSweep.ts:60`). So: send `tournament:cancel_search` when the app goes to
  the background, say so on return, read `…/me` → `currentGameRef` on foreground and open that game; → **B7**, **B11**.

---

## 9. Notifications

There is **no in-app inbox** today: `notifications.readAt` exists but no endpoint lists rows (`packages/db/prisma/schema.prisma:2506`).
Do not design an inbox screen unless the owner asks (§12); the platform's notification centre is the inbox.

### 9.1 Every kind

| Kind | Sent when | Title / body | `url` | Channel key (default push / email) | Push TTL | Quiet hours |
|---|---|---|---|---|---|---|
| CHALLENGE | a friend accepted the link and the creator has no live socket | "Challenge accepted" / "{name} accepted your challenge. The game is starting." | `/game/{ref}` | `challenge` (on / off) | 1 h | deferred |
| TOURNAMENT_STARTING | 5 min before the start, participants | "{name} starts in 5 minutes" / "Open the lobby so you're ready when the first pairing comes in." | `/t/{slug}` | `tournament_start` (on / on) | 5 min | sent anyway |
| TOURNAMENT_NEW | no producer yet | | | `tournament_new` (off / off) | 24 h | deferred |
| REVIEW_READY | analysis done and the member is offline (always when it took > 2 min) | "Your review is ready" / "Your game against {opponent} has been reviewed." | `/review/{ref}` | `review_ready` (on / off) | 12 h | deferred |
| MISTAKES_DUE | daily at `reminderTime` when cards are due | "ReplayChess" / "6 mistakes are due. About 4 minutes." | `/train` | `mistakes_due` (on / off) | 4 h | deferred |
| WEEKLY_PROGRESS | Sunday 18:00 local | "Your week in chess" / "{n} games at {a}% accuracy, {f} mistakes fixed." | `/games` | `weekly_progress` (off / on) | 24 h | deferred |
| TRIAL_ENDING | 48 h before the trial ends | "Your trial ends on {date}" / "On {date} we charge $5 … for Coaching unless you cancel. Everything stays as it is until then." | `/settings/membership` | none (every device) | 24 h | deferred |
| PAYMENT_FAILED | payment failure | "Your payment didn't go through" / "We couldn't take the payment for Coaching. Update your payment method to keep your membership." | `/settings/membership` | none | 24 h | deferred |
| IMPORT_DONE | declared, no producer | | | none | 12 h | deferred |
| PRODUCT_NEWS | declared, no producer | | | `product_news` (off / off) | 24 h | deferred |
| ACCOUNT | email only | | | none | | |
| TEST | "Send a test" for one device | "ReplayChess" / "Notifications are on. This is how your reminders will look." | `/train` | none | 60 s | no |

Sources: rules `DOM/notify/dispatch-rules.ts:36-49`; defaults `CT/http/notifications.plain.ts:36`; producers
`WEB/lib/notify/producers.server.ts:229-268` (challenge), `:172` (payment); `WEB/lib/data/tournament-reminders.ts:32-51`;
`WK/jobs/notify/reminders.ts:103`, `weekly.ts:66`; `WK/jobs/account/after-analysis.ts:101`; `DOM/notify/trial-ending.ts:59`.
Quiet hours are fixed 22:00–08:00 in the member's time zone, on by default. Reminder times: 08:00, 13:00, 19:00 (default), 21:30.

**Not pushed today although a native player needs it** (socket events only): `challenge:invited`, `tournament:paired`,
`queue:matched`. The first two are worth adding (**B7**); `queue:matched` is not (15 s join window, §4.6).

### 9.2 Payload
Web push JSON (`PushPayload`, `CT/http/notifications.ts:73`):
`{v:1,id,kind,title≤80,body≤240,url,sig,tag?}`; `url` is a same-origin path; `sig` = HMAC of `id`; `tag` = kind in lower
case (`test-xxxxxx` for TEST), so a new notification replaces the older one of the same kind.
On tap the web sends `POST /api/push/clicked {id,sig}` (public, no session, 204) and opens `url`. Native does the same with
the same fields from custom data, then routes `url` with the link router (§11). Unknown path → Home.

### 9.3 Storage and API today
- Table `push_subscriptions` (`schema.prisma:2484`): `endpoint` unique not null, `p256dh`, `auth` not null, `platform`
  `web|ios_pwa|android|desktop`, `failures`, `lastSuccessAt`, `disabledAt`. Rows per member ≤ 20.
- `POST /api/me/push-subscriptions` accepts only a browser subscription: `endpoint` must be https on a known push service
  (`pushEndpointAllowed`, `CT/http/notifications.plain.ts:113`) and `keys.p256dh/auth` are required. **An FCM registration
  token or an APNs token cannot be stored.**
- `GET /api/me/push-subscriptions`, `DELETE /api/me/push-subscriptions/{id}`, `POST …/{id}/test` (202) work for any row.
- Preferences: `PATCH /api/me/preferences` leaves `notifications.channels.<key>.push|email`, `notifications.reminderTime`,
  `notifications.quietHours.enabled`. All behind `account-v3` (404 when off).

### 9.4 Sender today
Producers insert a `notifications` row (idempotent `dedupeKey`) and a `NOTIFY_DISPATCH` job. The OCI worker claims rows in
batches of 100, reads devices with `devicesStatement` (`WK/notify/dispatcher.ts:161`), sends through one `PushSender`
(`WK/notify/webpush.ts:39`; VAPID, 10 s timeout) and applies `pushOutcome`: 2xx sent; 404 / 410 delete the device; 413
shorten the body to 60 characters and retry once; 429 / 5xx retry after 1, 5, 15, 60 min; five failures disable the device.
Everything before the transport (channels, quiet hours, dedupe, metrics, retries) is reusable as is.

### 9.5 Native push: exact design (**B6**, **B8**)

**Migration** `packages/db/prisma/migrations/20261225100000_native_push_tokens/migration.sql` (then `schema.prisma` model
`PushSubscription`; applied only with `prisma migrate deploy`):

```sql
ALTER TABLE "push_subscriptions"
  ADD COLUMN "transport"  VARCHAR(8)  NOT NULL DEFAULT 'webpush',
  ADD COLUMN "apnsEnv"    VARCHAR(10),
  ADD COLUMN "appId"      VARCHAR(120),
  ADD COLUMN "deviceId"   VARCHAR(64),
  ADD COLUMN "appVersion" VARCHAR(20),
  ALTER COLUMN "p256dh" DROP NOT NULL,
  ALTER COLUMN "auth"   DROP NOT NULL,
  ADD CONSTRAINT "push_subscriptions_transport_check" CHECK (
    ("transport" = 'webpush' AND "p256dh" IS NOT NULL AND "auth" IS NOT NULL)
    OR ("transport" = 'apns' AND "apnsEnv" IN ('sandbox','production') AND "appId" IS NOT NULL AND "deviceId" IS NOT NULL)
    OR ("transport" = 'fcm' AND "appId" IS NOT NULL AND "deviceId" IS NOT NULL));
CREATE INDEX "push_subscriptions_deviceId_idx" ON "push_subscriptions" ("deviceId") WHERE "deviceId" IS NOT NULL;
```

Native tokens stay in the same table with `endpoint` = `apns:<env>:<hex token>` or `fcm:<token>` (unique). Every existing
"has a device" query, the 20-device limit, the list, delete and test endpoints then work unchanged. The table grants for
`replay_app` and `replay_worker` are per table, so no role file changes; regenerate or check with
`scripts/db/check-grants.ts`, and list the partial index in `packages/db/prisma/protected-indexes.txt` (Prisma cannot express it).

**API** new `POST /api/me/push-devices` (auth `user`, class W1, `P10_LIMITS.push` 10/h, 201, gate `accountV3Gate`):

```ts
// packages/contracts/src/http/notifications.ts
export const PushDeviceBody = z.discriminatedUnion("transport", [
  z.strictObject({ transport: z.literal("apns"), token: z.string().regex(/^[0-9a-f]{64,200}$/), apnsEnv: z.enum(["sandbox", "production"]),
    appId: z.string().max(120), deviceId: z.uuid(), appVersion: z.string().max(20) }),
  z.strictObject({ transport: z.literal("fcm"), token: z.string().min(32).max(1000).regex(/^[A-Za-z0-9_:\-]+$/),
    appId: z.string().max(120), deviceId: z.uuid(), appVersion: z.string().max(20) }),
]);
// answer: PushSubscriptionCreated {id, nextReminderAt}
```

(critic) `DELETE /api/me/push-devices?deviceId=<uuid>` (auth `user`, 30/h, 204 also when there is no row) removes this install's token. `POST` answers 400 for an unknown `appId` and 503 `not_configured` while the web env `NATIVE_APP_IDS` is empty: hide the switches' device part, do not retry in a loop.

- `PUSH_PLATFORMS` (`notifications.plain.ts:70`) += `"ios_app"`, `"android_app"`; the web's device labels need the two names.
- Registry entry `mePushDeviceCreate` in `CT/http/registry/account.ts`; route `WEB/app/api/me/push-devices/route.ts`.
- `appId` must be one of the configured ids (web env `NATIVE_APP_IDS`), else 400: a token for a foreign app never works.
- `WEB/lib/notify/subscriptions.server.ts`: `upsertDeviceSql` deletes any row with the same `deviceId` and a different
  endpoint (**for any user**: a phone belongs to the account signed in on it), then inserts `ON CONFLICT (endpoint) DO
  UPDATE` like `upsertSubscriptionSql:47`, then `trimDevicesSql`.

**Worker** (`apps/analysis-worker`):
- `notify/dispatcher.ts:161` `devicesStatement`: also select `transport`, `"apnsEnv"`, `"appId"`; mapping at `:331`; interface
  `PushDevice` (`notify/webpush.ts:21`) gains `transport`, `apnsEnv`, `appId`, and nullable `p256dh`/`auth`.
- `notify/apns.ts` `ApnsSender`: HTTP/2 to `api.push.apple.com` or `api.sandbox.push.apple.com` by `apnsEnv`,
  `POST /3/device/{token}`; ES256 JWT (`kid`, `iss`=team) reused for 20–60 min; headers `apns-topic`=appId,
  `apns-push-type: alert`, `apns-expiration` = now + `pushTtlSec`, `apns-collapse-id` = tag, `apns-priority` 10. Body:
  `{"aps":{"alert":{"title","body"},"sound":"default","thread-id":<kind>,"interruption-level":"time-sensitive"|"active"},"rc":{"v":1,"id","kind","url","sig"}}`;
  time-sensitive only for TOURNAMENT_STARTING, CHALLENGE and the kinds of B7. Map 410, and 400 `BadDeviceToken` /
  `DeviceTokenNotForTopic`, to `{status:410}`; pass 413, 429, 5xx through; 403 `ExpiredProviderToken` → refresh the JWT and
  retry once, other 403 → `{status:null,error}` (never delete a device for a server credential fault).
- `notify/fcm.ts` `FcmSender`: `POST https://fcm.googleapis.com/v1/projects/{FCM_PROJECT_ID}/messages:send` with an OAuth
  token from the service account (scope `firebase.messaging`, cached < 1 h). Body `{message:{token,data:{v,id,kind,url,sig,title,body},
  android:{priority:"HIGH"|"NORMAL",ttl:"<n>s",collapse_key:<tag>}}}`. **Data-only** so the app builds the notification
  itself (channel, tag, tap intent) in every app state. `UNREGISTERED` / 404 → 410; `INVALID_ARGUMENT` on the token → 410;
  429 / 5xx pass through.
- `notify/sender.ts` `CompositePushSender`: picks the sender by `device.transport`; an unconfigured transport answers
  `{status:null,error:"transport_not_configured"}` without counting a failure. `pushSenderFor` returns it when
  `PUSH_CLICK_SECRET` and at least one transport are set (today null unless VAPID is set, `webpush.ts:124`).
- Env, added to `config/env.ts` (`AccountSettings`) and `ops/env/manifest.ts` next to the VAPID entries (`:383`):
  `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY` (secret), `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`
  (secret), worker only and optional; `NATIVE_APP_IDS` on web. Outbound HTTPS from the OCI box to both hosts must be open.
- **Deploy order: migration → worker → web.** An old worker treats a native row as a dead endpoint and deletes it
  (`webpush.ts:87`).

**Client rules.** Register after sign-in + permission, on every token refresh, and on app start when `appVersion` changed;
keep the returned `id`; on sign-out `DELETE /api/me/push-devices?deviceId=<uuid>` (204 even when there is no row; critic: replaces the delete by row id) **before** the Clerk session ends. `deviceId` is
a random UUID created at first launch (Keychain / EncryptedSharedPreferences). iOS debug builds register `apnsEnv:"sandbox"`,
TestFlight and App Store `"production"`. A REVIEW_READY, CHALLENGE or TOURNAMENT push for the screen already open is
suppressed in the foreground.

Android channels (one per switch): `challenge` "Challenges from friends" (high), `tournament_start` "Tournament starting"
(high), `review_ready` "Your review is ready" (default), `mistakes_due` "Mistakes due today" (default), `weekly_progress`
"Weekly progress" (low), `account` "Membership and account" (default). Android 13+: `POST_NOTIFICATIONS` runtime permission.
iOS: Push Notifications + Time Sensitive capabilities.

### 9.6 Permission prompt and settings
Never ask at launch. Show the app's own sheet first (board `V3NotifPrompt`, code `NotifPromptDialog.tsx`), then the system
dialog. Entries: `settings`, `review_complete`, `bank_add`, `challenge` ("Tell me when they join"); snooze 30 days after
"Not now"; the automatic entries show once; `challenge` and `settings` always may.

- Title "Get a Nudge When Mistakes Are Due"; body "One reminder a day at most, plus the things you pick. Your browser asks
  for permission next." → native: "Your phone asks for permission next."; a preview notification at the reminder time.
- Switches (all on): "Daily training reminder" / "Every day at 19:00"; "Challenges from friends" / "When someone sends you a
  link"; "Tournament starts" / "5 minutes before an event you joined" (`tournaments-v3`).
- "Not now" / "Turn on" (writes the switches as preference leaves, then registers). Success toast "Reminders are on. Next
  one today at 19:00." from `nextReminderAt`. Failure "Push couldn't be turned on…".
- Denied: "Notifications Are Blocked" → native text with "Open Settings" (`UIApplication.openNotificationSettingsURLString`,
  `ACTION_APP_NOTIFICATION_SETTINGS`). The iOS "Install the App First" state does not exist natively.

Settings › Notifications rows (label / description): Challenges from friends / When a friend accepts your challenge link ·
Tournament starting / Five minutes before a tournament you joined · Your
review is ready / The coach finished a long game · Mistakes due today / At your reminder time · Weekly progress / Sunday
summary of your games · Product news / New legends and features, about once a month; each Push and Email. Then "Remind me at"
/ "Only when you have mistakes due", "Quiet hours" / "22:00 to 08:00, nothing but tournament starts", "Send a test"
(5/h; toast "Test sent. It should arrive in a few seconds."; 409 `subscription_disabled` → register again).
The "Tournament starting" row shows only with `tournaments-v3`. (critic) There is no "New tournaments" row: the web hides the channel `tournament_new` in every state (`WEB/features/notifications/tournament-rows.ts`), as `11` §7 says.

---

## 10. Presence

Only on player profiles (`/@{username}`); there is no friends list and no online list. Code
`WEB/features/profile/usePresence.ts`, `ProfileHeader.tsx:50-108`, contract `CT/socket/presence.ts:12-78`.
1. `GET /api/players/{username}/me` (signed in) → `presenceTicket` (string or null; null: hidden, blocked, self or not a
   member) and `canChallenge`.
2. `presence:watch {targets:[{userRef,ticket}]}` → `{ok,states}`; ≤ 20 per call, 50 per socket, 5 calls per 10 s.
3. `presence:state {userRef,online,activity?}`; `activity = {kind:"game",gameRef,label:"Blitz 5+3",spectatable}`.
4. The ticket lives 10 min: refetch and watch again after 9 min and after each reconnect; `presence:unwatch {userRefs}` on
   leaving. While the socket is down show nothing (not "offline").
UI: green dot on the avatar and eyebrow "ONLINE NOW · playing Blitz 5+3"; "Watch live" → `/game/{gameRef}` as spectator
when `spectatable`. "Challenge" → `/play?tab=friend&opponent={username}`.
The app itself is "online" while its socket is connected: disconnect on background, so pushes that need the member offline
(CHALLENGE, REVIEW_READY) are sent.

---

## 11. Universal links and app links

Hosts (critic, corrected): `www.playchess.tech` is the one that serves the site, and the dev host for dev builds. The apex answers 307 to `www` for every path, `/.well-known/*` included (live check, 24 Dec 2026), and neither Apple nor Google follows a redirect for an association file. So links on the bare domain open the browser until the apex serves the two files itself; list the apex in the apps only after that. Links are plain
https; no custom scheme is needed except the Clerk OAuth callback (auth spec) and the Lichess fallback `tech.playchess.app:/lichess` (critic).

### 11.1 Claimed paths of this area

| Path | Opens |
|---|---|
| `/play`, `/play?…` | Play hub (§2.7 parameters) |
| `/play/online?…` | Queue (hub Online tab when `tc` is missing or invalid) |
| `/play/friend/{code}` | Share screen (creator); anyone else → accept screen |
| `/play/legend/{slug}?entry&color` | Legend start |
| `/queue?…`, `/challenge/new?…` | hub (§2.7 redirects) |
| `/join/{code}` | Accept screen |
| `/s/{code}` | Shared position |
| `/game/{ref}` | Game (player, spectator or finished) |
| `/tournaments`, `/tournaments?tab=` | List; `/tournaments/{slug}` → `/t/{slug}` |
| `/t/{slug}`, `/t/{slug}/join?c&i`, `/t/{slug}/results` | Lobby / arena / results, join card, results |
| `/join-tournament/{code}?i=` | `GET /api/tournament-invites/{code}?i=` → join card of `tournament.slug` with `c`, `i` |
| `/tournament/{ref}` | legacy: open in the browser (needs the server redirect) |

Claimed by other areas, needed by pushes: `/review/*`, `/train*`, `/games*`, `/settings/*`. Also claimed: `/home`, `/coach`,
`/practice*`, `/learn/*`, `/legends*`, `/openings*`, `/u/*`, `/p/*`, `/@*`, `/profile*`, `/r/*` (critic: only once `GET /api/share/{code}` is deployed, `08` §8), `/analysis/*`, `/native/lichess` (critic: the Lichess return, `11` §4.3).
**Exclude** (must stay in the browser): `/api/*`, `/admin/*`, `/sign-in*`, `/sign-up*`, `/sso-callback*`, `/checkout/*`,
`/pricing`, `/email/*`, `/.well-known/*`, marketing and legal pages.
Every link must also work signed out: `/join`, `/s`, `/t`, `/tournaments` show their public state; other paths keep the
target and open it after sign-in.

### 11.2 Association files (**B5**)
Neither file exists. `/.well-known/assetlinks.json` is answered 404 by the scanner rule before any route runs
(`WEB/lib/auth/route-classes/index.ts:40`); `apple-app-site-association` passes it but has no route.

1. `index.ts:41`: `(?!(security\.txt|apple-app-site-association|assetlinks\.json)$)`; extend `route-classes.test.ts`.
2. New `WEB/lib/auth/route-classes/p14.ts` with both paths in `staticPages` (no Clerk handshake: Apple's and Google's
   fetchers follow no redirect), added to `PHASES` (`index.ts:33`).
3. `WEB/app/.well-known/apple-app-site-association/route.ts`: 200, `application/json`, no redirect, no extension:
   `{"applinks":{"details":[{"appIDs":["<TEAMID>.<bundle id>"],"components":[{"/":"/api/*","exclude":true},…,{"/":"/play*"},{"/":"/join/*"},…]}]},"webcredentials":{"apps":["<TEAMID>.<bundle id>"]}}`
4. `WEB/app/.well-known/assetlinks.json/route.ts`: `[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"<package>","sha256_cert_fingerprints":["<Play signing key>","<upload key>"]}}]`
5. Values from public env (`IOS_APP_ID`, `ANDROID_PACKAGE`, `ANDROID_CERT_SHA256`), 404 while unset.

iOS entitlements `applinks:www.playchess.tech`, `webcredentials:www.playchess.tech` (critic: `www`; R2 also lists the apex, see the host note above); Android intent filters `autoVerify="true"` with the path patterns above. The dev
host is a Vercel deployment: association works only if it answers without Vercel deployment protection.

---

## 12. Owner decisions

1. **Membership in the apps.** The web sells through Polar; every 402 card ("Renew · $5 a Month", "Start 7-Day Free Trial"),
   the tournament gates and the TRIAL_ENDING / PAYMENT_FAILED pushes name a price or a payment page. App Store and Play
   rules on digital subscriptions decide whether the apps sell with in-app purchase, or show no price and no purchase link.
   Until decided: neutral text "Membership is needed to play" and no purchase button.
2. Bundle id and package name; Apple Developer team, APNs key (.p8), Firebase project; Play signing certificate fingerprint.
3. Whether `challenge:invited` and `tournament:paired` become pushes (B7), and whether they may break quiet hours.
4. In-app notification inbox: none today; build one (B10) or not.
5. Bot personas other than 1200 are drafts (no board).
6. Which flags are on in production at the app's release: `play-hub-v3`, `learn-v3`, `online-legend-pool`, `tournaments-v3`,
   `account-v3`, `review-v3`, `coach`.
7. Whether signed-out people may use the app (`/join`, `/s`, `/t` are public on the web).

---

## 13. Backend changes

| # | Change | Files | Need |
|---|---|---|---|
| B1 | `GET /api/play/hub` (member, `no-store`, gate `play-hub-v3`) → `{legendPractice, positions[], ratedSlugs[], pod, ratings{BULLET,BLITZ,RAPID}, liveGame{ref,mode,status,color,opponentName}\|null, serverNow}`, built by the existing `loadHub` + `getLiveGameFor` | new `CT/http/play-hub.ts`, `CT/http/registry/play.ts`, new `WEB/app/api/play/hub/route.ts`, reuse `WEB/features/play/hub/load-hub.server.ts`, `WEB/lib/data/play.ts:14` | required |
| B2 | Resume a practice game: `GET /api/play/legend/{slug}/resume` → `{gameRef\|null}` using `findResumableLegendGame` | `CT/http/registry/play.ts`, new `WEB/app/api/play/legend/[slug]/resume/route.ts`, `WEB/lib/games/legend.server.ts:350` | required for parity; without it a started practice game is not resumed and a second one is created (`legend.server.ts:474-489` reuses only games under 2 plies) |
| B3 | `accessCode: string\|null` in `MyTournamentState` for participant, host and admin | `CT/http/tournaments.ts:235`, `WEB/lib/data/tournaments.ts:568` | small; a host outside the arena cannot read it otherwise |
| B4 | `pairCapped: boolean` for the signed-in viewer: `GET /api/challenges/{code}/me` with `pairCapsThisLink` | `CT/http/registry/play.ts`, new `WEB/app/api/challenges/[code]/me/route.ts`, `WEB/lib/play/pair-cap.server.ts:15` | optional (only the "casual" note before accepting) |
| B5 | Association files and the scanner fix (§11.2) | `WEB/lib/auth/route-classes/index.ts:33,40`, `p14.ts`, two `WEB/app/.well-known/*` routes | required |
| B6 | Native device tokens: migration, model, contract, endpoint, upsert (§9.5) | `packages/db/prisma/migrations/20261225100000_native_push_tokens/`, `schema.prisma:2484`, `CT/http/notifications.plain.ts:70`, `CT/http/notifications.ts`, `CT/http/registry/account.ts`, `WEB/app/api/me/push-devices/route.ts`, `WEB/lib/notify/subscriptions.server.ts` | required |
| B7 | New pushes. `CHALLENGE_INVITED`: enum value (migration `ALTER TYPE "NotificationKind" ADD VALUE`), `NOTIFICATION_KINDS`, `KIND_CHANNEL` → `challenge`, `DISPATCH_RULES` (TTL 10 min, no quiet), producer called next to `emitChallengeInvited` (`WEB/app/api/challenges/route.ts:52`), url `/join/{code}`, dedupe `chinv:{code}`. `TOURNAMENT_PAIRED`: channel `tournament_start`, TTL 30 s, no quiet, url `/game/{ref}`; the pairing happens in the socket server (`WS/tournaments/TournamentRuntime.ts:864`), which would need an insert + job right | as listed | recommended / optional |
| B8 | `ApnsSender`, `FcmSender`, `CompositePushSender`, env (§9.5) | `WK/notify/{apns,fcm,sender,webpush,dispatcher}.ts`, `WK/config/env.ts`, `ops/env/manifest.ts:383` | required |
| B9 | CHALLENGE accepted during quiet hours is delivered at 08:00 with "The game is starting.": set `quiet.push=false`, or drop it when the game has ended | `DOM/notify/dispatch-rules.ts:41` | recommended (affects the web too) |
| B11 | Join deadline for arena games: a player who never opens the paired game blocks the opponent (§8.8). Set `joinDeadline` for mode TOURNAMENT as the queue does | `WS/game/SessionRegistry.ts:171-182`, `DOM/tournaments/pairing.ts:236-265` (rules owner: P12) | recommended; web has the same gap, phones make it frequent |
| B10 | Inbox: `GET /api/me/notifications?cursor`, `POST …/read` over `notifications.readAt` | contracts + routes | only if chosen |

Unchanged and usable as is: Bearer auth on every endpoint, Socket.IO handshake without `Origin`, all challenge, share, game
and tournament endpoints, `POST /api/push/clicked`.

---

## 14. Risks

- **Background sockets.** iOS suspends the app within seconds: queue (3 s grace), arena search (10 s), game (30 s
  reconnect grace), rematch (presence in the room). Every one of these screens needs an explicit background and foreground
  path; on foreground: refresh the socket token (15 min life), reconnect, then read B1 `liveGame` / `…/me` before showing
  old state.
- **Local clocks.** Expiry, countdowns and "joined" timers must use the server offset (§1).
- **Fields not in the snapshot**: rating change and tournament line come only with `game:result`; persist them in memory
  until the result card closes.
- **Double creation**: reuse the Idempotency-Key for retries of one tap (§1); a killed app loses the key, so store it with
  the pending request.
- **Copy says "browser" / "tab"** in several web strings (prompt, queue `moved`, "another tab"): use the native variants
  given above; search Appendix B for "browser", "tab", "page", "reload" before shipping.
- **Spoilers**: never render `legendMove*`, `foundLegendMove` or `reveal` before the practice game has ended.

---

## Appendix A · Wire types (zod, verbatim, comments removed)

`Ref` = opaque string id, `Slug` = lower-case kebab id, `IsoDateTime` = ISO 8601 string, `EpochMs` = integer ms, `Color`/`Side` = `"w"|"b"`, `nonNeg()`/`int()` = integers.

### A.1 Challenges
Source: `packages/contracts/src/http/challenges.ts:1-195`

```ts
export const CHALLENGE_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CHALLENGE_CODE_LENGTH = 8;
export const ChallengeCode = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/);
export type ChallengeCode = z.infer<typeof ChallengeCode>;
export const PositionSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
export type PositionSlug = z.infer<typeof PositionSlug>;
export const Username = z.string().regex(/^[A-Za-z0-9_]{3,20}$/);
export type Username = z.infer<typeof Username>;
export {
  CHALLENGE_ACCEPT_LIMIT,
  CHALLENGE_CDN_MAX_AGE_SEC,
  CHALLENGE_CREATE_LIMIT,
  CHALLENGE_DAILY_CAP,
  CHALLENGE_OPEN_MAX,
  CHALLENGE_PRUNE_AFTER_DAYS,
  CHALLENGE_TTL_HOURS,
  challengeCacheTag,
  challengeEmitDedupeKey,
  challengeImagePath,
  challengeJoinPath,
  challengeSharePath,
  PLAY_WRITE_LIMIT,
} from "./play-paths";
export const START_FROMS = ["start", "legend", "shared"] as const;
export const ChallengeStartFrom = z.enum(START_FROMS);
export type ChallengeStartFrom = z.infer<typeof ChallengeStartFrom>;
export const ChallengePlayerCard = z.object({
  ref: Ref,
  username: Username.nullable(),
  displayName: z.string().min(1).max(40),
  initials: z.string().max(2),
  avatarUrl: z.url().nullable(),
  rating: z.number().int().nullable(),
  provisional: z.boolean(),
});
export type ChallengePlayerCard = z.infer<typeof ChallengePlayerCard>;
export const PositionPreview = z.object({
  slug: PositionSlug.nullable(),
  name: z.string().max(80),
  event: z.string().max(80).nullable(),
  year: z.number().int().nullable(),
  sideToMove: Color,
  afterLabel: z.string().max(24).nullable(),
  fen: FenLoose,
});
export type PositionPreview = z.infer<typeof PositionPreview>;
export const TcGroup = z.enum(["bullet", "blitz", "rapid"]);
export type TcGroup = z.infer<typeof TcGroup>;
export const ChallengeTc = z.object({
  preset: TcPreset,
  initialSeconds: z.number().int().min(0),
  incrementSeconds: z.number().int().min(0),
  label: z.string().max(12),
  long: z.string().max(40),
  group: TcGroup,
});
export type ChallengeTc = z.infer<typeof ChallengeTc>;
export const ChallengeCreateBody = z
  .strictObject({
    startFrom: ChallengeStartFrom,
    positionSlug: PositionSlug.optional(),
    sharedCode: ShareCode.optional(),
    tc: TcPreset,
    color: ColorChoice,
    rated: z.boolean().default(true),
    rematchOf: Ref.optional(),
  })
  .superRefine((b, ctx) => {
    if (b.startFrom === "legend" && !b.positionSlug) ctx.addIssue({ code: "custom", path: ["positionSlug"], message: "Required" });
    if (b.startFrom === "shared" && !b.sharedCode) ctx.addIssue({ code: "custom", path: ["sharedCode"], message: "Required" });
    if (b.startFrom !== "legend" && b.positionSlug) ctx.addIssue({ code: "custom", path: ["positionSlug"], message: "Unexpected position" });
    if (b.startFrom !== "shared" && b.sharedCode) ctx.addIssue({ code: "custom", path: ["sharedCode"], message: "Unexpected position" });
  });
export type ChallengeCreateBody = z.infer<typeof ChallengeCreateBody>;
export type ChallengeCreateInput = z.input<typeof ChallengeCreateBody>;
export const CHALLENGE_PUBLIC_STATUSES = ["open", "accepted", "expired", "cancelled", "declined", "unavailable"] as const;
export const ChallengePublicStatus = z.enum(CHALLENGE_PUBLIC_STATUSES);
export type ChallengePublicStatus = z.infer<typeof ChallengePublicStatus>;
export const ChallengePublic = z.object({
  code: ChallengeCode,
  status: ChallengePublicStatus,
  creator: ChallengePlayerCard,
  tc: ChallengeTc,
  rated: z.boolean(),
  creatorColor: ColorChoice,
  startFrom: ChallengeStartFrom,
  position: PositionPreview.nullable(),
  studySeconds: z.union([z.literal(0), z.literal(30)]),
  expiresAt: IsoDateTime,
  createdAt: IsoDateTime,
  gameRef: Ref.nullable(),
});
export type ChallengePublic = z.infer<typeof ChallengePublic>;
export const ChallengeCodeParams = z.object({ code: ChallengeCode });
export type ChallengeCodeParams = z.infer<typeof ChallengeCodeParams>;
export const ChallengeCreateData = z.object({
  code: ChallengeCode,
  url: z.url(),
  expiresAt: IsoDateTime,
  challenge: ChallengePublic,
});
export type ChallengeCreateData = z.infer<typeof ChallengeCreateData>;
export const ChallengeAcceptData = z.object({
  gameRef: Ref,
  you: Color,
  rated: z.boolean(),
});
export type ChallengeAcceptData = z.infer<typeof ChallengeAcceptData>;
export const ChallengeConflictDetails = z.object({
  reason: z.enum(["already_started", "own_link", "already_in_game"]),
  gameRef: Ref.optional(),
});
export type ChallengeConflictDetails = z.infer<typeof ChallengeConflictDetails>;
export const ChallengeGoneDetails = z.object({ reason: z.enum(["expired", "cancelled", "declined", "creator_unavailable"]) });
export type ChallengeGoneDetails = z.infer<typeof ChallengeGoneDetails>;
export const PlayRateLimitDetails = z.object({
  window: z.enum(["minute", "day"]),
  reason: z.enum(["challenge_daily_limit", "share_daily_limit"]).optional(),
});
export type PlayRateLimitDetails = z.infer<typeof PlayRateLimitDetails>;
```

### A.1b Shared positions
Source: `packages/contracts/src/http/position-share.ts:1-80`

```ts
export {
  POSITION_SHARE_CDN_MAX_AGE_SEC,
  POSITION_SHARE_CDN_SWR_SEC,
  POSITION_SHARE_CREATE_LIMIT,
  POSITION_SHARE_DAILY_CAP,
  POSITION_SHARE_DEFAULT_TC,
  POSITION_SHARE_STALE_MS,
  positionShareImagePath,
  positionSharePath,
  SHARE_NOTE_INPUT_MAX,
  SHARE_NOTE_MAX,
} from "./play-paths";
export const SharePositionCreateBody = z
  .strictObject({
    positionSlug: PositionSlug.optional(),
    fen: FenLoose.optional(),
    sourceGameRef: Ref.optional(),
    sourcePly: z.number().int().min(0).max(1_000).optional(),
    note: z.string().max(SHARE_NOTE_INPUT_MAX).optional(),
  })
  .refine((b) => [b.positionSlug, b.fen, b.sourceGameRef].filter((v) => v !== undefined).length === 1, {
    message: "Exactly one source",
  })
  .refine((b) => !b.sourceGameRef || b.sourcePly !== undefined, { path: ["sourcePly"], message: "Required with sourceGameRef" })
  .refine((b) => b.sourcePly === undefined || b.sourceGameRef !== undefined, { path: ["sourcePly"], message: "Only with sourceGameRef" });
export type SharePositionCreateBody = z.infer<typeof SharePositionCreateBody>;
export type SharePositionCreateInput = z.input<typeof SharePositionCreateBody>;
export const SharePositionCreateData = z.object({
  code: ShareCode,
  url: z.url(),
});
export type SharePositionCreateData = z.infer<typeof SharePositionCreateData>;
export const SharePositionCodeParams = z.object({ code: ShareCode });
export type SharePositionCodeParams = z.infer<typeof SharePositionCodeParams>;
export const SharePublic = z.object({
  code: ShareCode,
  fen: FenLoose,
  sideToMove: Color,
  title: z.string().max(80).nullable(),
  subtitle: z.string().max(40).nullable(),
  themes: z.array(z.string().max(24)).max(4),
  note: z.string().max(SHARE_NOTE_MAX).nullable(),
  sharer: z.object({ displayName: z.string().max(40), username: Username.nullable(), ref: Ref }).nullable(),
  positionSlug: PositionSlug.nullable(),
  defaultTc: z.object({ initialSeconds: z.number().int().min(0), incrementSeconds: z.number().int().min(0) }),
  imageVersion: z.number().int().min(1),
  createdAt: IsoDateTime,
});
export type SharePublic = z.infer<typeof SharePublic>;
export const SharePositionConflictDetails = z.object({ reason: z.literal("live_game") });
export const SharePositionGoneDetails = z.object({ reason: z.literal("revoked") });
```

### A.2 Queue (socket)
Source: `packages/contracts/src/socket/queue.ts:20-161`

```ts
 * APP_ENV=test the token's `e2eRun` prefix). Opaque to the client: it is echoed back in `queue:timeout`.
 */
export const PoolKey = z.string().regex(/^[A-Za-z0-9_+:.-]{1,160}$/);
export type PoolKey = z.infer<typeof PoolKey>;
export const QueuePosition = z.enum(["legend", "start"]);
export type QueuePosition = z.infer<typeof QueuePosition>;
export const QueueColor = z.enum(["w", "b", "random"]);
export type QueueColor = z.infer<typeof QueueColor>;
export const QueueRange = z.object({
  min: Rating,
  max: Rating,
  plusMinus: z.number().int().min(0).max(1_000),
});
export type QueueRange = z.infer<typeof QueueRange>;
export const QueueJoinCommand = z.object({
  tc: TcPreset,
  position: QueuePosition,
  color: QueueColor,
  since: EpochMs.optional(),
});
export type QueueJoinCommand = z.infer<typeof QueueJoinCommand>;
export const QueueLeaveCommand = z.object({});
export type QueueLeaveCommand = z.infer<typeof QueueLeaveCommand>;
export const QueueJoinOk = z.object({
  ok: z.literal(true),
  poolKey: PoolKey,
  pool: TcGroup,
  preset: TcPreset,
  joinedAt: EpochMs,
  serverNow: EpochMs,
  rating: z.object({ value: Rating, provisional: z.boolean() }),
  range: QueueRange,
  widenAt: EpochMs,
  mergeAt: EpochMs.nullable(),
  timeoutAt: EpochMs,
  studySeconds: z.union([z.literal(0), z.literal(30)]),
  preview: PositionPreview.nullable(),
});
export type QueueJoinOk = z.infer<typeof QueueJoinOk>;
export const QueueLeaveOk = z.object({ ok: z.literal(true) });
export type QueueLeaveOk = z.infer<typeof QueueLeaveOk>;
export const QueueStatusEvent = z.object({
  widened: z.literal(true),
  range: QueueRange,
  merged: z.boolean(),
  group: TcGroup,
});
export type QueueStatusEvent = z.infer<typeof QueueStatusEvent>;
export const QueueOpponent = z.object({
  ref: Ref,
  displayName: z.string().min(1).max(DISPLAY_NAME_MAX),
  initials: z.string().max(3),
  avatarUrl: z.string().max(500).nullable(),
  rating: Rating,
  provisional: z.boolean(),
});
export type QueueOpponent = z.infer<typeof QueueOpponent>;
export const QueueMatchedEvent = z.object({
  gameRef: Ref,
  you: z.enum(["w", "b"]),
  opponent: QueueOpponent,
  preset: TcPreset,
  merged: z.boolean(),
  rated: z.boolean(),
  pairCap: z.literal(true).optional(),
  startsAt: EpochMs,
  serverNow: EpochMs,
});
export type QueueMatchedEvent = z.infer<typeof QueueMatchedEvent>;
export const QueueTimeoutEvent = z.object({ searchedMs: z.number().int().min(0), poolKey: PoolKey });
export type QueueTimeoutEvent = z.infer<typeof QueueTimeoutEvent>;
export const QueueHeldEvent = z.object({ reason: z.literal("recent_opponent"), until: EpochMs });
export type QueueHeldEvent = z.infer<typeof QueueHeldEvent>;
export const QueueMovedEvent = z.object({});
export type QueueMovedEvent = z.infer<typeof QueueMovedEvent>;
export const QUEUE_EVENTS = {
  "queue:status": QueueStatusEvent,
  "queue:matched": QueueMatchedEvent,
  "queue:timeout": QueueTimeoutEvent,
  "queue:moved": QueueMovedEvent,
  "queue:held": QueueHeldEvent,
} as const;
export type QueueEventName = keyof typeof QUEUE_EVENTS;
export type QueueEventPayload<N extends QueueEventName> = z.output<(typeof QUEUE_EVENTS)[N]>;
export const QUEUE_SINCE_MAX_MS = 70_000;
export const QUEUE_JOIN_MIN_INTERVAL_MS = 2_000;
```

### A.3 User-room challenge events
Source: `packages/contracts/src/socket/user.ts:205-268`

```ts
export const CHALLENGE_EVENT_NAME_MAX_BYTES = 32;
export function clipDisplayName(name: string, maxBytes = CHALLENGE_EVENT_NAME_MAX_BYTES): string {
  const trimmed = name.trim() || "Your friend";
  const encoder = new TextEncoder();
  if (encoder.encode(trimmed).length <= maxBytes) return trimmed;
  const ellipsis = "…";
  const budget = maxBytes - encoder.encode(ellipsis).length;
  let out = "";
  let used = 0;
  for (const ch of trimmed) {
    const size = encoder.encode(ch).length;
    if (used + size > budget) break;
    out += ch;
    used += size;
  }
  return `${out.trimEnd()}${ellipsis}`;
}
const EventName = z
  .string()
  .min(1)
  .max(CHALLENGE_EVENT_NAME_MAX_BYTES)
  .refine((n) => new TextEncoder().encode(n).length <= CHALLENGE_EVENT_NAME_MAX_BYTES, "display name over the byte limit");
const ChallengeCodeWire = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/);
export const ChallengeAcceptedEvent = z.object({
  v: z.literal(1),
  code: ChallengeCodeWire,
  gameRef: Ref,
  by: z.object({ displayName: EventName }),
});
export type ChallengeAcceptedEvent = z.infer<typeof ChallengeAcceptedEvent>;
export const ChallengeDeclinedEvent = z.object({
  v: z.literal(1),
  code: ChallengeCodeWire,
  by: z.object({ displayName: EventName }),
});
export type ChallengeDeclinedEvent = z.infer<typeof ChallengeDeclinedEvent>;
export const ChallengeInvitedEvent = z.object({
  v: z.literal(1),
  code: ChallengeCodeWire,
  from: z.object({ displayName: EventName }),
  tc: z.string().min(1).max(8),
});
export type ChallengeInvitedEvent = z.infer<typeof ChallengeInvitedEvent>;
```

### A.4 Games API
Source: `packages/contracts/src/http/games.ts:26-250`

```ts
export const Side = Color;
export type Side = z.infer<typeof Side>;
export const BOT_GAME_MAX_MOVES = 400;
export const CHECKPOINT_REV_MAX_GAP = 64;
export const TimeControl = z
  .object({
    initialSeconds: z.number().int().min(15).max(10_800),
    incrementSeconds: z.number().int().min(0).max(180),
  })
  .nullable();
export type TimeControl = z.infer<typeof TimeControl>;
export const GameStart = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("initial") }),
  z.object({ kind: z.literal("random_position") }),
  z.object({ kind: z.literal("legend"), legendRef: Ref }),
  z.object({ kind: z.literal("position"), positionRef: Ref }),
  z.object({ kind: z.literal("opening"), openingRef: Ref }),
  z.object({ kind: z.literal("legend_position"), slug: Slug }),
  z.object({ kind: z.literal("shared"), code: ShareCode }),
]);
export type GameStart = z.infer<typeof GameStart>;
export const LEGEND_ENTRIES = ["catalogue", "detail", "legend", "next", "home", "onboarding", "lesson", "playhub"] as const;
export const LegendEntry = z.enum(LEGEND_ENTRIES);
export type LegendEntry = z.infer<typeof LegendEntry>;
export const GameRefParams = z.object({ ref: Ref });
export type GameRefParams = z.infer<typeof GameRefParams>;
export const GameCreateBody = z.object({
  mode: z.enum(["BOT", "LEGEND_BOT"]),
  start: GameStart.default({ kind: "random_position" }),
  color: z.enum(["w", "b", "random", "auto"]).default("auto"),
  botElo: z.number().int().min(400).max(2200).multipleOf(100).optional(),
  tc: TimeControl.default({ initialSeconds: 600, incrementSeconds: 0 }),
  parentGameRef: Ref.optional(),
  reason: z.enum(["new", "rematch", "restart", "next"]).default("new"),
  entry: LegendEntry.optional(),
});
export type GameCreateBody = z.infer<typeof GameCreateBody>;
export type GameCreateInput = z.input<typeof GameCreateBody>;
export function legendCreateProblems(body: Pick<GameCreateBody, "mode" | "start" | "reason" | "parentGameRef" | "entry">): string[] {
  const problems: string[] = [];
  const legend = body.mode === "LEGEND_BOT";
  if (legend && body.start.kind !== "legend_position" && body.start.kind !== "position") {
    problems.push("start: a LEGEND_BOT game starts from a legend_position or a position");
  }
  if (!legend && body.start.kind === "legend_position") problems.push("start: legend_position is for LEGEND_BOT games");
  const needsParent = body.reason === "rematch" || body.reason === "restart";
  if (needsParent && !body.parentGameRef) problems.push("parentGameRef: required for a rematch or a restart");
  if (!needsParent && body.parentGameRef) problems.push("parentGameRef: only for a rematch or a restart");
  if (!legend && body.entry !== undefined) problems.push("entry: only for LEGEND_BOT games");
  if (!legend && body.reason === "next") problems.push("reason: next is for LEGEND_BOT games");
  return problems;
}
export const GameStatusWire = z.enum(["WAITING_FOR_OPPONENT", "IN_PROGRESS", "COMPLETED", "ABORTED", "CANCELLED", "EXPIRED"]);
export type GameStatusWire = z.infer<typeof GameStatusWire>;
export const LegendCompleteExtra = z.object({
  foundLegendMove: z.boolean().nullable(),
  legendMoveSan: z.string().max(16).nullable(),
  userFirstSan: z.string().max(16).nullable(),
  legendMateMove: z.number().int().nullable(),
  teaserKey: z.enum(["found", "different", "other_side", "graded"]),
  next: z.object({ slug: Slug, title: z.string().max(80) }).nullable(),
});
export type LegendCompleteExtra = z.infer<typeof LegendCompleteExtra>;
export const LegendBlock = z.object({
  slug: Slug,
  heroName: z.string().max(40),
  opponentName: z.string().max(40),
  heroSide: z.enum(["w", "b"]),
  heroLiving: z.boolean(),
  legend: z.object({ slug: Slug, short: z.string().max(20) }).nullable(),
  seriesNo: z.number().int().min(1),
  entry: LegendEntry,
  next: z.object({ slug: Slug, title: z.string().max(80) }).nullable(),
  reveal: LegendCompleteExtra.optional(),
});
export type LegendBlock = z.infer<typeof LegendBlock>;
export const GameSnapshot = GameState.extend({
  status: GameStatusWire,
  watchable: z.boolean(),
  updatedAt: z.number().int().min(0),
  rev: z.number().int().min(0),
  legend: LegendBlock.optional(),
});
export type GameSnapshot = z.infer<typeof GameSnapshot>;
export const GameCreateResponse = z.object({ game: GameSnapshot });
export type GameCreateResponse = z.infer<typeof GameCreateResponse>;
export const GameDetailResponse = z.object({ snapshot: GameSnapshot });
export type GameDetailResponse = z.infer<typeof GameDetailResponse>;
export const Assists = z.object({ hints: z.number().int().min(0).max(10_000), undos: z.number().int().min(0).max(10_000) });
export type Assists = z.infer<typeof Assists>;
const clocksMatchMoves = (b: { moves: unknown[]; clocksMs: unknown[] }) =>
  b.clocksMs.length === 0 || b.clocksMs.length === b.moves.length;
const CLOCKS_ISSUE = { message: "clocksMs must be empty or as long as moves", path: ["clocksMs"] };
export const CheckpointBody = z
  .object({
    rev: z.number().int().min(1),
    moves: z.array(Uci).max(BOT_GAME_MAX_MOVES),
    clocksMs: z.array(z.number().int().min(0)).max(BOT_GAME_MAX_MOVES),
    assists: Assists,
  })
  .refine(clocksMatchMoves, CLOCKS_ISSUE);
export type CheckpointBody = z.infer<typeof CheckpointBody>;
export const CompleteResult = z.enum(["w", "b", "draw", "aborted"]);
export type CompleteResult = z.infer<typeof CompleteResult>;
export const CompleteBody = z
  .object({
    rev: z.number().int().min(0),
    moves: z.array(Uci).max(BOT_GAME_MAX_MOVES),
    clocksMs: z.array(z.number().int().min(0)).max(BOT_GAME_MAX_MOVES),
    result: CompleteResult,
    method: EndMethod,
    assists: Assists,
    endedAtClient: z.number().int().min(0),
    finalClocksMs: z.object({ w: z.number().int().min(0), b: z.number().int().min(0) }).optional(),
  })
  .refine(clocksMatchMoves, CLOCKS_ISSUE);
export type CompleteBody = z.infer<typeof CompleteBody>;
export const CompleteAnalysis = z.object({
  status: AnalysisStatusWire,
  etaSec: z.number().int().min(0).nullable(),
});
export type CompleteAnalysis = z.infer<typeof CompleteAnalysis>;
export const CompleteResponse = z.object({
  status: z.enum(["COMPLETED", "ABORTED"]),
  outcome: z.enum(["WHITE", "BLACK", "DRAW", "NONE"]),
  method: EndMethod,
  analysis: CompleteAnalysis,
  comparison: LegendSummaryDTO.nullable(),
  legend: LegendCompleteExtra.optional(),
});
export type CompleteResponse = z.infer<typeof CompleteResponse>;
export const PgnText = z.string();
```

### A.5 Game events: end, result, rematch
Source: `packages/contracts/src/socket/events.ts:63-164`

```ts
export const GameEndedEvent = z.object({
  seq: Seq,
  ref: Ref,
  winner: Side.nullable(),
  method: EndMethod,
  ply: z.number().int().min(0),
  endedAt: EpochMs,
  finalFen: z.string().max(100),
  clocks: Clocks,
  rated: z.boolean(),
  abortedBy: AbortedBy.optional(),
  abortReason: z.enum(["no_show"]).optional(),
});
export type GameEndedEvent = z.infer<typeof GameEndedEvent>;
export const RatingChange = z.object({
  pool: LiveTimeClass,
  before: z.number().int(),
  after: z.number().int(),
  delta: z.number().int(),
  provisional: z.boolean(),
});
export type RatingChange = z.infer<typeof RatingChange>;
export const RatingPair = z.object({ w: RatingChange, b: RatingChange });
export type RatingPair = z.infer<typeof RatingPair>;
export const GameResultEvent = z.object({
  seq: Seq,
  ref: Ref,
  ratings: RatingPair.nullable(),
  tournament: GameResultTournament.nullable(),
  review: GameResultReview,
});
export type GameResultEvent = z.infer<typeof GameResultEvent>;
export const SessionHelloEvent = z.object({
  bootId: z.string().regex(/^[A-Za-z0-9_-]{6,32}$/),
  useq: z.number().int().min(0),
  serverNow: EpochMs,
});
export type SessionHelloEvent = z.infer<typeof SessionHelloEvent>;
export const RematchOfferedEvent = z.object({
  seq: Seq,
  ref: Ref,
  by: Side,
  expiresAt: EpochMs,
  youPlay: Side.optional(),
});
export type RematchOfferedEvent = z.infer<typeof RematchOfferedEvent>;
export const RematchDeclinedEvent = z.object({ seq: Seq, ref: Ref, by: Side });
export type RematchDeclinedEvent = z.infer<typeof RematchDeclinedEvent>;
export const RematchCancelledEvent = z.object({ seq: Seq, ref: Ref, by: Side });
export type RematchCancelledEvent = z.infer<typeof RematchCancelledEvent>;
export const RematchExpiredEvent = z.object({
  seq: Seq,
  ref: Ref,
  by: Side,
  reason: z.enum(["timeout", "left"]),
});
export type RematchExpiredEvent = z.infer<typeof RematchExpiredEvent>;
export const RematchStartedEvent = z.object({
  seq: Seq,
  ref: Ref,
  newRef: Ref,
  colors: z.object({ w: Ref, b: Ref }),
});
export type RematchStartedEvent = z.infer<typeof RematchStartedEvent>;
export const SpectatorsUpdateEvent = z.object({ ref: Ref, count: z.number().int().min(0) });
export type SpectatorsUpdateEvent = z.infer<typeof SpectatorsUpdateEvent>;
export const GameErrorEvent = z.object({ ref: Ref, code: SocketErrorCode, message: z.string().max(200) });
export type GameErrorEvent = z.infer<typeof GameErrorEvent>;
export const ServerRestartingEvent = z.object({ restartAt: EpochMs, resumes: z.boolean() });
export type ServerRestartingEvent = z.infer<typeof ServerRestartingEvent>;
```

### A.6 Presence
Source: `packages/contracts/src/socket/presence.ts:1-80`

```ts
export const PRESENCE_WATCH_MAX_TARGETS = 20;
export const PRESENCE_WATCH_MAX_PER_SOCKET = 50;
export const PRESENCE_WATCH_RATE = { limit: 5, windowMs: 10_000 } as const;
export const PRESENCE_STATE_MIN_GAP_MS = 2_000;
export const PRESENCE_TICKET_TTL_SEC = 10 * 60;
export const PRESENCE_TICKET_REFRESH_MS = 9 * 60_000;
export const PRESENCE_TICKET_MAX_CHARS = 400;
export const PRESENCE_TICKET_TYP = "presence" as const;
export const PresenceTicketClaims = z.object({
  typ: z.literal(PRESENCE_TICKET_TYP),
  w: Ref,
  t: Ref,
  exp: z.number().int().min(0),
});
export type PresenceTicketClaims = z.infer<typeof PresenceTicketClaims>;
export const PresenceActivity = z.object({
  kind: z.literal("game"),
  gameRef: Ref,
  label: z.string().max(32),
  spectatable: z.boolean(),
});
export type PresenceActivity = z.infer<typeof PresenceActivity>;
export const PresenceState = z.object({
  userRef: Ref,
  online: z.boolean(),
  activity: PresenceActivity.optional(),
});
export type PresenceState = z.infer<typeof PresenceState>;
export const PresenceWatchCommand = z.object({
  targets: z
    .array(z.object({ userRef: Ref, ticket: z.string().min(1).max(PRESENCE_TICKET_MAX_CHARS) }))
    .min(1)
    .max(PRESENCE_WATCH_MAX_TARGETS),
});
export type PresenceWatchCommand = z.infer<typeof PresenceWatchCommand>;
export const PresenceWatchOk = z.object({ ok: z.literal(true), states: z.array(PresenceState).max(PRESENCE_WATCH_MAX_TARGETS) });
export type PresenceWatchOk = z.infer<typeof PresenceWatchOk>;
export const PresenceUnwatchCommand = z.object({ userRefs: z.array(Ref).min(1).max(PRESENCE_WATCH_MAX_PER_SOCKET) });
export type PresenceUnwatchCommand = z.infer<typeof PresenceUnwatchCommand>;
export const PresenceUnwatchOk = z.object({ ok: z.literal(true) });
export type PresenceUnwatchOk = z.infer<typeof PresenceUnwatchOk>;
export const PRESENCE_EVENTS = { "presence:state": PresenceState } as const;
export type PresenceEventName = keyof typeof PRESENCE_EVENTS;
export const PRESENCE_STATE_BUDGET = 192;
export const PRESENCE_WATCH_ACK_BUDGET = 3_840;
```

### A.7 Play preferences
Source: `packages/contracts/src/http/preferences.ts:20-82`

```ts
  BOARD_PREMOVES,
  BOARD_THEMES,
  LANGUAGES,
  MOTION_MODES,
  PIECES_DEFAULTS,
  PIECE_ANIMATIONS,
  PIECE_SETS,
  PIECE_SHADOWS,
  PIECE_SIZES,
  SOUND_DEFAULTS,
  VOICE_RATES,
} from "./preferences.plain";
export * from "./preferences.plain";
export const TC_PRESET_KEYS = ["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"] as const;
export const TcPreset = z.enum(TC_PRESET_KEYS);
export type TcPreset = z.infer<typeof TcPreset>;
export const TC_PRESET_SECONDS: Readonly<Record<TcPreset, { initialSeconds: number; incrementSeconds: number }>> = {
  "1+0": { initialSeconds: 60, incrementSeconds: 0 },
  "2+1": { initialSeconds: 120, incrementSeconds: 1 },
  "3+0": { initialSeconds: 180, incrementSeconds: 0 },
  "3+2": { initialSeconds: 180, incrementSeconds: 2 },
  "5+0": { initialSeconds: 300, incrementSeconds: 0 },
  "5+3": { initialSeconds: 300, incrementSeconds: 3 },
  "10+0": { initialSeconds: 600, incrementSeconds: 0 },
  "15+10": { initialSeconds: 900, incrementSeconds: 10 },
  "30+0": { initialSeconds: 1_800, incrementSeconds: 0 },
};
export const PLAY_TABS = ["legend", "bot", "friend", "online"] as const;
export const PlayTab = z.enum(PLAY_TABS);
export type PlayTab = z.infer<typeof PlayTab>;
export const BOT_STRENGTHS = [400, 800, 1200, 1600, 2000] as const;
export const BotStrength = z.union([z.literal(400), z.literal(800), z.literal(1200), z.literal(1600), z.literal(2000)]);
export type BotStrength = z.infer<typeof BotStrength>;
export const ColorChoice = z.enum(["white", "random", "black"]);
export type ColorChoice = z.infer<typeof ColorChoice>;
export const PlayPrefs = z.object({
  lastTab: PlayTab.optional(),
  tc: TcPreset.optional(),
  botStrength: BotStrength.optional(),
  friendStart: z.enum(["start", "legend"]).optional(),
  friendRated: z.boolean().optional(),
  onlinePosition: z.enum(["legend", "start"]).optional(),
  colorBot: ColorChoice.optional(),
  colorOnline: ColorChoice.optional(),
});
export type PlayPrefs = z.infer<typeof PlayPrefs>;
```

### A.7b Notification preferences (read shape; the PATCH takes any subset of the leaves)
Source: `packages/contracts/src/http/preferences.ts:140-172`

```ts
    .catch({ ...CHANNEL_DEFAULTS[key] });
export const NotificationChannels = z.object({
  challenge: channel("challenge"),
  tournament_start: channel("tournament_start"),
  tournament_new: channel("tournament_new"),
  review_ready: channel("review_ready"),
  mistakes_due: channel("mistakes_due"),
  weekly_progress: channel("weekly_progress"),
  product_news: channel("product_news"),
});
export type NotificationChannels = z.infer<typeof NotificationChannels>;
export const DEBUG_REMINDER_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const ReminderTime = z.union([z.enum(REMINDER_TIMES), z.string().regex(DEBUG_REMINDER_TIME_RE)]);
export const NotificationPrefs = z.object({
  channels: NotificationChannels.prefault({}).catch(() => NotificationChannels.parse({})),
  reminderTime: leaf(ReminderTime, REMINDER_TIME_DEFAULT),
  quietHours: z
    .object({
      enabled: leaf(z.boolean(), true),
      start: leaf(z.literal(QUIET_START), QUIET_START),
      end: leaf(z.literal(QUIET_END), QUIET_END),
    })
    .prefault({})
    .catch({ enabled: true, start: QUIET_START, end: QUIET_END }),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;
```

### A.8 Tournaments (HTTP)
Source: `packages/contracts/src/http/tournaments.ts:47-361`

```ts
 * "7q2k-x9md" is the code 7Q2KX9MD; the output is always the stored upper-case form.
 */
export const InviteCode = z
  .string()
  .max(32)
  .transform((s) => normalizeInviteCode(s))
  .pipe(z.string().regex(INVITE_CODE_RE, "Invite codes are 8 letters and digits."));
export type InviteCode = z.output<typeof InviteCode>;
export const InviterTag = z.string().max(INVITER_TAG_MAX);
export const TournamentPhase = z.enum(TOURNAMENT_PHASES);
export type TournamentPhase = z.infer<typeof TournamentPhase>;
export const AdminPhase = z.enum(ADMIN_TOURNAMENT_PHASES);
export type AdminPhase = z.infer<typeof AdminPhase>;
export const TournamentVisibility = z.enum(TOURNAMENT_VISIBILITIES);
export type TournamentVisibility = z.infer<typeof TournamentVisibility>;
export const ClockSpec = z.strictObject({
  initialSeconds: nonNeg(),
  incrementSeconds: nonNeg(),
  label: z.string().max(16),
  pool: z.enum(TOURNAMENT_POOLS),
});
export type ClockSpec = z.infer<typeof ClockSpec>;
export const PersonLite = z.strictObject({
  ref: Ref.nullable(),
  username: Username.nullable(),
  displayName: z.string().max(40),
  initials: z.string().max(3),
  avatarUrl: z.string().url().max(500).nullable(),
  rating: int().nullable(),
});
export type PersonLite = z.infer<typeof PersonLite>;
export const PositionView = z.strictObject({
  order: int().min(0).max(TOURNAMENT_POSITIONS_MAX - 1),
  label: z.string().max(80),
  fen: z.string().max(100),
  sideToMove: Color,
  note: z.string().max(200).nullable(),
});
export type PositionView = z.infer<typeof PositionView>;
export const ScoringView = z.strictObject({ win: z.literal(2), draw: z.literal(1), fire: z.boolean() });
export type ScoringView = z.infer<typeof ScoringView>;
export const TournamentCard = z.strictObject({
  ref: Ref,
  slug: Slug,
  name: z.string().max(100),
  description: z.string().max(280),
  clock: ClockSpec,
  durationMinutes: int().min(1),
  source: PositionView,
  positionsCount: int().min(1).max(TOURNAMENT_POSITIONS_MAX),
  players: nonNeg(),
  cap: int().nullable(),
  liveGames: nonNeg(),
  phase: TournamentPhase,
  startsAt: IsoDateTime,
  lobbyOpensAt: IsoDateTime,
  endsAt: IsoDateTime.nullable(),
  lateJoinUntil: IsoDateTime.nullable(),
  finishedAt: IsoDateTime.nullable(),
  scoring: ScoringView,
  topAvatars: z.array(PersonLite).max(5),
  visibility: TournamentVisibility,
});
export type TournamentCard = z.infer<typeof TournamentCard>;
export const TournamentSlugParams = z.object({ slug: Slug });
export type TournamentSlugParams = z.infer<typeof TournamentSlugParams>;
export const ListTournamentsQuery = z.object({
  tab: z.enum(TOURNAMENT_LIST_TABS),
  cursor: CursorParam,
  limit: Limit(TOURNAMENT_LIST_PAGE_MAX, TOURNAMENT_LIST_PAGE_MAX),
});
export type ListTournamentsQuery = z.infer<typeof ListTournamentsQuery>;
export const ListTournamentsData = z.strictObject({
  counts: z.strictObject({ live: nonNeg(), upcoming: nonNeg(), finished: nonNeg() }).optional(),
  items: z.array(TournamentCard).max(TOURNAMENT_LIST_PAGE_MAX),
});
export type ListTournamentsData = z.infer<typeof ListTournamentsData>;
const RankedSide = PersonLite.extend({ rank: int().nullable(), score: int(), fire: z.boolean() });
export const TopBoardView = z.strictObject({
  gameRef: Ref,
  moveNo: nonNeg(),
  fen: z.string().max(100),
  lastMove: z.tuple([z.string().length(2), z.string().length(2)]).nullable(),
  clocks: z.strictObject({ w: nonNeg(), b: nonNeg(), run: Color.nullable(), at: EpochMs }).nullable(),
  white: RankedSide,
  black: RankedSide,
  gamesPlayed: z.strictObject({ w: nonNeg(), b: nonNeg() }),
});
export type TopBoardView = z.infer<typeof TopBoardView>;
export const TournamentDetail = TournamentCard.extend({
  host: PersonLite.nullable(),
  positions: z.array(PositionView).min(1).max(TOURNAMENT_POSITIONS_MAX),
  startedAt: IsoDateTime.nullable(),
  cancelledReason: z.string().max(200).nullable(),
});
export type TournamentDetail = z.infer<typeof TournamentDetail>;
export const TournamentSnapshot = z.strictObject({
  tournament: TournamentDetail,
  standingsVersion: nonNeg(),
  topBoardHint: TopBoardView.nullable(),
  serverNow: EpochMs,
});
export type TournamentSnapshot = z.infer<typeof TournamentSnapshot>;
export const StandingRow = z.strictObject({
  rank: int().min(1),
  prevRank: int().min(1).nullable(),
  player: PersonLite,
  games: nonNeg(),
  score: nonNeg(),
  w: nonNeg(),
  d: nonNeg(),
  l: nonNeg(),
  streak: nonNeg(),
  fire: z.boolean(),
});
export type StandingRow = z.infer<typeof StandingRow>;
export const StandingsQuery = z.object({
  after: z.coerce.number().int().min(0).max(TOURNAMENT_RESULTS_MAX).optional(),
  limit: Limit(TOURNAMENT_STANDINGS_PAGE_MAX, TOURNAMENT_STANDINGS_PAGE_MAX),
  minVersion: z.coerce.number().int().min(0).optional(),
});
export type StandingsQuery = z.infer<typeof StandingsQuery>;
export const StandingsData = z.strictObject({
  version: nonNeg(),
  total: nonNeg(),
  rows: z.array(StandingRow).max(TOURNAMENT_STANDINGS_PAGE_MAX),
});
export type StandingsData = z.infer<typeof StandingsData>;
export const ParticipantsQuery = z.object({
  q: z.string().trim().min(PARTICIPANT_QUERY_MIN).max(PARTICIPANT_QUERY_MAX).optional(),
  cursor: CursorParam,
  limit: Limit(TOURNAMENT_PARTICIPANTS_PAGE_MAX, TOURNAMENT_PARTICIPANTS_PAGE_MAX),
});
export type ParticipantsQuery = z.infer<typeof ParticipantsQuery>;
export const ParticipantRow = z.strictObject({
  player: PersonLite,
  seed: int().min(1),
  joinedAt: IsoDateTime,
  tags: z.array(z.enum(PARTICIPANT_TAGS)).max(2),
});
export type ParticipantRow = z.infer<typeof ParticipantRow>;
export const ParticipantsData = z.array(ParticipantRow).max(TOURNAMENT_PARTICIPANTS_PAGE_MAX);
export type ParticipantsData = z.infer<typeof ParticipantsData>;
export const MyTournamentState = z.strictObject({
  participant: z.boolean(),
  isHost: z.boolean(),
  canLeave: z.boolean(),
  seed: int().min(1).nullable(),
  of: nonNeg(),
  row: StandingRow.nullable(),
  state: z.enum(MY_TOURNAMENT_STATES),
  currentGameRef: Ref.nullable(),
  inviteUrl: z.string().url().nullable(),
  entitled: z.boolean(),
});
export type MyTournamentState = z.infer<typeof MyTournamentState>;
export const JoinBody = z.strictObject({ inviteCode: InviteCode.optional() });
export type JoinBody = z.infer<typeof JoinBody>;
export const JoinData = z.strictObject({ me: MyTournamentState, lobbyUrl: z.string().max(200) });
export type JoinData = z.infer<typeof JoinData>;
export const EmptyBody = z.strictObject({});
export type EmptyBody = z.infer<typeof EmptyBody>;
export const StartTournamentData = z.strictObject({
  phase: z.literal("live"),
  startedAt: IsoDateTime,
  endsAt: IsoDateTime,
  lateJoinUntil: IsoDateTime,
});
export type StartTournamentData = z.infer<typeof StartTournamentData>;
export const EndTournamentData = z.strictObject({ endsAt: IsoDateTime });
export type EndTournamentData = z.infer<typeof EndTournamentData>;
export const InviteParams = z.object({ code: InviteCode });
export type InviteParams = z.infer<typeof InviteParams>;
export const InviteQuery = z.object({ i: InviterTag.optional() });
export type InviteQuery = z.infer<typeof InviteQuery>;
export const InviteData = z.strictObject({
  tournament: TournamentCard,
  format: z.literal("arena"),
  inviter: PersonLite.nullable(),
  joinState: z.enum(TOURNAMENT_JOIN_STATES),
  serverNow: EpochMs,
});
export type InviteData = z.infer<typeof InviteData>;
export const ResultsData = z.strictObject({
  tournament: z.strictObject({
    slug: Slug,
    name: z.string().max(100),
    finishedAt: IsoDateTime,
    clock: ClockSpec,
    players: nonNeg(),
  }),
  podium: z.array(StandingRow).max(3),
  standings: z.array(StandingRow).max(TOURNAMENT_RESULTS_MAX),
});
export type ResultsData = z.infer<typeof ResultsData>;
export const MyResultRow = z.strictObject({
  gameRef: Ref,
  result: z.enum(TOURNAMENT_GAME_RESULTS),
  opponent: PersonLite,
  note: z.string().max(80).nullable(),
  points: nonNeg(),
  fire: z.boolean(),
  playedAt: IsoDateTime,
});
export type MyResultRow = z.infer<typeof MyResultRow>;
export const MyResults = z.strictObject({
  played: z.boolean(),
  rank: int().min(1).nullable(),
  of: nonNeg(),
  score: nonNeg(),
  games: nonNeg(),
  w: nonNeg(),
  d: nonNeg(),
  l: nonNeg(),
  ratingDelta: int().nullable(),
  bestGame: z.strictObject({ gameRef: Ref, headline: z.string().max(80), opponent: PersonLite }).nullable(),
  coachMoments: nonNeg().nullable(),
  pendingAnalyses: nonNeg(),
  rows: z.array(MyResultRow).max(200),
});
export type MyResults = z.infer<typeof MyResults>;
export const MyTournamentsQuery = z.object({
  status: z
    .string()
    .max(40)
    .optional()
    .transform((s) => (s ? s.split(",").map((p) => p.trim()).filter(Boolean) : [...MY_TOURNAMENT_STATUSES]))
    .pipe(z.array(z.enum(MY_TOURNAMENT_STATUSES)).min(1).max(MY_TOURNAMENT_STATUSES.length)),
  limit: Limit(MY_TOURNAMENTS_MAX, MY_TOURNAMENTS_MAX),
});
export type MyTournamentsQuery = z.infer<typeof MyTournamentsQuery>;
export const MyTournamentItem = z.strictObject({
  slug: Slug,
  phase: TournamentPhase,
  rank: int().min(1).nullable(),
  score: nonNeg(),
  card: TournamentCard.nullable(),
});
export type MyTournamentItem = z.infer<typeof MyTournamentItem>;
export const MyTournamentsData = z.strictObject({ items: z.array(MyTournamentItem).max(MY_TOURNAMENTS_MAX) });
export type MyTournamentsData = z.infer<typeof MyTournamentsData>;
```

### A.9 Tournaments (socket)
Source: `packages/contracts/src/socket/tournament.ts:18-199`

```ts
export const TournamentSlugCommand = z.object({ slug: Slug });
export type TournamentSlugCommand = z.infer<typeof TournamentSlugCommand>;
export const WatchMe = z.object({
  searching: z.object({ since: EpochMs }).nullable(),
  inGameRef: Ref.nullable(),
});
export type WatchMe = z.infer<typeof WatchMe>;
export const TournamentWatchOk = z.object({
  ok: z.literal(true),
  standingsVersion: nonNeg(),
  liveCount: nonNeg(),
  topBoard: TopBoardView.nullable(),
  me: WatchMe.nullable(),
});
export type TournamentWatchOk = z.infer<typeof TournamentWatchOk>;
export const TournamentEmptyOk = z.object({ ok: z.literal(true) });
export type TournamentEmptyOk = z.infer<typeof TournamentEmptyOk>;
export const TournamentFindMatchOk = z.object({ ok: z.literal(true), since: EpochMs });
export type TournamentFindMatchOk = z.infer<typeof TournamentFindMatchOk>;
export const TOURNAMENT_WATCH_RATE = { limit: 10, windowMs: 10_000 } as const;
export const TOURNAMENT_FIND_MATCH_RATE = { limit: 1, windowMs: 2_000 } as const;
export const TOURNAMENT_POOL_GRACE_MS_DEFAULT = 10_000;
export const TOURNAMENT_MATCHED_NAV_MS = 5_000;
export const TournamentPairedEvent = z.object({
  slug: Slug,
  gameRef: Ref,
  color: Color,
  opponent: PersonLite,
  positionLabel: z.string().max(80),
  studyStartsAt: EpochMs,
  at,
});
export type TournamentPairedEvent = z.infer<typeof TournamentPairedEvent>;
export const SEARCH_ENDED_REASONS = ["ended", "cancelled", "removed", "moved", "maintenance"] as const;
export type SearchEndedReason = (typeof SEARCH_ENDED_REASONS)[number];
export const TournamentSearchEndedEvent = z.object({ slug: Slug, reason: z.enum(SEARCH_ENDED_REASONS), at });
export type TournamentSearchEndedEvent = z.infer<typeof TournamentSearchEndedEvent>;
export const TournamentStartingSoonEvent = z.object({
  slug: Slug,
  name: z.string().max(100),
  startsAt: EpochMs,
  at,
});
export type TournamentStartingSoonEvent = z.infer<typeof TournamentStartingSoonEvent>;
export const TournamentPlayerJoinedEvent = z.object({
  slug: Slug,
  player: PersonLite,
  count: nonNeg().max(TOURNAMENT_MAX_PLAYERS_CEILING),
  seed: z.number().int().min(1),
  joinOrder: z.number().int().min(1),
  at,
});
export type TournamentPlayerJoinedEvent = z.infer<typeof TournamentPlayerJoinedEvent>;
export const TournamentPlayerLeftEvent = z.object({
  slug: Slug,
  playerRef: Ref,
  count: nonNeg().max(TOURNAMENT_MAX_PLAYERS_CEILING),
  at,
});
export type TournamentPlayerLeftEvent = z.infer<typeof TournamentPlayerLeftEvent>;
export const TournamentStartedEvent = z.object({
  slug: Slug,
  startedAt: EpochMs,
  endsAt: EpochMs,
  lateJoinUntil: EpochMs,
  at,
});
export type TournamentStartedEvent = z.infer<typeof TournamentStartedEvent>;
export const TOURNAMENT_UPDATED_FIELDS = ["name", "startsAt", "cap", "positions", "visibility"] as const;
export const TournamentUpdatedEvent = z.object({
  slug: Slug,
  fields: z.array(z.enum(TOURNAMENT_UPDATED_FIELDS)).max(TOURNAMENT_UPDATED_FIELDS.length),
  startsAt: EpochMs.optional(),
  delayed: z.boolean().optional(),
  at,
});
export type TournamentUpdatedEvent = z.infer<typeof TournamentUpdatedEvent>;
export const TournamentGameStartedEvent = z.object({
  slug: Slug,
  gameRef: Ref,
  whiteRef: Ref,
  blackRef: Ref,
  liveCount: nonNeg(),
  at,
});
export type TournamentGameStartedEvent = z.infer<typeof TournamentGameStartedEvent>;
export const TournamentGameEndedEvent = z.object({ slug: Slug, gameRef: Ref, liveCount: nonNeg(), at });
export type TournamentGameEndedEvent = z.infer<typeof TournamentGameEndedEvent>;
export const TournamentStandingsDeltaEvent = z.object({
  slug: Slug,
  version: z.number().int().min(1),
  of: nonNeg(),
  rows: z.array(StandingRow).min(1).max(2),
  at,
});
export type TournamentStandingsDeltaEvent = z.infer<typeof TournamentStandingsDeltaEvent>;
export const TournamentTopBoardEvent = z.object({ ...TopBoardView.shape, slug: Slug, liveCount: nonNeg(), at });
export type TournamentTopBoardEvent = z.infer<typeof TournamentTopBoardEvent>;
export const TournamentEndingSoonEvent = z.object({ slug: Slug, endsAt: EpochMs, at });
export type TournamentEndingSoonEvent = z.infer<typeof TournamentEndingSoonEvent>;
export const TournamentEndedEvent = z.object({ slug: Slug, finalVersion: nonNeg(), at });
export type TournamentEndedEvent = z.infer<typeof TournamentEndedEvent>;
export const TOURNAMENT_CANCEL_REASONS = ["not_enough_players", "admin", "stale"] as const;
export type TournamentCancelReason = (typeof TOURNAMENT_CANCEL_REASONS)[number];
export const TournamentCancelledEvent = z.object({ slug: Slug, reason: z.enum(TOURNAMENT_CANCEL_REASONS), at });
export type TournamentCancelledEvent = z.infer<typeof TournamentCancelledEvent>;
export const TOURNAMENT_EVENTS = {
  "tournament:paired": TournamentPairedEvent,
  "tournament:search_ended": TournamentSearchEndedEvent,
  "tournament:starting_soon": TournamentStartingSoonEvent,
  "tournament:started": TournamentStartedEvent,
  "tournament:updated": TournamentUpdatedEvent,
  "tournament:game_started": TournamentGameStartedEvent,
  "tournament:game_ended": TournamentGameEndedEvent,
  "tournament:standings_delta": TournamentStandingsDeltaEvent,
  "tournament:top_board": TournamentTopBoardEvent,
  "tournament:ending_soon": TournamentEndingSoonEvent,
  "tournament:ended": TournamentEndedEvent,
  "tournament:cancelled": TournamentCancelledEvent,
} as const;
export type TournamentEventName = keyof typeof TOURNAMENT_EVENTS;
export const TOURNAMENT_EMIT_EVENTS = {
  "tournament:player_joined": TournamentPlayerJoinedEvent,
  "tournament:player_left": TournamentPlayerLeftEvent,
} as const;
export type TournamentEmitEventName = keyof typeof TOURNAMENT_EMIT_EVENTS;
export const ALL_TOURNAMENT_EVENTS = { ...TOURNAMENT_EVENTS, ...TOURNAMENT_EMIT_EVENTS } as const;
```

### A.10 Review status (game over; LegendSummaryDTO is the comparison block)
Source: `packages/contracts/src/http/review.ts:330-394`

```ts
export const LegendResult = z.enum(["white_won", "black_won", "draw"]);
export type LegendResult = z.infer<typeof LegendResult>;
export const DivergenceBy = z.enum(["user", "opponent"]);
export type DivergenceBy = z.infer<typeof DivergenceBy>;
export const LegendRowMark = z.enum(["match", "split", "none"]);
export type LegendRowMark = z.infer<typeof LegendRowMark>;
export const LEGEND_SUMMARY_MAX_ROWS = 6;
export const LegendSummaryDTO = z.object({
  status: ComparisonStatusWire,
  legendName: z.string().min(1).max(40),
  legendResult: LegendResult,
  matched: z.number().int().min(0),
  compared: z.number().int().min(0),
  divergence: z
    .object({ ply: z.number().int().min(0), moveLabel: MoveLabel, userSan: San, legendSan: San, by: DivergenceBy })
    .nullable(),
  rows: z
    .array(z.object({ n: MoveLabel, yours: z.string().max(10), legend: z.string().max(10), mark: LegendRowMark }))
    .max(LEGEND_SUMMARY_MAX_ROWS),
  outcomeLine: z.string().max(120),
  compareHref: z.string().startsWith("/review/"),
  replayHref: z.string().startsWith("/practice?").nullable(),
});
export type LegendSummaryDTO = z.infer<typeof LegendSummaryDTO>;
export const ReviewStatusDTO = z.object({
  v: z.literal(1),
  analysis: z.object({
    status: AnalysisStatusWire,
    gradedPlies: z.number().int().min(0),
    totalPlies: z.number().int().min(0),
    failedAtPly: z.number().int().min(0).nullable(),
    retryable: z.boolean(),
    retryAt: IsoDateTime.nullable(),
    code: AnalysisFailureCode.nullable(),
    etaSec: z.number().int().min(0).nullable(),
  }),
  review: z.object({
    ready: z.boolean(),
    accuracy: z.number().int().min(0).max(100).nullable(),
    momentsCount: z.number().int().min(0).max(MAX_MOMENTS),
    isClean: z.boolean(),
    coachLine: z.string().max(160).nullable(),
    coachLineVerified: z.boolean().optional(),
  }),
  comparison: LegendSummaryDTO.nullable(),
  bank: ReviewBank.nullable(),
});
export type ReviewStatusDTO = z.infer<typeof ReviewStatusDTO>;
```

## Appendix B · Copy and formatters (verbatim, comments removed)

Port these as string resources and small functions. Do not retype strings from the prose above when they differ: this appendix wins.

### B.1 Play hub
Source: `apps/web/features/play/hub/hub-copy.ts:1-188`

```ts
export const HUB_TITLE = "New Game";
export const TAB_LABELS: Record<HubTab, string> = { legend: "Legend", bot: "Bot", friend: "Friend", online: "Online" };
export const CTA_LABELS: Record<HubTab, string> = {
  legend: "Play This Position",
  bot: "Play the Bot",
  friend: "Create Challenge Link",
  online: "Find Opponent",
};
export const CREATING_LABEL = "Creating game…";
export const LOADING_LABEL = "Loading…";
export function ctaLoadingLabel(pending: boolean): string {
  return pending ? LOADING_LABEL : CREATING_LABEL;
}
export const NOTES = {
  legend: "vs Engine at your level · you can also queue online from the Online tab.",
  bot: "Unlimited bot games. Unrated, but the coach still reviews them.",
  friend: "Your friend picks up the link; no account needed to view.",
} as const;
export const LEGEND_PRACTICE_NOTE = "Legend practice: study the position, then play it at its own clock.";
export const PICK_POSITION_NOTE = "Pick a position from the list to play it.";
export const OFFLINE_NOTE = "Needs a connection";
export const LIVE_GAME_NOTE = "Finish your current game first.";
export function liveEngineNote(opponentName: string | null): string {
  return opponentName ? `You’re still in a game against ${opponentName}: its clock keeps running.` : "You’re still in a live game: its clock keeps running.";
}
export const ERROR_TEXT = "Failed to create game. Check your connection and try again.";
export function createErrorText(kind: "offline" | "timeout" | "server" | "rate_limited" | "other" | null): string {
  switch (kind) {
    case "offline":
      return ERROR_TEXT;
    case "timeout":
      return "Failed to create game. The server didn't answer in time. Try again.";
    case "server":
      return "Failed to create game. The server had a problem. Try again.";
    default:
      return "Failed to create game. Try again.";
  }
}
export const GONE_TEXT = "That position is no longer available.";
export const DAILY_CAP_TEXT = "You've created a lot of links today. Try again tomorrow.";
export const LIMIT_TRIAL_TEXT = "Start your 7-day free trial to play.";
export const LIMIT_ENDED_TEXT = "Your membership has ended. Your free trial has been used, so renew to play legend positions and get new reviews.";
export const LIMIT_PAYMENT_TEXT = "Your last payment didn't go through. Update your payment method to play.";
export const LIMIT_PAUSED_TEXT = "Your membership is paused. Resume it to play.";
export const LEGEND_LABEL = "Legendary Positions";
export const SEARCH_PLACEHOLDER = "Search legends…";
export const SEARCH_EMPTY_HINT = "Try a player, an event or a year.";
export const CLEAR_SEARCH = "Clear Search";
export const NO_POSITIONS_TITLE = "No Legend Positions Yet";
export const NO_POSITIONS_BODY = "Legend positions appear here once they are published.";
export const FRIEND_START_HINT = "You get a link and a QR code. The game starts when your friend opens it.";
export const FRIEND_CASUAL = "Casual: shared and legend positions are never rated";
export const ONLINE_LEGEND_HINT = "Both players get the same famous position and a 30 s look before the first move.";
export const ONLINE_START_ONLY = "Everyone starts from the standard position for now.";
export function searchEmptyTitle(q: string): string {
  return `No legends match “${q.trim()}”`;
}
export function onlineNote(pool: RatingPool, color: HubColor): string {
  return `Rated · ${poolWord(pool)} pool · you play ${color === "random" ? "a random colour" : color}`;
}
export function liveGameText(opponentName: string | null): string {
  return opponentName ? `You have a game in progress vs ${opponentName}.` : "You have a game in progress.";
}
export function strengthText(step: HubBotStep, rating: number | null): string {
  return strengthCaption(step, rating);
}
export function strengthValueText(step: HubBotStep, rating: number | null): string {
  return `${step}, ${strengthCaption(step, rating)}`;
}
export function shortName(full: string): string {
  const name = full.trim();
  if (/\s(&|and)\s/i.test(name) || !name.includes(" ")) return name;
  const parts = name.split(/\s+/);
  return parts[parts.length - 1]!;
}
export type PositionWords = { white: string; black: string; event: string | null; year: number | null; sideToMove: Side };
export function positionName(p: PositionWords): string {
  return `${shortName(p.white)} vs ${shortName(p.black)}`;
}
export function positionSub(p: PositionWords): string {
  const where = [p.event, p.year != null ? String(p.year) : null].filter(Boolean).join(" ");
  const move = p.sideToMove === "w" ? "White to move" : "Black to move";
  return where ? `${where} · ${move}` : move;
}
export function themeLabel(themes: readonly string[]): string | null {
  const t = themes[0];
  return t ? t.charAt(0).toUpperCase() + t.slice(1).replace(/[-_]+/g, " ") : null;
}
export type BarCopy = { initials: string; name: string; sub: string };
export function opponentBar(input: {
  tab: HubTab;
  strength: HubBotStep;
  legendOpponent: string | null;
  opponent: string | null;
  rating: number | null;
}): BarCopy {
  switch (input.tab) {
    case "legend":
      return { initials: "E", name: "Engine", sub: input.legendOpponent ? `plays ${input.legendOpponent}’s side` : "plays the other side" };
    case "bot": {
      const p = BOT_PERSONAS[input.strength];
      return { initials: "B", name: p.title, sub: p.quote };
    }
    case "friend":
      return input.opponent
        ? { initials: "?", name: `@${input.opponent}`, sub: "joins from your link" }
        : { initials: "?", name: "Your friend", sub: "joins from your link" };
    case "online": {
      const r = input.rating ?? 1500;
      return { initials: "?", name: "Opponent", sub: `about your rating · ${Math.round(r - 100)}–${Math.round(r + 100)}` };
    }
  }
}
export function opponentHintText(opponent: string): string {
  return `Send this link to @${opponent}. Anyone with the link can accept.`;
}
export function colourLabel(color: HubColor): string {
  return color === "random" ? "Random colour" : `You play ${color === "white" ? "White" : "Black"}`;
}
export function onlineStartWords(pos: OnlinePos): { name: string; sub: string } | null {
  return pos === "start" ? { name: "Standard start position", sub: "White to move" } : null;
}
export function initialsOf(name: string): string {
  const words = name.trim().split(/[\s_.-]+/).filter((w) => /\p{L}/u.test(w));
  if (words.length === 0) return "?";
  const first = words[0]!;
  return (words.length > 1 ? `${first.charAt(0)}${words[1]!.charAt(0)}` : first.slice(0, 2)).toUpperCase();
}
```

### B.1b Bot captions, personas, nearest step
Source: `packages/game-core/src/matchmaking/fallback.ts:1-60`

```ts
export const HUB_BOT_STEPS = [400, 800, 1200, 1600, 2000] as const;
export type HubBotStep = (typeof HUB_BOT_STEPS)[number];
export function nearestLadderStep(rating: number): HubBotStep {
  let best: HubBotStep = HUB_BOT_STEPS[0];
  for (const step of HUB_BOT_STEPS) {
    if (Math.abs(step - rating) < Math.abs(best - rating)) best = step;
  }
  return best;
}
export const STRENGTH_CAPTIONS: Readonly<Record<HubBotStep, string>> = Object.freeze({
  400: "Learning the moves. Leaves pieces hanging.",
  800: "Knows the basics, misses two-move tactics.",
  1200: "Knows tactics, slips under pressure.",
  1600: "Solid club player. Punishes loose pieces.",
  2000: "Strong. Plays near engine level in sharp positions.",
});
export const CLOSE_TO_RATING = 200;
export function strengthCaption(elo: number, rating: number | null): string {
  const base = STRENGTH_CAPTIONS[nearestLadderStep(elo)];
  return rating !== null && Math.abs(elo - rating) <= CLOSE_TO_RATING ? `${base} Close to your rating.` : base;
}
export const BOT_PERSONAS: Readonly<Record<HubBotStep, { title: string; quote: string }>> = Object.freeze({
  400: { title: "New bot", quote: "“I'm still learning how the knight moves.”" },
  800: { title: "Casual bot", quote: "“I like simple plans. Watch your loose pieces.”" },
  1200: { title: "Club bot", quote: "“I know my tactics. I get nervous when you attack.”" },
  1600: { title: "Strong club bot", quote: "“Leave a piece hanging and I'll take it.”" },
  2000: { title: "Expert bot", quote: "“Bring your best preparation.”" },
});
export function personaLine(step: HubBotStep): string {
  const p = BOT_PERSONAS[step];
  return `${p.title} · ${p.quote}`;
}
export interface FallbackBot {
  botElo: HubBotStep;
  color: Side;
  preset: TcPreset;
  start: { kind: "initial" } | { kind: "legend"; slug: string };
}
```

### B.2 Queue, match found, no opponent
Source: `apps/web/features/play/queue/queue-machine.ts:58-125,363-567`

```ts
export function wireColor(c: QueueUrlColor): "w" | "b" | "random" {
  return c === "white" ? "w" : c === "black" ? "b" : "random";
}
const POOL_LABEL: Record<TcGroup, string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid" };
export function groupOfPreset(tc: TcPreset): TcGroup {
  return presetPool(tc).toLowerCase() as TcGroup;
}
export function poolLabel(pool: TcGroup): string {
  return POOL_LABEL[pool];
}
export function tcLine(tc: TcPreset, rated = true): string {
  return `${poolLabel(groupOfPreset(tc))} ${tc} · ${rated ? "rated" : "casual"}`;
}
export function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
export function presetClock(tc: TcPreset): string {
  return clockText(presetSeconds(tc).initialSeconds * 1000);
}
export function rangeText(range: QueueRange): string {
  return `${range.min}–${range.max} · ±${range.plusMinus}`;
}
export function positionShort(preview: PositionPreview | null): string {
  if (!preview) return "Standard start";
  if (preview.event) return preview.year ? `${preview.event}, ${preview.year}` : preview.event;
  return preview.year ? `${preview.name}, ${preview.year}` : preview.name;
}
export function positionDetail(preview: PositionPreview): string {
  const where = [preview.event, preview.year].filter((x) => x !== null && x !== "").join(", ");
  const side = preview.sideToMove === "w" ? "White" : "Black";
  const after = preview.afterLabel ? ` ${preview.afterLabel.charAt(0).toLowerCase()}${preview.afterLabel.slice(1)}` : "";
  return `${where ? `${where} · ` : ""}${side} to move${after}`;
}
export function boardLabel(preview: PositionPreview | null, waiting: boolean): string {
  const base = preview
    ? `${preview.name}${preview.year ? `, ${preview.year}` : ""}${preview.afterLabel ? `, ${preview.afterLabel.charAt(0).toLowerCase()}${preview.afterLabel.slice(1)}` : ""}. ${preview.sideToMove === "w" ? "White" : "Black"} to move.`
    : "Standard start position.";
  return waiting ? `${base} Waiting for an opponent.` : base;
}
export function colorWish(c: QueueUrlColor): string {
  return c === "white" ? "You play White" : c === "black" ? "You play Black" : "Colour picked at the match";
}
export const SIDE_WORD = { w: "White", b: "Black" } as const;
export function elapsedMs(join: Pick<JoinInfo, "joinedAt" | "offsetMs">, clientNow: number): number {
  return Math.max(0, clientNow + join.offsetMs - join.joinedAt);
}
export function matchRemainingMs(match: Pick<MatchInfo, "startsAt" | "offsetMs">, clientNow: number): number {
  return Math.max(0, match.startsAt - (clientNow + match.offsetMs));
}
export function matchStateOf(remainingMs: number): MatchState {
  return remainingMs > 0 ? "countdown" : "ready";
}
export function countdownTotalMs(match: Pick<MatchInfo, "startsAt" | "serverNow">): number {
  return Math.max(1, match.startsAt - match.serverNow);
}
export const RING_CIRCUMFERENCE = 94.25;
export function ringOffset(remainingMs: number, totalMs: number): number {
  const left = Math.min(1, Math.max(0, remainingMs / Math.max(1, totalMs)));
  return Math.round(RING_CIRCUMFERENCE * (1 - left) * 100) / 100;
}
export function poolOf(m: QueueModel, tc: TcPreset): TcGroup {
  return m.join?.pool ?? groupOfPreset(tc);
}
const QUEUE_COPY_HELD_UNKNOWN = "The only player waiting is the one you just played. You can be paired with them again soon, or with anyone new who joins.";
export const QUEUE_COPY = {
  cancel: "Cancel Search",
  backToPlay: "Back to Play",
  tryAgain: "Try Again",
  returnToGame: "Return to Game",
  searchHere: "Search Here Instead",
  playBot: "Play Against Bot",
  goToBoard: "Go to the Board",
  connecting: "Connecting",
  joining: (pool: TcGroup) => `Joining the ${poolLabel(pool)} pool…`,
  searching: "Searching",
  finding: "Finding an Opponent",
  studyNote: "Study the position while you wait. You’ll get another 30 s once you’re matched.",
  restarting: "Server update · rejoining in a few seconds",
  heldBanner: (secondsLeft: number | null) =>
    secondsLeft === null
      ? QUEUE_COPY_HELD_UNKNOWN
      : secondsLeft > 0
        ? `The only player waiting is the one you just played. You can be paired with them again in about ${secondsLeft} s, or with anyone new who joins.`
        : "The only player waiting is the one you just played. You can be paired with them again now.",
  heldAnnouncement: (seconds: number | null | undefined) =>
    seconds == null
      ? QUEUE_COPY_HELD_UNKNOWN
      : seconds > 0
        ? `The only player waiting is the one you just played. You can be paired with them again in about ${seconds} s, or with anyone new who joins.`
        : "The only player waiting is the one you just played. You can be paired with them again now.",
  widenedBanner: (plusMinus: number, merged: boolean, pool: TcGroup) =>
    `Still looking. We widened the range to ±${plusMinus} so you get a game sooner.${merged ? ` Other ${poolLabel(pool)} time controls can match you now.` : ""}`,
  cancellingEyebrow: "Cancelling…",
  cancellingTitle: "Leaving the Queue",
  errorEyebrow: "Error",
  errorTitle: "Couldn’t Join Matchmaking",
  errorBody: "The game server didn’t answer. No game was started.",
  inGameTitle: "You Have a Game in Progress",
  inGameBody: "Finish that game first. You can search again once it ends.",
  rateLimitedBody: (left: string) => `You aborted several games. You can queue again in ${left}.`,
  movedTitle: "Searching in Another Tab",
  movedBody: "You started a search in another tab. Only one tab can search at a time.",
  botFailedTitle: "Couldn’t Start the Bot Game",
  botFailedBody: "Couldn’t start the bot game. No game was started.",
  offlineEyebrow: "Offline",
  offlineTitle: "You’re Offline",
  offlineBody: "Matchmaking needs a connection. We’ll rejoin the queue when you’re back.",
  timeoutEyebrow: (searched: string) => `Searched for ${searched}`,
  timeoutTitle: "No Opponent Found",
  timeoutBody: (pool: TcGroup, tc: TcPreset, merged: boolean) =>
    `Nobody near your rating is queuing for ${poolLabel(pool)}${merged ? "" : ` ${tc}`} right now. Play the same position against the engine, or try again.`,
  creatingEyebrow: "Creating game…",
  creatingTitle: "Setting Up the Engine",
  opponent: "Opponent",
  oppSearching: "Searching",
  oppNobody: "Nobody found",
  matchEyebrow: "Match Found",
  mergedNote: "Matched on your opponent’s time control",
  pairCapNote: `Casual: you’ve played ${PAIR_RATED_CAP} rated games with them today.`,
  studyStartsIn: "Study Phase Starts In",
  gameStartsIn: "Game Starts In",
  opensItself: "Opens the board by itself a second after the countdown.",
  starting: "Starting",
  readyStudy: (s: number) => `${s} s to study. Clocks start once both sides have moved.`,
  readyStart: "White moves first. Clocks start once both sides have moved.",
  announceMatch: (seconds: number, study: boolean) =>
    `Match found. ${study ? "Study phase" : "The game"} starts in ${seconds} second${seconds === 1 ? "" : "s"}.`,
} as const;
export function timeRow(m: QueueModel, tc: TcPreset): string {
  const pool = poolOf(m, tc);
  if (m.state === "widened" && m.widened?.merged) return `${poolLabel(pool)} · ${tc} or similar`;
  return tcLine(tc);
}
export function announcement(m: QueueModel, tc: TcPreset): string {
  const pool = poolOf(m, tc);
  switch (m.state) {
    case "initializing":
      return QUEUE_COPY.joining(pool);
    case "searching":
      return m.held ? QUEUE_COPY.heldAnnouncement(m.held.seconds) : QUEUE_COPY.finding;
    case "widened":
      if (m.held) return QUEUE_COPY.heldAnnouncement(m.held.seconds);
      return QUEUE_COPY.widenedBanner(m.widened?.range.plusMinus ?? 200, m.widened?.merged ?? false, pool);
    case "cancelling":
      return QUEUE_COPY.cancellingTitle;
    case "error":
      return errorTitle(m.error);
    case "offline":
      return QUEUE_COPY.offlineTitle;
    case "timeout":
      return QUEUE_COPY.timeoutTitle;
    case "creating":
      return QUEUE_COPY.creatingTitle;
    case "matched":
      return m.match ? QUEUE_COPY.announceMatch(Math.ceil(countdownTotalMs(m.match) / 1000), (m.join?.studySeconds ?? 0) > 0) : "";
  }
}
export function errorTitle(err: QueueError | null): string {
  switch (err?.kind) {
    case "in_game":
      return QUEUE_COPY.inGameTitle;
    case "moved":
      return QUEUE_COPY.movedTitle;
    case "bot_failed":
      return QUEUE_COPY.botFailedTitle;
    default:
      return QUEUE_COPY.errorTitle;
  }
}
export type FallbackTarget = { bot: FallbackBot } & ({ kind: "create"; body: GameCreateInput } | { kind: "navigate"; href: string });
export function fallbackTarget(input: { params: QueueParams; rating: number; legendSlug: string | null; random?: () => number }): FallbackTarget {
  const random = input.random ?? Math.random;
  const bot = fallbackBot({ rating: input.rating, color: wireColor(input.params.color), preset: input.params.tc, legendSlug: input.legendSlug, random });
  const tc = presetSeconds(input.params.tc);
  if (bot.start.kind === "legend") {
    const target = legendPlayTarget(bot.start.slug, { color: bot.color, tc, from: "queue", botElo: bot.botElo }, random);
    return target.kind === "navigate" ? { bot, kind: "navigate", href: target.href } : { bot, kind: "create", body: target.body };
  }
  return { bot, kind: "create", body: { mode: "BOT", start: { kind: "initial" }, color: bot.color, tc, botElo: bot.botElo, reason: "new" } };
}
export type DemoInput = {
  state: QueueState;
  variant?: (typeof QUEUE_ERROR_VARIANTS)[number] | null;
  ack: QueueJoinOk;
  status?: { range: QueueRange; merged: boolean };
  matched?: QueueMatchedEvent;
  now: number;
  searchedMs?: number;
};
export function demoModel(input: DemoInput): QueueModel {
  const { ack, now } = input;
  let m = initialModel();
  if (input.state === "initializing") return m;
  if (input.state === "offline") return queueReducer(queueReducer(m, { type: "ack_ok", ack, clientNow: now, sentAt: now - 40 }), { type: "offline" });
  if (input.state === "error") {
    if (input.variant === "moved") return queueReducer(queueReducer(m, { type: "ack_ok", ack, clientNow: now, sentAt: now - 40 }), { type: "moved" });
    if (input.variant === "in_game") return queueReducer(m, { type: "ack_error", code: "already_in_game", gameRef: input.matched?.gameRef, clientNow: now });
    if (input.variant === "rate_limited") return queueReducer(m, { type: "ack_error", code: "rate_limited", retryAfterMs: 272_000, clientNow: now });
    return queueReducer(m, { type: "ack_timeout" });
  }
  m = queueReducer(m, { type: "ack_ok", ack, clientNow: now, sentAt: now - 40 });
  if (input.state === "searching") return m;
  if (input.state === "widened" || input.state === "timeout" || input.state === "creating") {
    m = queueReducer(m, { type: "status", range: input.status?.range ?? { min: ack.range.min - 100, max: ack.range.max + 100, plusMinus: 200 }, merged: input.status?.merged ?? false });
    if (input.state === "widened") return m;
    m = queueReducer(m, { type: "timeout", searchedMs: input.searchedMs ?? 60_000 });
    if (input.state === "timeout") return m;
    return queueReducer(m, { type: "bot_start" });
  }
  if (input.state === "cancelling") return queueReducer(m, { type: "cancel" });
  if (input.state === "matched" && input.matched) return queueReducer(m, { type: "matched", event: input.matched, clientNow: now });
  return m;
}
```

### B.3 Challenge share and accept
Source: `apps/web/features/play/challenge/challenge-copy.ts:1-234`

```ts
type Dto = Pick<ChallengePublic, "creator" | "tc" | "rated" | "creatorColor" | "startFrom" | "position" | "studySeconds">;
const POOL: Record<ChallengePublic["tc"]["group"], string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid" };
export function tcTitle(tc: ChallengePublic["tc"]): string {
  return `${POOL[tc.group]} ${tc.label}`;
}
export function clockLabel(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
export function positionName(dto: Pick<Dto, "startFrom" | "position">): string | null {
  if (!dto.position) return null;
  return dto.position.name;
}
export function shareEyebrow(dto: Dto, to: string | null): string {
  const from = dto.position ? `from ${dto.position.name}` : "from the start";
  return ["Friend game", tcTitle(dto.tc), dto.rated ? "rated" : "casual", from, to ? `for @${to}` : null].filter(Boolean).join(" · ");
}
export function acceptEyebrow(dto: Dto, pairCapped = false): string {
  return `Challenge · ${tcTitle(dto.tc)} · ${dto.rated && !pairCapped ? "rated" : "casual"}`;
}
export const PAIR_CAP_NOTE = `Casual: you’ve played ${PAIR_RATED_CAP} rated games with them today.`;
export function inviteeSide(dto: Pick<Dto, "creatorColor">): "w" | "b" | null {
  if (dto.creatorColor === "white") return "b";
  if (dto.creatorColor === "black") return "w";
  return null;
}
export function creatorSideOf(dto: Pick<Dto, "creatorColor">): "w" | "b" | null {
  if (dto.creatorColor === "white") return "w";
  if (dto.creatorColor === "black") return "b";
  return null;
}
export const sideWord = (side: "w" | "b" | null): string => (side === "w" ? "White" : side === "b" ? "Black" : "Random");
export function inviteeColourLine(dto: Pick<Dto, "creatorColor">): string {
  const side = inviteeSide(dto);
  return side ? `You play ${sideWord(side)}` : "Random, decided when you accept";
}
function where(position: NonNullable<Dto["position"]>): string {
  const place = [position.event, position.year != null ? String(position.year) : null].filter(Boolean).join(" ");
  return place ? `${position.name}, ${place}` : position.name;
}
export function acceptBody(dto: Dto): string {
  const side = inviteeSide(dto);
  const colour = side ? `You play ${sideWord(side)}.` : "Your colour is decided when you accept.";
  if (!dto.position) return `From the standard start. ${colour}`;
  const study = dto.studySeconds > 0 ? ` ${dto.studySeconds} s to study before the first move.` : "";
  return `From ${where(dto.position)}. ${colour}${study}`;
}
export const challengesYou = (dto: Pick<Dto, "creator">): string => `${dto.creator.displayName} challenges you`;
export function joinPageTitle(dto: Pick<ChallengePublic, "creator" | "status">): string {
  if (dto.status === "open") return `${challengesYou(dto)} | ReplayChess`;
  if (dto.status === "expired") return "This Link Has Expired | ReplayChess";
  if (dto.status === "accepted") return "Someone Else Joined First | ReplayChess";
  return "This Game Doesn’t Exist | ReplayChess";
}
export function ratingText(card: Pick<ChallengePublic["creator"], "rating" | "provisional">): string {
  if (card.rating == null) return "";
  return `${card.rating}${card.provisional ? "?" : ""}`;
}
export const shareText = (name: string, tc: ChallengePublic["tc"]): string => `${name} challenges you to a ${tc.label} game on ReplayChess`;
export function elapsedLabel(createdAtIso: string, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - Date.parse(createdAtIso)) / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}
export function opponentHint(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let v = raw;
  try {
    v = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const m = /^@?([A-Za-z0-9_]{3,20})$/.exec(v.trim());
  return m ? m[1]! : null;
}
export const SHARE_COPY = {
  title: "Challenge a Friend",
  linkLabel: "Your Link",
  copy: "Copy Link",
  copied: "Copied",
  copiedLine: "Link copied. Send it in any chat.",
  copyFallback: "Press ⌘C to copy",
  qrCaption: "Scan to join on a phone.",
  share: "Share…",
  waitingSub: "The board opens for both of you when they join.",
  notifyMe: "Tell me when they join",
  cancel: "Cancel Challenge",
  cancelling: "Cancelling…",
  joined: "Your friend joined",
  goToBoard: "Go to the Board",
  accept: "Accept",
  expiredEyebrow: "Link expired",
  expiredBody: "Challenge links last 24 hours. Nobody used this one.",
  newLinkLong: "Create a New Link",
  cancelledEyebrow: "Cancelled",
  cancelledBody: "The link no longer works. Your friend will see “This game doesn't exist”.",
  newLink: "New Link",
  backToPlay: "Back to Play",
  errorEyebrow: "Error",
  errorBody: "Couldn't create the challenge. Nothing was sent.",
  tryAgain: "Try Again",
  friendName: "Your friend",
  notJoined: "Not joined yet",
  sendTo: (to: string) => `Send this link to @${to}`,
  declined: (name: string) => `${name} declined. The link still works for someone else.`,
} as const;
export const ACCEPT_COPY = {
  accept: "Accept Challenge",
  decline: "Decline",
  joining: "Joining…",
  stillJoining: "Still joining…",
  declined: "Challenge declined.",
  fromLabel: "From",
  timeLabel: "Time",
  colourLabel: "Colour",
  waitingForYou: "waiting for you",
  unavailableEyebrow: "Unavailable",
  unavailableTitle: "This Game Doesn't Exist",
  unavailableBody: "It may have been cancelled, or the link is mistyped.",
  expiredEyebrow: "Link expired",
  expiredTitle: "This Link Has Expired",
  expiredBody: "Challenge links last 24 hours. Ask your friend for a new one.",
  legacyBody: "This link is from an older version of ReplayChess. Ask your friend for a new one.",
  findAnother: "Find Another Game",
  startedEyebrow: "Already started",
  startedTitle: "Someone Else Joined First",
  startedBody: (name: string) => `${name}'s challenge is being played. You can watch it.`,
  watch: "Watch the Game",
  playSomeoneElse: "Play Someone Else",
  signIn: "Sign In",
  ownEyebrow: "Your own link",
  ownTitle: "Share This Link With a Friend",
  ownBody: "You created this challenge. It opens for whoever you send it to.",
  backToLink: "Back to the Link",
  signInToAccept: (name: string) => `Sign In to Accept ${name}'s Challenge`,
  startTrial: "New Here? Start a 7-Day Free Trial",
  comeBack: "You'll come straight back to this challenge.",
  inGame: "Finish your current game first.",
  creatorInGame: (name: string) => `${name} is in another game right now. Try again when it ends.`,
  returnToGame: "Return to Game",
  failed: "Couldn't accept. Try again.",
  you: "You",
  friendName: "Your friend",
  friendJoins: "joins from your link",
  opponent: "Opponent",
} as const;
export function paywallLine(reason: SubscriptionReason, name: string): string {
  return reason === "trial_available"
    ? `Start your 7-day free trial to accept ${name}'s challenge.`
    : `Your membership has ended. Renew to play ${name}.`;
}
export function cancelFailedText(kind: "offline" | "timeout" | "server" | "rate_limited" | "other" | null): string {
  switch (kind) {
    case "offline":
      return "Couldn't cancel: you're offline. The link still works; try again when you're back online.";
    case "timeout":
      return "Couldn't cancel: the server didn't answer in time. The link still works; try again.";
    case "server":
      return "Couldn't cancel: the server had a problem. The link still works; try again.";
    case "rate_limited":
      return "Couldn't cancel: too many tries. Wait a moment and try again.";
    default:
      return "Couldn't cancel. The link still works; try again.";
  }
}
```

### B.4 Shared position copy
Source: `apps/web/features/play/share/copy.ts:1-65`

```ts
export const BROWSE_POSITIONS_HREF = "/legends";
export const SHARE_COPY = {
  eyebrow: "Shared position",
  eyebrowFrom: (name: string) => `Shared position · from ${name}`,
  eyebrowPlain: "Shared position",
  anonymous: "a Replay Chess player",
  eyebrowOwner: "Shared by you",
  untitled: "A Shared Position",
  explain: "Play it out from this exact position against a friend or the engine.",
  challenge: "Challenge a Friend",
  playBot: "Play vs Bot",
  creating: "Creating game…",
  createFailed: "Couldn't create the game. Try again.",
  startTrial: "Start 7-Day Free Trial",
  signIn: "Sign In",
  signedOutLine: "Members play shared positions against a friend or the engine. Start your 7-day free trial to play this one.",
  copyLink: "Copy Link",
  linkCopied: "Link Copied",
  copiedStatus: "Link copied to the clipboard.",
  stopSharing: "Stop Sharing",
  opponent: "Opponent",
  opponentSub: "Friend or engine",
  you: "You",
  notFoundEyebrow: "Not found",
  notFoundTitle: "This Position Isn't Available",
  notFoundBody: "The link may be old, or the person who shared it removed it.",
  browse: "Browse Legend Positions",
  boardLabel: (title: string | null, subtitle: string | null, side: "w" | "b") =>
    [title, subtitle, `${side === "w" ? "White" : "Black"} to move.`].filter(Boolean).join(". ").replace(/\.\./g, "."),
} as const;
export const PAYWALL_COPY = {
  trial_available: { eyebrow: "Members only", body: "Start your 7-day free trial to play this position." },
  trial_used: { eyebrow: "Membership ended", body: "Your free trial has been used. Renew to play this position against a friend or the engine." },
  expired: { eyebrow: "Membership ended", body: "Your membership has ended. Renew to play this position against a friend or the engine." },
  payment_failed: { eyebrow: "Payment issue", body: "Your last payment didn't go through. Update your payment method to play this position." },
  paused: { eyebrow: "Membership paused", body: "Your membership is paused. Resume it to play this position against a friend or the engine." },
} as const;
export const DIALOG_COPY = {
  title: "Share This Position",
  noteLabel: "Note (optional)",
  noteHint: "Links and contact details are removed.",
  notePlaceholder: "Find what I missed",
  create: "Create Link",
  creating: "Creating link…",
  linkLabel: "Link",
  copy: "Copy Link",
  copied: "Link Copied",
  share: "Share…",
  after: "Anyone with the link can see this position. You can stop sharing it at any time.",
  liveGame: "You can share this position after the game ends.",
  illegal: "This position can't be shared.",
  dailyCap: "You've shared 20 positions today. Try again tomorrow.",
  failed: "Couldn't create the link. Try again.",
  menuItem: "Share Position",
} as const;
```

### B.4b Shared position formatters
Source: `apps/web/features/play/share/share-state.ts:28-116`

```ts
export type ShareViewState = "default" | "not_found" | "paywalled" | "signed_out" | "owner";
export function viewStateOf(viewer: Pick<ShareViewer, "access" | "owner">): ShareViewState {
  if (viewer.owner) return "owner";
  if (viewer.access === "signed_out") return "signed_out";
  if (viewer.access === "paywalled") return "paywalled";
  return "default";
}
export type ViewerFacts = {
  signedIn: boolean;
  member: boolean;
  viewerRef: string | null;
  ownerRef: string | null;
  reason: SubscriptionReason | null;
  name: string | null;
  ratingLabel: string | null;
  price: ShareViewer["price"];
};
export function ratingNumber(label: string | null): string | null {
  const m = label?.match(/(\d{3,4}\??)\s*$/);
  return m ? m[1]! : null;
}
export function shareViewerOf(f: ViewerFacts): ShareViewer {
  const access: ShareAccess = !f.signedIn ? "signed_out" : f.member ? "member" : "paywalled";
  return {
    access,
    owner: f.signedIn && f.viewerRef !== null && f.viewerRef === f.ownerRef,
    reason: access === "paywalled" ? (f.reason ?? "trial_available") : null,
    name: f.signedIn && f.name ? f.name : SHARE_COPY.you,
    rating: f.signedIn ? ratingNumber(f.ratingLabel) : null,
    price: f.price,
  };
}
export function eyebrowOf(share: Pick<SharePublic, "sharer" | "title">, owner: boolean): string {
  if (owner) return SHARE_COPY.eyebrowOwner;
  const name = share.sharer?.displayName ?? SHARE_COPY.anonymous;
  if (share.title && share.title.toLowerCase().includes(name.toLowerCase())) return SHARE_COPY.eyebrowPlain;
  return SHARE_COPY.eyebrowFrom(name);
}
export function tagsOf(share: Pick<SharePublic, "sideToMove" | "subtitle" | "themes">): string[] {
  const side = `${share.sideToMove === "w" ? "White" : "Black"} to move`;
  const tags = [side];
  const extra = (share.subtitle ?? "")
    .split(" · ")
    .map((part) => part.trim())
    .filter((part) => part && part.toLowerCase() !== side.toLowerCase())
    .join(" · ");
  if (extra) tags.push(extra);
  for (const t of share.themes) tags.push(t.replace(/[-_]+/g, " "));
  return tags.slice(0, 6);
}
export function clockLabel(tc: { initialSeconds: number; incrementSeconds: number }): string {
  const m = Math.floor(tc.initialSeconds / 60);
  const s = tc.initialSeconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
export function presetKeyOf(tc: { initialSeconds: number; incrementSeconds: number }): string {
  return `${Math.round(tc.initialSeconds / 60)}+${tc.incrementSeconds}`;
}
export function signUpHref(code: string): string {
  return paywallUrlFor("trial_available", `/s/${code}`);
}
export function signInHref(code: string): string {
  return `/sign-in?${new URLSearchParams({ redirect_url: `/s/${code}` }).toString()}`;
}
```

### B.5 Game screen copy used after the game (buttons, toasts)
Source: `apps/web/features/game/copy.ts:52-130,246-311`

```ts
export const NEW_CHALLENGE_FAILED = "Couldn’t create the challenge. Try again.";
export const BUTTONS = {
  moreBelow: "More Below",
  offerDraw: "Offer Draw",
  offerSent: "Offer Sent",
  hint: "Hint",
  undo: "Undo",
  abort: "Abort Game",
  abortShort: "Abort",
  flip: "Flip Board",
  flipShort: "Flip",
  movesLocked: "Moves Locked",
  more: "More",
  back: "Back",
  result: "Result",
  next: "Next",
  previousMove: "Previous Move",
  nextMove: "Next Move",
  moreActions: (items: readonly string[]) => `More: ${items.join(", ")}`,
  resignItem: "Resign…",
  abortItem: "Abort Game",
  sound: (on: boolean) => `Sound · ${on ? "On" : "Off"}`,
  soundItem: "Sound",
  earlierMoves: "Show Earlier Moves",
  keepPlaying: "Keep Playing",
  resign: "Resign",
  decline: "Decline",
  accept: "Accept",
  cancel: "Cancel",
  copy: "Copy",
  copied: "Copied",
  cancelChallenge: "Cancel Challenge",
  ready: "I’m Ready · Start When Both Are",
  backToLive: "Back to Live",
  reloadGame: "Reload Game",
  analyse: "Analyse Game",
  backToPlay: "Back to Play",
  newLink: "New Link",
  rematch: "Rematch",
  rematchBot: (side: Side) => `Rematch · as ${colorName(side)}`,
  newChallengeWith: (name: string) => `New Challenge with ${name}`,
  creatingChallenge: "Creating Challenge…",
  restart: "Restart",
  starting: "Starting…",
  newGame: "New Game",
  findAnotherOpponent: "Find Another Opponent",
  watchAnother: "Watch Another Game",
  backToTournament: "Back to Tournament",
  share: "Share or Download This Game",
  copyLink: "Copy Link",
  linkCopied: "Link Copied",
  downloadPgn: "Download PGN",
  moves: "Moves",
  tryAgain: "Try Again",
  useThisTab: "Use This Tab",
} as const;
export function headerRight(state: GameState, spectator: boolean): string {
  if (spectator) {
    const tc = state.tc ? state.tc.label : "untimed";
    const cls = state.timeClass === "untimed" ? "" : `${state.timeClass[0]!.toUpperCase()}${state.timeClass.slice(1)} `;
    return `Watching · ${cls}${tc}`.trim();
  }
  return state.header.right;
}
export function toastText(t: Toast, c: CopyCtx, state: GameState, absPly: number, offsetMs = 0, opts: { touch?: boolean } = {}): string {
  const p = t.params ?? {};
  switch (t.code) {
    case "illegal":
      return typeof p.text === "string" && p.text ? p.text : "That move isn’t legal. The piece went back.";
    case "rejected":
      return "Move not accepted. The board is back in sync with the server.";
    case "premove_set":
      return `Premove set: ${premoveLabel(state.fen, String(p.uci ?? ""))}. ${opts.touch ? "Tap the piece again to cancel." : "Right-click or Esc to cancel."}`;
    case "premove_cancelled":
      return "Premove cancelled.";
    case "draw_declined_self":
      return "You declined the draw.";
    case "draw_declined":
      return `${oppName(c)} declined the draw. You can offer again in ${movesWord(movesUntil(Number(p.canOfferAtPly ?? 0), absPly))}.`;
    case "draw_cooldown":
      return `You can offer again in ${movesWord(movesUntil(Number(p.canOfferAtPly ?? 0), absPly))}.`;
    case "rematch_declined":
      return `${oppName(c)} declined the rematch.`;
    case "rematch_expired":
      if (p.reason === "closed") return `The rematch window has closed. Start a new challenge with ${oppName(c)} instead.`;
      if (p.reason === "unavailable") return `${oppName(c)} has left the game, so a rematch can’t be offered. Start a new challenge instead.`;
      return p.reason === "left" ? `Rematch offer expired: ${oppName(c)} left.` : "Rematch offer expired.";
    case "rematch_accepted":
      return `${oppName(c)} accepted. Colours swapped: you play ${colorName(c.me)}.`;
    case "rematch_paywall":
      return `${oppName(c)} can’t play a rematch right now.`;
    case "opp_disconnected": {
      const secs = graceSecondsOf(typeof p.graceEndsAt === "number" ? p.graceEndsAt : null, t.at + offsetMs);
      return `${oppName(c)} disconnected. They have ${secs} seconds to reconnect.`;
    }
    case "opp_reconnected":
      return `${oppName(c)} reconnected.`;
    case "reconnected":
      return p.san ? `Back online. ${String(p.san)} was sent.` : "Back online.";
    case "outbox_full":
      return "One move is already queued.";
    case "server_error":
      return "Something went wrong on the game server.";
    case "rate_limited":
      return "Slow down a little.";
    case "draining":
      return "The server is restarting. Try again in a minute.";
    case "took_back":
      return typeof p.text === "string" && p.text ? p.text : "Took back your last move.";
    case "engine_declined_draw":
      return p.canOfferAtPly !== undefined
        ? `The engine declined the draw. You can offer again in ${movesWord(movesUntil(Number(p.canOfferAtPly), absPly))}.`
        : "The engine declined the draw.";
    case "engine_draw_offered":
      return "Draw offered. The engine is thinking it over.";
    case "pair_cap":
      return `Casual: you’ve played ${PAIR_RATED_CAP} rated games with them today.`;
    case "hint":
      return typeof p.text === "string" ? p.text : "";
    case "already_ended":
      return "This game has already ended.";
    case "study_reconnect":
      return "Reconnecting… the study timer keeps running.";
  }
}
```

### B.5b Game screen copy: waiting zone, bars, results, ended, rating line, New Game target
Source: `apps/web/features/game/copy.ts:320-653`

```ts
export const ZONE = {
  loading: "Loading game",
  waitingLabel: "Waiting for opponent",
  friendJoinedLabel: (name: string | null) => `Waiting for ${name ?? "your friend"} to connect`,
  friendJoined: (name: string | null, cancelAt: string | null) =>
    `${name ?? "Your friend"} has joined. The game starts when they connect. ${
      cancelAt ? `If they haven't connected by ${cancelAt}, it is cancelled automatically.` : "If they never do, it is cancelled automatically 30 minutes after they joined."
    }`,
  cancelFailed: "Couldn't cancel the challenge. Try again.",
  waitingBody: (study: boolean) =>
    study
      ? "Send this link. The game starts with a 30 s study phase when they join."
      : "Send this link. The game starts when they join.",
  challengeLink: "Challenge link",
  studyLabel: "Study the position",
  rematchStudyLabel: (c: CopyCtx) => `Rematch · study as ${colorName(c.me)}`,
  studyBody:
    "Moves are locked. Draw arrows with right-drag to plan. Then each side gets 30 s for a first move; clocks start once both have moved.",
  studyBodyTouch: "Moves are locked while you plan. Then each side gets 30 s for a first move; clocks start once both have moved.",
  legendStudyPlan: (touch: boolean) =>
    touch ? "Moves are locked: plan your first move." : "Moves are locked: draw arrows with right-drag to plan your first move.",
  waitingForOpp: (c: CopyCtx) => `Waiting for ${oppName(c)}…`,
  firstMoveMine: "Make your first move",
  firstMoveTheirs: (c: CopyCtx) => `${oppName(c)}’s first move`,
  abortNote: "No move by then and the game is aborted, unrated.",
  reconnecting: "Reconnecting…",
  reconnectWithin: (t: string) => `Reconnect within ${t}`,
  reconnectBody: (san: string | null, myClock: boolean) => {
    const clock = myClock ? "Your clock is running." : "";
    const queued = san ? `${san} is queued and will be sent when you’re back.` : "";
    return [clock, queued].filter(Boolean).join(" ");
  },
  restartLabel: "Server update",
  restartBody: "Back in a few seconds · clocks are paused",
  discLabel: "Opponent disconnected",
  discLine: (c: CopyCtx, t: string) => `${oppName(c)} has ${t} to return`,
  discBody: (oppToMove: boolean) =>
    oppToMove
      ? "If they don’t come back in time, you win. Their clock keeps running."
      : "Your clock is running. If they don’t come back, you win.",
  errorLabel: "Server error",
  errorTitle: "Lost sync with the game server",
  errorBody: "Your last move is safe. Reload to fetch the current position.",
  endedTitle: "This game has already ended",
  watching: (n: number) => `${n} watching`,
  spectBody: "Moves only · sound quiet",
  viewing: (label: string) => `Viewing ${label} · clock running`,
  engineError: "The engine couldn’t start on this device. This browser may block WebAssembly.",
  engineLoading: (percent: number | null) => (percent === null ? "Loading the engine…" : `Loading the engine… ${percent}%`),
  otherTab: "This game is open in another tab",
  lockedAttempt: "Moves are locked during the study phase",
} as const;
export const BARS = {
  drawOffer: (c: CopyCtx) => ({ who: oppName(c), rest: " offers a draw" }),
  rematchIn: (c: CopyCtx) => ({ who: oppName(c), rest: ` wants a rematch · you’d play ${colorName(other(c.me))}` }),
  rematchOut: (c: CopyCtx) => `Rematch offered · colours swap, you’ll play ${colorName(other(c.me))}`,
};
export function resignBody(c: CopyCtx, stakes?: GameStakes | null): string {
  if (c.bot) return "Resign this game? The engine wins.";
  if (stakes === undefined) return `Resign this game? ${oppName(c)} wins.`;
  if (stakes === null) return `Resign this game? This game isn’t rated. ${REVIEW_STILL}`;
  const points = Math.abs(stakes.loss);
  if (points === 0) return `Resign this game? ${oppName(c)} wins and your rating stays the same. ${REVIEW_STILL}`;
  return `Resign this game? ${oppName(c)} wins and you lose about ${points} rating ${points === 1 ? "point" : "points"}. ${REVIEW_STILL}`;
}
const REVIEW_STILL = "The coach will still review it.";
export const RESIGN_TITLE = "Resign this game?";
export const REMATCH_CLOSED = {
  window: "The rematch window has closed",
  left: (name: string) => `${name} has left the game`,
} as const;
export const KIND_LABEL: Record<ResultView["kind"], string> = {
  win: "Victory",
  loss: "Defeat",
  draw: "Draw",
  neutral: "Result",
};
export interface ResultCopy {
  kindLabel: string;
  title: string;
  method: string;
}
function flaggedSide(state: GameState): Side {
  const { w, b } = state.clocks;
  if (w <= 0 && b > 0) return "w";
  if (b <= 0 && w > 0) return "b";
  return state.turn;
}
function lastSan(state: GameState): string {
  const moves = splitMoves(state.moves);
  if (!moves.length) return "";
  const sans = sanLine(state.startFen, moves);
  const n = state.startPly + moves.length; // absolute ply of the last move
  const no = Math.floor((n - 1) / 2) + 1;
  return `${no}${n % 2 === 1 ? "." : "…"}${sans[sans.length - 1] ?? ""}`;
}
export function resultCopy(r: ResultView, c: CopyCtx, state: GameState): ResultCopy {
  const move = r.beforeFirstMove ? "before the first move" : `move ${r.moveNo}`;
  const opp = oppName(c);
  if (r.spectator) {
    const vs = `${c.names.w} vs ${c.names.b}`;
    const last = lastSan(state);
    const method = last ? `${vs} · ${last}` : vs;
    return { kindLabel: "Spectating · result", title: spectatorTitle(r, c), method };
  }
  const kindLabel = KIND_LABEL[r.kind];
  const won = r.kind === "win";
  switch (r.method) {
    case "checkmate":
      return { kindLabel, title: won ? "You won by checkmate" : `${opp} won by checkmate`, method: `Checkmate · ${move}` };
    case "resignation":
      return { kindLabel, title: won ? `${opp} resigned` : "You resigned", method: `Resignation · ${move}` };
    case "timeout":
      return won
        ? { kindLabel, title: "You won on time", method: `${opp} ran out of time · ${move}` }
        : { kindLabel, title: "You lost on time", method: `Your clock ran out · ${move}` };
    case "timeout_vs_insufficient":
      return {
        kindLabel,
        title: "Draw · timeout vs insufficient material",
        method: flaggedSide(state) === c.me ? `Your clock ran out · ${move}` : `${opp} ran out of time · ${move}`,
      };
    case "stalemate":
      return { kindLabel, title: "Draw by stalemate", method: `Stalemate · ${move}` };
    case "threefold":
      return { kindLabel, title: "Draw by repetition", method: `Threefold repetition · ${move}` };
    case "fifty_move":
      return { kindLabel, title: "Draw by 50-move rule", method: `50 moves without a capture or pawn move · ${move}` };
    case "insufficient_material":
      return { kindLabel, title: "Draw · insufficient material", method: `${describeMaterial(state.fen)} · ${move}` };
    case "agreement":
      return { kindLabel, title: "Draw agreed", method: `Draw by agreement · ${move}` };
    case "abandoned":
      return won
        ? { kindLabel, title: `You won · ${opp} left the game`, method: "Opponent did not reconnect within 30 s" }
        : { kindLabel, title: "You left the game", method: "You did not reconnect within 30 s" };
    case "aborted": {
      if (r.abortedBy === "stale") return staleCancelCopy(c, state);
      const why =
        r.abortedBy === "you"
          ? "You aborted the game"
          : r.abortedBy === "opponent"
            ? `Aborted by ${opp}`
            : r.abortedBy === "no_show"
              ? "Opponent didn't join"
              : "No first move within 30 s";
      return { kindLabel, title: "Game aborted", method: `${why} · not rated` };
    }
  }
}
export function isStaleFriendCancel(r: Pick<ResultView, "method" | "abortedBy" | "spectator">, state: Pick<GameState, "mode">): boolean {
  return r.method === "aborted" && r.abortedBy === "stale" && state.mode === "FRIEND" && !r.spectator;
}
export function staleCancelCopy(c: CopyCtx, state: GameState): ResultCopy {
  const opp = oppName(c);
  if (state.mode !== "FRIEND") return { kindLabel: "Cancelled", title: "Game cancelled", method: "The game never started · not rated" };
  const friend = state.friendSide;
  const method =
    friend === undefined
      ? "Your friend joined but never connected, so it was cancelled after 30 minutes · not rated"
      : friend === c.me
        ? "You joined but never connected, so it was cancelled after 30 minutes · not rated"
        : `${opp} joined but never connected, so it was cancelled after 30 minutes · not rated`;
  return { kindLabel: "Cancelled", title: "Challenge cancelled", method };
}
function spectatorTitle(r: ResultView, c: CopyCtx): string {
  const w = r.winner ? colorName(r.winner) : null;
  switch (r.method) {
    case "checkmate":
      return `${w} wins by checkmate`;
    case "resignation":
      return `${w} wins by resignation`;
    case "timeout":
      return `${w} wins on time`;
    case "abandoned":
      return `${w} wins · ${r.winner ? c.names[other(r.winner)] : ""} left`;
    case "aborted":
      return "Game aborted";
    case "timeout_vs_insufficient":
      return "Draw · timeout vs insufficient material";
    case "stalemate":
      return "Draw by stalemate";
    case "threefold":
      return "Draw by repetition";
    case "fifty_move":
      return "Draw by 50-move rule";
    case "insufficient_material":
      return "Draw · insufficient material";
    case "agreement":
      return "Draw agreed";
  }
}
export function alreadyEndedLine(r: ResultView | null, c: CopyCtx): string {
  if (!r) return "";
  const on = r.beforeFirstMove ? "before the first move" : `on move ${r.moveNo}`;
  if (r.method === "aborted") return "The game was aborted before both sides moved.";
  if (!r.winner) {
    const how: Record<string, string> = {
      stalemate: "stalemate",
      threefold: "repetition",
      fifty_move: "the 50-move rule",
      insufficient_material: "insufficient material",
      agreement: "agreement",
      timeout_vs_insufficient: "timeout vs insufficient material",
    };
    return `Drawn by ${how[r.method] ?? "agreement"} ${on}.`;
  }
  const name = c.names[r.winner];
  const how: Record<string, string> = {
    checkmate: "by checkmate",
    resignation: "by resignation",
    timeout: "on time",
    abandoned: "after the opponent left",
  };
  return `${name} won ${how[r.method] ?? ""} ${on}.`.replace(/\s+/g, " ");
}
export const CHIPS = {
  restarting: (t: string) => `Server restarting in ${t} · Games in progress will resume. Keep playing.`,
  restartingNow: "Server restarting · Games in progress will resume.",
  authRefreshing: (t: string) => `Auth… refreshing sign-in · retry in ${t}`,
  authOk: "Signed in · game continues",
  upgrade: "Update ready · installs after this game",
} as const;
export function boardLabel(c: CopyCtx): string {
  return c.spectator ? "Board. You are watching." : `Board. You are ${colorName(c.me)}.`;
}
export function plyLabel(state: GameState, absPly: number, sans: readonly string[]): string {
  const idx = absPly - state.startPly - 1;
  const san = sans[idx];
  if (!san) return "start";
  const no = Math.floor((absPly - 1) / 2) + 1;
  return `${no}${absPly % 2 === 1 ? "." : "…"}${san}`;
}
const POOL_LABEL: Record<RatingChange["pool"], string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid" };
export function ratingValue(rating: number, provisional = false): string {
  return `${Math.round(rating)}${provisional ? "?" : ""}`;
}
export function ratingDeltaText(delta: number): string {
  if (delta > 0) return `(+${delta})`;
  if (delta < 0) return `(−${Math.abs(delta)})`;
  return "(0)";
}
export function ratingChangeLine(r: RatingChange): string {
  return `${POOL_LABEL[r.pool]} ${r.before} → ${ratingValue(r.after, r.provisional)} ${ratingDeltaText(r.delta)}`;
}
const HUB_TIME_CONTROLS: ReadonlySet<string> = new Set(["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"]);
export function hubTimeControl(tc: GameState["tc"]): string | null {
  if (!tc) return null;
  const label = `${tc.initialMs / 60_000}+${tc.incrementMs / 1_000}`;
  return HUB_TIME_CONTROLS.has(label) ? label : null;
}
export function newGameHref(state: Pick<GameState, "ref" | "mode" | "tc" | "position">, playHubV3: boolean): string {
  if (!playHubV3) return `/play?again=${state.ref}`;
  if (state.mode === "ONLINE") {
    const tc = hubTimeControl(state.tc);
    const pos = state.position ? "legend" : "start";
    if (!tc) return `/play?${new URLSearchParams({ tab: "online", pos, src: "game_over" }).toString()}`;
    return `/play/online?${new URLSearchParams({ tc, pos, color: "random" }).toString()}`;
  }
  if (state.mode === "FRIEND") return "/play?tab=friend&src=game_over";
  if (state.mode === "BOT") return state.position?.legendSide ? "/play?tab=legend&src=game_over" : "/play?tab=bot&src=game_over";
  return "/play?src=game_over";
}
```

### B.6 New challenge after a game
Source: `apps/web/features/game/rechallenge.ts:1-61`

```ts
export function rematchWindowOpen(state: Pick<GameState, "phase" | "result">, serverNow: number): boolean {
  if (state.phase !== "ended") return false;
  const at = state.result?.endedAt;
  if (at === undefined) return false;
  return serverNow - at < REMATCH_WINDOW_MS;
}
export function rematchWindowEndsAt(state: Pick<GameState, "phase" | "result">): number | null {
  const at = state.phase === "ended" ? state.result?.endedAt : undefined;
  return at === undefined ? null : at + REMATCH_WINDOW_MS;
}
export type Rechallenge =
  | { kind: "create"; body: ChallengeCreateInput }
  | { kind: "hub"; href: string };
export function rechallengeOf(
  state: Pick<GameState, "mode" | "you" | "tc" | "rated" | "startFen" | "position" | "result"> & { ref?: string },
  positionSlug: string | null,
  opts: { cancelled?: boolean } = {},
): Rechallenge | null {
  if (state.mode !== "FRIEND" && state.mode !== "ONLINE") return null;
  if (state.you.role !== "player" || !state.you.color) return null;
  if (state.result?.method === "aborted" && !opts.cancelled) return null;
  const mine = state.you.color === "w" ? "white" : "black";
  const color = opts.cancelled ? mine : state.you.color === "w" ? "black" : "white";
  const tc = state.tc ? presetOf({ initialSeconds: Math.round(state.tc.initialMs / 1000), incrementSeconds: Math.round(state.tc.incrementMs / 1000) }) : null;
  const standard = state.startFen === INITIAL_FEN && !state.position;
  const rematchOf = state.ref && !opts.cancelled ? { rematchOf: state.ref } : {};
  if (tc && standard) return { kind: "create", body: { startFrom: "start", tc, color, rated: state.rated, ...rematchOf } };
  if (tc && positionSlug) return { kind: "create", body: { startFrom: "legend", positionSlug, tc, color, rated: state.rated, ...rematchOf } };
  const q = new URLSearchParams({ tab: "friend" });
  if (tc) q.set("tc", tc);
  q.set("color", color);
  q.set("rated", state.rated ? "1" : "0");
  return { kind: "hub", href: `/play?${q.toString()}` };
}
```

### B.7 Tournaments
Source: `apps/web/features/tournaments/copy.ts:1-426`

```ts
const MONTHLY = formatPrice(BILLING_PLANS.monthly.priceCents);
export const TOURNAMENT_BUTTONS = {
  findMatch: "Find Match",
  cancelSearch: "Cancel",
  enterArena: "Enter Arena",
  backToArena: "Back to Arena",
  goToGame: "Go to Game",
  returnToGame: "Return to Game",
  joinTournament: "Join Tournament",
  joinArena: "Join the Arena",
  join: "Join",
  openLobby: "Open Lobby",
  seeResults: "See Results",
  seePastResults: "See Past Results",
  startNow: "Start Now",
  leave: "Leave",
  leaveArena: "Leave Arena",
  watch: "Watch",
  watchTopBoard: "Watch the Top Board",
  watchThisGame: "Watch This Game",
  copy: "Copy",
  copied: "Copied",
  tryAgain: "Try Again",
  reload: "Reload",
  reviewMyGames: "Review My Games",
  nextTournament: "Next Tournament",
  findNextTournament: "Find the Next Tournament",
  browseTournaments: "Browse Tournaments",
  findAnother: "Find Another",
  goToLobby: "Go to the Lobby",
  goToArena: "Go to the Arena",
  allTournaments: "All Tournaments",
  haveInvite: "Have an Invite Link?",
  joinWithInvite: "Join With an Invite Link",
  openInvite: "Open Invite",
  signInToJoin: "Sign In to Join",
  renewToJoin: `Renew to Join · ${MONTHLY} a Month`,
  renewAndJoin: `Renew and Join · ${MONTHLY} a Month`,
  trialAndJoin: `Start ${TRIAL_DAYS}-Day Free Trial and Join`,
  joining: "Joining…",
  standings: "Standings",
  topBoard: "Top Board",
  yourGames: "Your Games",
  back: "Back",
  showMore: "Show More",
} as const;
export type TournamentButton = keyof typeof TOURNAMENT_BUTTONS;
export const TOURNAMENT_HEADINGS = {
  play: "Play",
  tournaments: "Tournaments",
  listLabel: "Tournaments",
  tabsLabel: "Tournament status",
  selected: "Selected tournament",
  invite: "Tournament invite",
  joinTitle: "Join the tournament",
  notFoundTitle: "Tournament not found",
  lobby: "Tournament lobby",
  startsIn: "Starts in",
  format: "Format",
  clock: "Clock",
  scoring: "Scoring",
  inviteLink: "Invite link",
  round1: "Round 1 position",
  players: "Players",
  podium: "Podium",
  yourResult: "Your result",
  yourGames: "Your games",
  pairing: "Pairing",
  pairingDetails: "Pairing details",
  nextPairing: "Your next pairing",
  yourGame: "Your game",
  spectating: "Spectating",
  endsIn: "Ends in",
  endsInLast: "Ends in · last games",
  view: "View",
  resultsView: "Results view",
  live: "LIVE",
  final: "FINAL",
  you: "(you)",
  pickTournament: "Pick a tournament to see its position and rules.",
  invitePaste: "Join with an invite link",
  invitePasteField: "Paste the link or code",
  invitePasteHint: "A full link, a /t/…/join link, or the 8-character code.",
  invitePasteError: "That isn't an invite link or code. Codes are 8 letters and digits.",
} as const;
export const TAB_LABEL = { live: "Live", upcoming: "Upcoming", finished: "Finished" } as const;
export const PHASE_PILL = {
  upcoming: { text: "UPCOMING", tone: "neutral" },
  lobby: { text: "LOBBY", tone: "warn" },
  live: { text: "LIVE", tone: "good" },
  finishing: { text: "LIVE", tone: "good" },
  finished: { text: "FINISHED", tone: "neutral" },
  cancelled: { text: "CANCELLED", tone: "bad" },
} as const;
export const EMPTY_TAB = {
  live: "No tournaments right now",
  upcoming: "Nothing scheduled yet",
  finished: "No finished tournaments",
} as const;
export const EMPTY_TAB_BODY = "New arenas open most evenings.";
export const TOURNAMENT_COPY = {
  listError: "Failed to fetch tournaments. Check your connection and try again.",
  freeGate: "Your membership has ended. Your free trial has been used, so renew to join; watching and results stay open.",
  rules: [
    "Win 2 points, draw 1. Two wins in a row double the next.",
    "Pairing is automatic; leave any time between games.",
    "Every game gets a coach review.",
  ],
  youreIn: "YOU’RE IN",
  invitedBy: (name: string) => `You’re invited by ${name}`,
  startingSoon: "Starting soon. Join now and you go straight to the lobby.",
  joined: "You’re in. We will notify you five minutes before the start.",
  closed: (minutesAgo: number) =>
    minutesAgo <= 0 ? "Registration Closed. The arena has started." : `Registration Closed. The arena started ${minutesAgo} ${minutesAgo === 1 ? "minute" : "minutes"} ago.`,
  closedLate: "Registration Closed. Late entries are over.",
  full: (cap: number) => `Tournament Full. All ${cap} places are taken.`,
  paywalled: "Your membership has ended. Your free trial has been used, so renew and you come back to this invite after checkout.",
  joinError: "Couldn’t join. Your place is not reserved yet; try again.",
  joinPaused: "Joining is paused for maintenance.",
  notFoundTitle: "This invite doesn’t lead anywhere",
  notFoundBody: (inviter: string | null) =>
    inviter
      ? `The tournament may have been cancelled, or the link was cut short. Ask ${inviter} for a fresh one.`
      : "The tournament may have been cancelled, or the link was cut short. Ask the person who sent it for a fresh one.",
  started: "Started",
  startingSoonLive: "Starting soon",
  notJoinedFooter: "You haven’t joined yet",
  hosting: "You are hosting. Start now to begin early, or let the clock run.",
  startedLobby: "Started · round 1 is pairing now",
  delayed: (time: string) => `Not enough players yet. We moved the start to ${time}.`,
  joinedToast: (name: string) => `You’re in the ${name}`,
  joinedLive: (name: string) => `${name} joined`,
  studyLine: "You get 30 seconds to study before the first move.",
  startsOn: (label: string) => `Starts ${label}`,
  scoringLine: (win: number, draw: number) => `Win ${win} · draw ${draw}`,
  leftToast: "You left the tournament",
  startingToast: "Starting the arena…",
  copiedToast: "Invite link copied",
  cancelledToast: "This tournament was cancelled: not enough players joined.",
  cancelledAdminToast: "This tournament was cancelled.",
  cancelledNotice: "This tournament was cancelled. Pick another one below.",
  notHostToast: "Only the host can start this tournament.",
  notEnoughToast: "At least 2 players must join before you start.",
  alreadyStartedToast: "The arena has started. You can stop searching, but your score stays.",
  joinFailedToast: "Failed to join the tournament",
  justJoined: "JUST JOINED",
  tagHost: "HOST",
  tagYou: "YOU",
  searching: (rating: number | null, elapsed: string) =>
    rating ? `Finding an opponent near ${rating} · ${elapsed}` : `Finding an opponent · ${elapsed}`,
  searchingSlow: "Few players are searching. Keep waiting or come back later.",
  reconnectingSearch: "Reconnecting… your search resumes",
  matchedVs: (name: string) => `vs ${name}`,
  matchedLine: (color: "w" | "b", countdown: string) => `You play ${color === "w" ? "White" : "Black"} · study starts in ${countdown}`,
  matchedToast: "Your tournament game is ready",
  inGameTitle: (name: string) => `You’re playing ${name}`,
  inGameLine: (move: number | null, clock: string | null) =>
    [move ? `Move ${move}` : null, clock ? `your clock ${clock}` : null, "it keeps running"].filter(Boolean).join(" · "),
  maintenance: "Arena pairing is paused for maintenance. Games in progress continue.",
  findRateLimited: "You searched a moment ago. Try again in a few seconds.",
  findNotConnected: "Reconnecting to the arena. Try Find Match again in a moment.",
  findInGame: "You have a game in progress. Finish it first.",
  findFailed: "Couldn’t start the search. Try again.",
  endingSoon: "Under 2 minutes left. Games that start now still count; the arena closes when they finish.",
  arenaClosed: "Arena closed. Games in progress still count.",
  watchingLate: (until: string) => `You’re watching. Late entries are open until ${until}.`,
  watchingClosed: "You’re watching. Registration is closed.",
  reconnecting: "Reconnecting to the arena",
  needsConnection: "Needs a connection",
  signInToFollow: "Sign in to follow the arena live",
  noTopGame: "No games in play right now. The top board shows the highest-ranked game.",
  standingsRefreshFailed: "Couldn’t refresh standings",
  arenaFinished: "The arena has finished. See the results.",
  fireTitle: "Two wins in a row: the next win counts double",
  fireBadge: "2×",
  streakOnFire: (name: string) => `${name} is on a streak: a win here counts double.`,
  searchEnded: {
    ended: (score: number | null) => (score === null ? "The arena has closed." : `The arena has closed. Your final score: ${score}.`),
    moved: "You started a quick-match search, so this search stopped.",
    removed: "You can’t search in this arena right now.",
  },
  noGames: "You joined but didn’t play a game, so there is nothing to review.",
  pendingCoach: "Coach notes arrive when your reviews finish.",
  tieBreak: "Ties are broken by fewer games played, then by who joined first.",
} as const;
export function streakLine(streak: number, fire: boolean): string {
  if (fire || streak >= 2) return "You’re on a streak: your next win counts double.";
  if (streak === 1) return "Win 2, draw 1. You’re on a win, so another makes it 2× next game.";
  return "Win 2, draw 1. Two wins in a row double the next.";
}
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}
export function mmss(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
export function startsInLabel(ms: number): string {
  if (ms <= 0) return TOURNAMENT_COPY.started;
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  if (h > 0) return `${h}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return mmss(s * 1000);
}
export function placesLine(players: number, cap: number | null): string {
  if (cap === null) return `${players} ${players === 1 ? "player" : "players"}`;
  const left = Math.max(0, cap - players);
  return `${players} of ${cap} players · ${left === 0 ? "no places left" : `${left} ${left === 1 ? "place" : "places"} left`}`;
}
export function seedLine(seed: number | null, of: number): string {
  return seed ? `You’re in · seed ${seed} of ${of}` : "You’re in";
}
export function arenaMeLine(rank: number | null, score: number, games: number): string {
  const parts = [rank ? `YOU: ${ordinal(rank).toUpperCase()}` : "YOU:", `${score} PTS`, `${games} ${games === 1 ? "GAME" : "GAMES"}`];
  return rank ? parts.join(" · ") : `${parts[0]} ${parts.slice(1).join(" · ")}`;
}
export function spectatorLine(players: number, liveGames: number): string {
  return `${players} ${players === 1 ? "PLAYER" : "PLAYERS"} · ${liveGames} ${liveGames === 1 ? "GAME" : "GAMES"} LIVE`;
}
export function rankAnnouncement(rank: number | null): string {
  return rank ? `Your rank: ${ordinal(rank)}` : "";
}
export function resultHeadline(rank: number | null, of: number): string {
  return rank ? `${ordinal(rank)} of ${of}` : `${of} players`;
}
export function resultStatsLine(r: { score: number; games: number; w: number; d: number; l: number; ratingDelta: number | null }, pool: string): string {
  const parts = [`${r.score} PTS`, `${r.games} ${r.games === 1 ? "GAME" : "GAMES"}`, `${r.w}W ${r.d}D ${r.l}L`];
  if (r.ratingDelta !== null) parts.push(`${pool.toUpperCase()} ${r.ratingDelta >= 0 ? "+" : "−"}${Math.abs(r.ratingDelta)}`);
  return parts.join(" · ");
}
export function bestGameLine(best: { headline: string; opponent: string } | null, moments: number | null, games: number): string {
  const parts: string[] = [];
  if (best) parts.push(`Your best game: ${best.headline} against ${best.opponent}.`);
  if (moments !== null) {
    const count = moments === 0 ? "no moments" : `${moments} ${moments === 1 ? "moment" : "moments"}`;
    parts.push(`The coach flagged ${count} across your ${games === 1 ? "game" : `${games} games`}.`);
  }
  return parts.join(" ");
}
export function pointsLabel(points: number): string {
  return points > 0 ? `+${points}` : "0";
}
export function podiumLabel(rank: number, name: string, score: number): string {
  return `${ordinal(rank)}, ${name}, ${score} ${score === 1 ? "point" : "points"}`;
}
export function topBoardLabel(white: string, black: string, moveNo: number, lastMove: readonly [string, string] | null): string {
  const last = lastMove ? `, last move ${lastMove[0]} to ${lastMove[1]}` : "";
  return `Top board, ${white} against ${black}, move ${moveNo}${last}`;
}
export function positionLabel(label: string, sideToMove: "w" | "b"): string {
  return `${label}. ${sideToMove === "w" ? "White" : "Black"} to move.`;
}
export function positionCaption(label: string, sideToMove: "w" | "b"): string {
  return `${label.replace(/\bvs\b/gi, "VS").toUpperCase()} · ${sideToMove === "w" ? "WHITE" : "BLACK"} TO MOVE`;
}
export function formatLine(durationMinutes: number): string {
  return `Arena · ${durationMinutes} min`;
}
export function rowMeta(players: number, when: string): string {
  return `${players} ${players === 1 ? "PLAYER" : "PLAYERS"} · ${when.toUpperCase()}`;
}
export function placesTakenLabel(players: number, cap: number | null): string {
  return cap === null ? `${players} players` : `${players} of ${cap} places taken`;
}
export function standingsHeading(players: number, final = false): string {
  return `${final ? "Final standings" : "Standings"} · ${players} ${players === 1 ? "player" : "players"}`;
}
export function playersHeading(players: number, cap: number | null): string {
  return cap === null ? `Players · ${players}` : `Players · ${players} of ${cap}`;
}
export function liveEyebrow(clockLabel: string, slotLabel: string | null): string {
  return slotLabel ? `Live arena · ${clockLabel} · ${slotLabel}` : `Live arena · ${clockLabel}`;
}
export function resultsEyebrow(finishedLabel: string, clockLabel: string): string {
  return `Finished · ${finishedLabel} · ${clockLabel}`;
}
export function topBoardHeading(moveNo: number | null): string {
  return moveNo ? `Top board · move ${moveNo}` : "Top board";
}
export function sideDetail(name: string, rank: number | null, score: number): string {
  return [name, rank ? ordinal(rank) : null, `${score} pts`].filter(Boolean).join(" · ");
}
const DAY_MS = 86_400_000;
function parts(ms: number, timeZone: string | undefined): { day: string; date: string; month: string; hm: string; ymd: string } {
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone }).format(new Date(ms));
  return {
    day: f({ weekday: "short" }),
    date: f({ day: "numeric" }),
    month: f({ month: "short" }),
    hm: f({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    ymd: f({ year: "numeric", month: "2-digit", day: "2-digit" }),
  };
}
export function clockTime(iso: string | number, timeZone?: string): string {
  return parts(typeof iso === "number" ? iso : Date.parse(iso), timeZone).hm;
}
export function startLabel(iso: string, nowMs: number, timeZone?: string): string {
  const at = Date.parse(iso);
  const p = parts(at, timeZone);
  if (p.ymd === parts(nowMs, timeZone).ymd) return `Today ${p.hm}`;
  if (p.ymd === parts(nowMs + DAY_MS, timeZone).ymd) return `Tomorrow ${p.hm}`;
  return `${p.day} ${p.date} ${p.month} · ${p.hm}`;
}
export function dayLabel(iso: string, timeZone?: string): string {
  const p = parts(Date.parse(iso), timeZone);
  return `${p.date} ${p.month}`;
}
export function whenLabel(
  card: { phase: string; startsAt: string; endsAt: string | null; finishedAt: string | null },
  nowMs: number,
  timeZone?: string,
): string {
  switch (card.phase) {
    case "live":
    case "finishing":
      return card.endsAt ? `Live · ends ${clockTime(card.endsAt, timeZone)}` : "Live";
    case "finished":
      return `Finished ${dayLabel(card.finishedAt ?? card.endsAt ?? card.startsAt, timeZone)}`;
    case "cancelled":
      return "Cancelled";
    default:
      return startLabel(card.startsAt, nowMs, timeZone);
  }
}
```

### B.8 Tournament game strip and result line
Source: `apps/web/features/game/screen/tournament.ts:39-157`

```ts
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const last = n % 10;
  return `${n}${last === 1 ? "st" : last === 2 ? "nd" : last === 3 ? "rd" : "th"}`;
}
export function leftLabel(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
export const ARENA_COPY = {
  closed: "ARENA CLOSED",
  stillCounts: "THIS GAME STILL COUNTS",
  left: "LEFT",
  youre: "YOU’RE",
  pts: "PTS",
  players: (n: number) => `${n} ${n === 1 ? "PLAYER" : "PLAYERS"}`,
  standings: "Standings",
  standingsLabel: (name: string) => `Standings of ${name}`,
  aborted: "This game was aborted. No points either way.",
  unscored: "This game did not count for the arena.",
  scoring: "Counting the arena points…",
  earlyDraw: "early draw (before move 10)",
  streak: "2× streak",
  closedLine: "the arena has closed",
  waiting: "Waiting for the last games",
} as const;
export function arenaClock(info: Pick<ArenaInfo, "endsAt" | "arenaClosed">, now: number): { closed: boolean; leftMs: number } {
  const leftMs = Math.max(0, info.endsAt - now);
  return { closed: info.arenaClosed || leftMs <= 0, leftMs };
}
export type StripText = {
  name: string;
  parts: { text: string; phoneText: string }[];
  closed: boolean;
};
export function stripText(info: ArenaInfo, now: number): StripText {
  const clock = arenaClock(info, now);
  if (clock.closed) {
    return {
      name: info.name,
      parts: [
        { text: ARENA_COPY.closed, phoneText: ARENA_COPY.closed },
        { text: ARENA_COPY.stillCounts, phoneText: ARENA_COPY.stillCounts },
      ],
      closed: true,
    };
  }
  const left = leftLabel(clock.leftMs);
  const parts: StripText["parts"] = [{ text: `${left} ${ARENA_COPY.left}`, phoneText: left }];
  if (info.place !== null) {
    const place = ordinal(info.place).toUpperCase();
    parts.push({ text: `${ARENA_COPY.youre} ${place}`, phoneText: place });
  } else {
    parts.push({ text: ARENA_COPY.players(info.of), phoneText: ARENA_COPY.players(info.of) });
  }
  if (info.points !== null) parts.push({ text: `${info.points} ${ARENA_COPY.pts}`, phoneText: `${info.points} ${ARENA_COPY.pts}` });
  return { name: info.name, parts, closed: false };
}
export type ArenaResult = {
  points: number;
  fire: boolean;
  place: number | null;
  of: number;
  endsAt: number;
  arenaClosed: boolean;
};
export function resultOfEvent(block: GameResultTournament, side: "w" | "b" | null): ArenaResult | null {
  if (!side) return null;
  const s = block.sides[side];
  return { points: s.points, fire: s.fire, place: s.rank, of: block.of, endsAt: block.endsAt, arenaClosed: block.arenaClosed };
}
export function resultOfSnapshot(info: ArenaInfo): ArenaResult | null {
  if (info.points === null) return null;
  return { points: info.points, fire: info.fire, place: info.place, of: info.of, endsAt: info.endsAt, arenaClosed: info.arenaClosed };
}
export function resultLine(r: ArenaResult, kind: "win" | "loss" | "draw" | "neutral", now: number): string {
  const parts = [r.points > 0 ? `+${r.points} ${r.points === 1 ? "point" : "points"}` : "0 points"];
  if (r.fire && r.points > 0) parts.push(ARENA_COPY.streak);
  if (kind === "draw" && r.points === 0) parts.push(ARENA_COPY.earlyDraw);
  if (r.place !== null) parts.push(`${ordinal(r.place)} of ${r.of}`);
  const clock = arenaClock(r, now);
  parts.push(clock.closed ? ARENA_COPY.closedLine : `${leftLabel(clock.leftMs)} left in the arena`);
  return parts.join(" · ");
}
```

### B.9 Legend practice teaser
Source: `apps/web/features/legend-practice/teaser-copy.ts:1-55`

```ts
export const SAVED_OFFLINE_TEXT = "Saved offline · the coach will review it when you're back online";
export const NO_MOVE_TEXT = "You didn't play a move this time.";
export const TOO_SHORT_BODY = "Too short to review. Play a few more moves and the coach grades every one of them.";
export const ENDED_EARLY_HEAD = "The game ended before the coach had anything to grade.";
type Reveal = Pick<LegendCompleteExtra, "teaserKey" | "legendMoveSan" | "userFirstSan">;
export function teaserHead(extra: Reveal, heroName: string): string {
  switch (extra.teaserKey) {
    case "found":
      return `You found ${extra.legendMoveSan ?? "the move"}, the move ${heroName} played.`;
    case "different":
      return extra.userFirstSan && extra.legendMoveSan
        ? `You played ${extra.userFirstSan}. ${heroName} played ${extra.legendMoveSan} here.`
        : `${heroName} played ${extra.legendMoveSan ?? "a different move"} here.`;
    case "other_side":
      return "You played the other side this time.";
    case "graded":
      return "The coach has graded every move of this game.";
  }
}
export function teaserBody(memberMoves: number): string {
  const graded = memberMoves === 1 ? "your move" : memberMoves === 0 ? "the game" : `all ${memberMoves} of your moves`;
  return `The full review grades ${graded}, marks the key moments and shows what to play instead.`;
}
export function teaserCopy(i: { reveal: Reveal | null; memberMoves: number; plies: number; heroName: string; online: boolean }): { head: string | null; body: string } {
  const tooShort = i.plies < ANALYSIS_MIN_PLIES;
  const body = tooShort ? TOO_SHORT_BODY : teaserBody(i.memberMoves);
  if (!i.reveal) return { head: i.online ? null : SAVED_OFFLINE_TEXT, body };
  if (i.memberMoves === 0) {
    const legendMove = i.reveal.teaserKey !== "other_side" ? i.reveal.legendMoveSan : null;
    return { head: legendMove ? `You didn't play a move. ${i.heroName} played ${legendMove} here.` : NO_MOVE_TEXT, body };
  }
  if (i.reveal.teaserKey === "graded" && tooShort) return { head: ENDED_EARLY_HEAD, body };
  return { head: teaserHead(i.reveal, i.heroName), body };
}
```

### B.10 Game-over review button and accuracy
Source: `apps/web/features/review/game-over/model.ts:20-215`

```ts
export type AnalysisStatus = ReviewStatusDTO["analysis"]["status"];
export const GAME_OVER_MIN_PLIES = ANALYSIS_MIN_PLIES;
export const GAME_OVER_FRESH_MS = 60_000;
export const GAME_OVER_COPY = {
  coachCta: "See What the Coach Thinks",
  reviewCta: "See Your Review",
  openReview: "Open Review",
  analysing: (pct: number) => `Analysing · ${pct}%`,
  paused: "Review paused · retrying",
  pausedTerminal: "Review paused",
  legendLabel: "Legend comparison",
  compareWith: (name: string) => `Compare with ${name}`,
  replayFrom: (move: number) => `Replay from Move ${move}`,
  coachMarker: "C",
  progressLabel: "Analysing your game",
  ready: "Analysis ready",
} as const;
export function primaryLabel(kind: "coach" | "open", coachOn: boolean): string {
  if (kind !== "coach") return GAME_OVER_COPY.openReview;
  return coachOn ? GAME_OVER_COPY.coachCta : GAME_OVER_COPY.reviewCta;
}
export type ReviewSeed = {
  status: AnalysisStatus;
  etaSec?: number | null;
  comparison?: LegendSummaryDTO | null;
};
export function statusFromSeed(prev: ReviewStatusDTO | undefined, seed: ReviewSeed, totalPlies: number): ReviewStatusDTO | null {
  if (prev && prev.analysis.status !== "none") {
    if (seed.comparison && !prev.comparison) return { ...prev, comparison: seed.comparison };
    return null;
  }
  if (seed.status === "none" && prev) return seed.comparison && !prev.comparison ? { ...prev, comparison: seed.comparison } : null;
  const live = seed.status === "queued" || seed.status === "running";
  return {
    v: 1,
    analysis: {
      status: seed.status,
      gradedPlies: 0,
      totalPlies: Math.max(0, totalPlies, prev?.analysis.totalPlies ?? 0),
      failedAtPly: null,
      retryable: false,
      retryAt: null,
      code: null,
      etaSec: live ? (seed.etaSec ?? null) : null,
    },
    review: { ready: false, accuracy: null, momentsCount: 0, isClean: false, coachLine: null },
    comparison: seed.comparison !== undefined ? seed.comparison : (prev?.comparison ?? null),
    bank: null,
  };
}
export function playedPlies(resultPly: number, startPly: number): number {
  return Math.max(0, resultPly - Math.max(0, startPly));
}
export type GameOverInput = {
  status: ReviewStatusDTO | undefined;
  plies: number;
  fresh: boolean;
};
export type AccuracySlot =
  | { kind: "analysing"; label: string; pct: number }
  | { kind: "done"; label: string }
  | { kind: "paused"; label: string };
export type PrimarySlot =
  | { kind: "analysing"; pct: number }
  | { kind: "coach" }
  | { kind: "open" };
export interface GameOverModel {
  status: AnalysisStatus;
  primary: PrimarySlot | null;
  accuracy: AccuracySlot | null;
  coachLine: string | null;
  legend: LegendSummaryDTO | null;
}
export function gradedPct(graded: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(99, Math.floor((graded * 100) / total)));
}
export function accuracyHeadline(accuracy: number | null, moments: number, isClean: boolean): string {
  const tail = isClean || moments === 0 ? "Clean game" : `${moments} ${moments === 1 ? "moment" : "moments"} to learn from`;
  return accuracy === null ? tail : `Accuracy ${accuracy} · ${tail}`;
}
export function gameOverModel(input: GameOverInput): GameOverModel {
  const s = input.status;
  const long = input.plies >= GAME_OVER_MIN_PLIES;
  const legend = s?.comparison ?? null;
  const status: AnalysisStatus = s?.analysis.status ?? "none";
  const analysing = (pct: number, line: string): Pick<GameOverModel, "primary" | "accuracy"> => ({
    primary: { kind: "analysing", pct },
    accuracy: { kind: "analysing", label: line, pct },
  });
  switch (status) {
    case "queued": {
      const a = s!.analysis;
      return { status, ...analysing(0, queuedLine(a.etaSec)), coachLine: null, legend };
    }
    case "running": {
      const a = s!.analysis;
      const pct = gradedPct(a.gradedPlies, a.totalPlies);
      const { movesDone, movesTotal } = movesProgress(a.gradedPlies, a.totalPlies);
      return { status, ...analysing(pct, runningLine(movesDone, movesTotal)), coachLine: null, legend };
    }
    case "done": {
      const r = s!.review;
      return {
        status,
        primary: { kind: "coach" },
        accuracy: { kind: "done", label: accuracyHeadline(r.accuracy, r.momentsCount, r.isClean) },
        coachLine: r.coachLine ? r.coachLine.slice(0, 160) : null,
        legend,
      };
    }
    case "failed": {
      const retryable = s!.analysis.retryable;
      return {
        status,
        primary: { kind: "open" },
        accuracy: { kind: "paused", label: retryable ? GAME_OVER_COPY.paused : GAME_OVER_COPY.pausedTerminal },
        coachLine: null,
        legend,
      };
    }
    case "skipped":
      return { status, primary: null, accuracy: null, coachLine: null, legend };
    case "none":
      if (!long) return { status, primary: null, accuracy: null, coachLine: null, legend };
      if (input.fresh) return { status, ...analysing(0, queuedLine(null)), coachLine: null, legend };
      return { status, primary: { kind: "open" }, accuracy: null, coachLine: null, legend };
  }
}
export type EndedReviewLink =
  | { kind: "analysed"; label: string }
  | { kind: "analysing"; label: string; pct: number }
  | { kind: "open"; label: string }
  | { kind: "too_short"; label: string };
export const ENDED_REVIEW_COPY = {
  tooShort: "Too short to review.",
  analysing: (pct: number) => `Open Review · analysing ${pct}%`,
} as const;
export function endedReviewLink(status: ReviewStatusDTO | undefined, plies: number, coachOn: boolean): EndedReviewLink {
  const s = status?.analysis.status ?? "none";
  if (plies < GAME_OVER_MIN_PLIES || s === "skipped") return { kind: "too_short", label: ENDED_REVIEW_COPY.tooShort };
  if (s === "done") return { kind: "analysed", label: primaryLabel("coach", coachOn) };
  if (s === "queued") return { kind: "analysing", label: ENDED_REVIEW_COPY.analysing(0), pct: 0 };
  if (s === "running") {
    const pct = gradedPct(status!.analysis.gradedPlies, status!.analysis.totalPlies);
    return { kind: "analysing", label: ENDED_REVIEW_COPY.analysing(pct), pct };
```

### B.11 Tournament invite parser
Source: `apps/web/features/tournaments/derive.ts:195-232`

```ts
export const LIST_VIEW_STATES = ["default", "loading", "empty", "error", "free", "trial", "signed_out"] as const;
export type ListViewState = (typeof LIST_VIEW_STATES)[number];
export function inviteTarget(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const bare = normalizeInviteCode(text);
  if (isInviteCode(bare)) return `/join-tournament/${bare}`;
  let url: URL;
  try {
    url = new URL(text, "https://invite.local");
  } catch {
    return null;
  }
  const join = url.pathname.match(/^\/t\/([a-z0-9-]{3,80})(?:\/join)?\/?$/);
  if (join) {
    const code = url.searchParams.get("c");
    const tag = url.searchParams.get("i");
    const c = code ? normalizeInviteCode(code) : null;
    return tournamentJoinPath(join[1]!, c && isInviteCode(c) ? c : null, tag && tag.length <= 64 ? tag : null);
  }
  const share = url.pathname.match(/^\/join-tournament\/([^/]+)\/?$/);
  if (share) {
    const c = normalizeInviteCode(decodeURIComponent(share[1]!));
    if (!isInviteCode(c)) return null;
    const tag = url.searchParams.get("i");
    return tag && tag.length <= 64 ? `/join-tournament/${c}?i=${encodeURIComponent(tag)}` : `/join-tournament/${c}`;
  }
  return null;
}
```
