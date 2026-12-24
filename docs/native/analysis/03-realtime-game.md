# 03 · Live games over Socket.IO: protocol and client spec for iOS and Android

Read this file and you can build the live game, matchmaking, challenge, arena and user-event clients without opening the web code. Where a phase plan and the code differ, this file follows the code (commit `d1837f2e`).

Path prefixes used in citations (all relative to the repo root):

| Prefix | Folder |
|---|---|
| `CT` | `packages/contracts/src` (wire schemas, zod) |
| `GC` | `packages/game-core/src` (rules, server machine, client reducer) |
| `WS` | `apps/web-socket/src` (the Socket.IO server) |
| `WEB` | `apps/web` (Next.js client and HTTP API) |
| `FX` | `packages/chess-fixtures` |

How each claim was checked: the raw frames in section 3 were captured from the repo's in-memory socket server (`apps/web-socket/test/helpers.ts startServer()`). Everything else is read from code. Two things are read from code but **not exercised**: Clerk Bearer auth against a running web server (2.1), and the third-party Socket.IO libraries' behaviour (3.4, read from their public sources).

Contents: 1 Overview · 2 HTTP auth and socket token · 3 Transport and wire frames · 4 Connection manager · 5 Rooms, ordering, resync · 6 Data types · 7 Commands · 8 Server events · 9 Error codes · 10 Clock model · 11 Server game rules · 12 Client game reducer (port 1:1) · 13 View state: every UI state · 14 Copy, sounds, accessibility · 15 Matchmaking · 16 Friend challenges · 17 Arena tournaments · 18 Presence and live list · 19 User events and push · 20 Mobile lifecycle · 21 Golden vectors and test plan · 22 Backend changes, decisions, risks

---

## 1. Overview

- The server is authoritative. Clients send commands with an ack; the server answers the ack to the sender and broadcasts events to rooms.
- One socket per app process, namespace `/`, protocol version **2**. No binary payloads.
- Every game event carries a per-room `seq` (+1 per event). A gap means "ask for a snapshot" (`game:sync`), never "guess".
- The client is a pure reducer: `reduceClient(store, action) -> (store, outputs)` plus a pure `deriveViewState(store, serverNow)`. Port both one to one (sections 12 and 13). 50 recorded transcripts are the shared golden vectors (section 21).
- Live human games only (`mode` `FRIEND`, `ONLINE`, `TOURNAMENT`). Bot games run on the device and use HTTP; the server refuses to join them (`forbidden`).
- There is **no takeback** and **no chat** in live games. "Undo" exists in bot games only.

| Environment | Web / API origin | Socket origin |
|---|---|---|
| dev | `https://replay-chess-dev-replaychess007-1069.vercel.app` | `wss://ws-dev.80-225-200-210.sslip.io` |
| production | the production web origin | `wss://ws-chess.playchess.tech` |

The web reads the socket origin from `NEXT_PUBLIC_WEBSOCKET_URL` (`WEB/lib/realtime/RealtimeBoot.tsx:22`). Native: a build setting per flavour.

Full socket URL: `{socket origin}/socket.io/?EIO=4&transport=websocket`.

---

## 2. HTTP auth and the socket token

### 2.1 HTTP calls

- Send `Authorization: Bearer <Clerk session JWT>` on every request. `auth()` behind `clerkMiddleware` accepts it (`WEB/lib/auth/viewer.ts:643`; no `authorizedParties` is set, `WEB/middleware.ts:88`).
- Use an HTTP client **without a cookie jar** and **without an `Origin` header**. The cross-site mutation block (`WEB/lib/auth/route-classes/rules.ts:79-88`, `WEB/middleware.ts:186-207`) only acts when a Clerk session cookie is present, so a Bearer-only client passes it.
- Clerk session JWTs are short-lived: ask the Clerk SDK for a fresh one per request, never cache it yourself.
- With `NEXT_PUBLIC_LAUNCH_EDGE=on` retired legacy routes answer `410 gone`. Only one legacy route is named in this file (`POST /api/chess/cancel-game`, 16.4).

### 2.2 `GET /api/socket-token`

Source: `WEB/app/api/socket-token/route.ts:18`, `CT/http/registry/realtime.ts`. Signed-in user, `Cache-Control: no-store`.

```json
{ "data": { "token": "<opaque>", "expiresAt": 1798135655 }, "token": "...", "expiresAt": 1798135655 }
```

- Read `data.*`. The top-level mirror is legacy.
- `expiresAt` is **unix seconds** (every socket timestamp is epoch **milliseconds**).
- 503 with code `not_configured` when the server has no signing key.
- Treat the token as opaque: base64url(JSON) + "." + base64url(HMAC-SHA256), ≤ 1,024 chars, TTL 900 s, server clock skew allowance 60 s (`CT/socket/token.ts:34-57`, `CT/socket/limits.ts`).
- Claims, for understanding only: `v` 2, `sub` (user ref), `iat`, `exp`, `env`, `ent` (entitled until, unix s; 0 = not a member), `role`, `name`, `kid`, optional `r` (ratings per pool). Without the `r` claim (server flag `play-hub-v3` off) `queue:join` answers `not_allowed`.

### 2.3 Token refresh rules (`WEB/lib/realtime/connection.ts:29-34, 291-412`)

1. Reuse the token while more than 120 s remain.
2. At `exp − 120 s` (never sooner than 5 s from now) fetch a new token and send `session:refresh_token {token}` on the live socket. Ok: `{ok:true, ent}`. The new token must have the same `sub`; otherwise the server answers `unauthorized` and disconnects after 50 ms.
3. A live socket outlives its token: expiry never kicks a connected client.
4. On **every** connect attempt send the current token, never the one from the first connect.
5. `connect_error` with `unauthorized`: drop the token, fetch again every 3 s for up to 2 min, then give up (auth state `failed`).
6. When `entitlement:changed` says the user is entitled, fetch a new token and send `session:refresh_token` (`WEB/lib/realtime/handlers/entitlement.ts:61-73`). Do the same **once** when `queue:join` answers `not_allowed`.
7. A server-initiated disconnect (frame `41`, reason "io server disconnect"): fetch a fresh token, then connect again yourself.

`WEB/lib/hooks/useSocketToken.ts` is a legacy hook. Do not port it.

---

## 3. Transport and wire frames

### 3.1 Server settings (`WS/app.ts:171-181`)

`pingInterval` 10,000 ms, `pingTimeout` 8,000 ms, `maxPayload` 16,384 bytes, no per-message compression, **no** connection-state recovery (a reconnect is always a new session; you must re-join rooms).

`Origin` rule (`WS/config/env.ts:220-224`): no `Origin` header is allowed; a present one must match `ALLOWED_ORIGINS` exactly. A refused origin gets HTTP 403 `{"code":4,"message":"Forbidden"}` (seen by the client as close code 1006). **Native clients must send no `Origin`.**

### 3.2 Handshake gate (`WS/server/handshake.ts:70-126`), in order

| Check | Refusal code |
|---|---|
| Per IP: ≤ 500 sockets, ≤ 300 handshakes a minute (off for the first 120 s after a server boot) | `rate_limited` |
| `auth.proto` must be the JSON **number** `2`. The string `"2"` is refused | `upgrade_required` |
| `auth.token` verifies | `unauthorized` |
| Per user: ≤ 10 sockets, ≤ 20 handshakes a minute | `rate_limited` |

`auth.build` is an optional string ≤ 40 chars. Send `"ios-<version>(<build>)"` or `"android-<version>(<build>)"`; it is logged.

### 3.3 Raw frames (captured)

`2`/`3` are Engine.IO ping/pong. `4x` are Socket.IO packets: `40` connect, `41` disconnect, `42` event, `43` ack, `44` connect error.

```
<- 0{"sid":"...","upgrades":[],"pingInterval":10000,"pingTimeout":8000,"maxPayload":16384}
-> 40{"token":"<TOKEN>","proto":2,"build":"ios-1.0.0(1)"}
<- 40{"sid":"..."}
   or refused:  44{"message":"unauthorized","data":{"code":"unauthorized"}}
<- 42["session:hello",{"bootId":"XBMMJSD04BoB","useq":0,"serverNow":1798134755147}]
-> 420["game:join",{"ref":"c..."}]                       42 + ackId + JSON array
<- 430[{"ok":true,"role":"player","color":"w","state":{...}}]   43 + ackId + JSON array
<- 42["presence:update",{"ref":"...","side":"b","online":true,"seq":2}]
<- 42["game:phase",{"ref":"...","phase":"first_move","clocks":{"w":300000,"b":300000,"run":null,"at":...},"firstMove":{"side":"w","deadlineAt":...},"seq":3}]
-> 421["game:move",{"ref":"...","ply":0,"uci":"e2e4","clientMoveId":"a-1"}]
<- 42["move:applied",{"ref":"...","ply":1,"uci":"e2e4","san":"e4","by":"w","clocks":{...},"seq":4}]
<- 42["game:phase",{... "seq":5}]
<- 431[{"ok":true,"seq":4,"ply":1,"san":"e4","clocks":{...},"clientMoveId":"a-1"}]
<- 2
-> 3
```

Rules seen on the wire that decide client design:

- The broadcast of your own move (`move:applied`) arrives **before** the ack. The reducer must confirm the pending move from either one.
- Sending the same `clientMoveId` again returns the identical ack (the last 16 per game are remembered).
- An **unknown command name gets no ack at all**: always use a 5 s ack timeout.
- An invalid payload answers `{"ok":false,"code":"internal"}`. Unknown keys are stripped.
- The client must treat the link as dead after 18 s (`pingInterval + pingTimeout`) without a `2`.

### 3.4 Which client library

**Recommendation: a small own client** over `URLSessionWebSocketTask` (iOS) and OkHttp `WebSocket` (Android): WebSocket only, one namespace, no binary, nine frame types (`0 2 3 40 41 42 43 44` and close). About 300 lines, no `Origin` problem, full control of the token per attempt, ack timeouts and reconnect. It needs no backend change.

If the stock libraries are used instead, these workarounds are required (read from their public sources, not run here):

| Library | Problem | Workaround |
|---|---|---|
| socket.io-client-swift (Starscream) | Starscream adds `Origin: <server url>` when missing, so the server answers 403 | pass an allowed web origin in `extraHeaders` |
| | `connect(withPayload:)` keeps its payload and reuses it on auto-reconnect: a stale token | turn auto-reconnect off and drive it yourself |
| | attaches cookies from the shared cookie storage | use an isolated session |
| socket.io-client-java 2.1.x | `IO.Options.auth` is `Map<String,String>`: `proto` would be sent as `"2"` and refused | pass an unchecked-cast map holding the Int 2 |
| | the map is captured at construction and read at each CONNECT | mutate the same map before each reconnect |
| | plain acks never fire after a disconnect | use `AckWithTimeout` |

### 3.5 Limits (`CT/socket/limits.ts`)

| Limit | Value |
|---|---|
| Ack timeout (client) | 5,000 ms |
| Commands per socket | burst 20, refill 10 a second; over the limit for 5 s → disconnected |
| Sockets per user / handshakes per user per minute | 10 / 20 |
| `clientMoveId` | ≤ 16 chars, `^[A-Za-z0-9_-]{1,16}$` |
| Max game plies / prefix plies | 1,200 / 400 |
| Display name | ≤ 40 chars |
| `live:list` size | 20 |

A rate refusal is `{ok:false, code:"rate_limited", retryAfterMs}`.

---

## 4. Connection manager

One object per process. Reference: `WEB/lib/realtime/connection.ts` (state type line 15, holds line 16, connect options 264-276).

### 4.1 States and transitions

| State | Meaning |
|---|---|
| `idle` | nobody needs the socket |
| `connecting` | first connect |
| `live` | connected and accepted |
| `reconnecting` | was live, link lost, retrying |
| `offline` | the OS reports no network |
| `unauthorized` | token refused and retries exhausted or running |
| `upgrade_required` | protocol too old: stop, ask the user to update the app |

| From | Event | To | Action |
|---|---|---|---|
| `idle` | first hold taken | `connecting` | fetch token if < 120 s left, open |
| `connecting`, `reconnecting` | frame `40` | `live` | re-run every registered room join; schedule token refresh |
| `connecting`, `reconnecting` | open failed or timeout (10 s) | unchanged | back off: 500 ms doubling to 5,000 ms, ± 50 % jitter |
| any | `44 unauthorized` | `unauthorized` | drop token; fetch every 3 s up to 2 min; on success → `connecting` |
| any | `44 upgrade_required` | `upgrade_required` | stop; no retries |
| any | `44 rate_limited` | `reconnecting` | normal back-off |
| `live` | close, or 18 s without ping | `reconnecting` | fail all open acks |
| `live` | frame `41` | `reconnecting` | fetch a fresh token, connect |
| any | OS offline | `offline` | keep the socket object |
| `offline` | OS online, socket still up | `live` | nothing else |
| `offline` | OS online, socket down | `reconnecting` | connect at once |
| any | last hold released | `idle` | close |

- Commands may only be sent in `live`; otherwise fail at once with a local `not_connected`.
- **Holds**: `user`, `game`, `queue`, `lobby`, `activation`, `review`, `arena_search`. The socket stays up while any hold exists. On the web a hidden tab drops the socket after 5 min unless a critical hold (`game`, `queue`, `activation`, `arena_search`) is active. See section 20 for the mobile version.
- Auth chip states for a running game: `ok`, `refreshing{retryAt, since}`, `recovered{until}` (shown 3 s), `failed`. While a player's live game runs, never cover the board with a "signed out" screen: show the chip and wait for the game's end (`WEB/features/game/screen/InGameChips.tsx`).

---

## 5. Rooms, ordering and resync

### 5.1 Rooms (`CT/socket/rooms.ts`)

Server-side only; a client never names a room.

| Room | Members | Joined by |
|---|---|---|
| `user:{userRef}` | every socket of the user | the handshake |
| `game:{ref}` | the two players, all their devices | `game:join` |
| `spectate:{ref}` | spectators | `spectate:join` |
| `tournament:{slug}` | arena viewers | `tournament:watch` |

Player commands need only the user's seat, not a previous join (`WS/commands/context.ts:78-88`). After a reconnect you must still re-join to receive events.

### 5.2 `seq` (game rooms)

- Players and spectators have **separate** sequences.
- `seq <= state.seq`: ignore. `seq == state.seq + 1`: apply. `seq > state.seq + 1`: send one `game:sync` and ignore events until the snapshot replaces the state.
- `spectators:update`, `game:error`, `server:restarting` carry no `seq` and always apply.

### 5.3 `useq`, `bootId` and missed user events

User-room events (`analysis:*`, `import:*`, `entitlement:changed`, ...) are **not stored**: an event sent while no socket of the user is connected is lost. Each carries `v:1` and `useq` (+1 per event per user per server process, `WS/server/rooms.ts:24-43`).

On `session:hello {bootId, useq, serverNow}` (`WEB/lib/realtime/resync.ts:15`):

```
if this is the first hello of the process -> no resync
resync if hello.bootId != previous.bootId
       or hello.useq > max(lastSeenUseq, previous.useq)
```

Resync = refetch over HTTP: me, billing activation, training data, home and badges, and any screen's data that depends on user events.

---

## 6. Data types

Source: `CT/http/common.ts`, `CT/socket/game.ts:177-235`, mirrored in `GC/machine/types.ts`. Decoders must **ignore unknown fields** and treat optional fields as absent-or-value.

### 6.1 Scalars

| Type | Definition |
|---|---|
| `Ref` | `^c[a-z0-9]{20,31}$` |
| `Uci` | `^[a-h][1-8][a-h][1-8][qrbn]?$`; castling is the king's two-square move (`e1g1`) |
| `Slug` | kebab case, ≤ 100 |
| `Side` | `"w"` \| `"b"` |
| `Phase` | `waiting` \| `study` \| `first_move` \| `playing` \| `ended` |
| `Mode` | `BOT` \| `FRIEND` \| `ONLINE` \| `TOURNAMENT` |
| `TimeClass` | `bullet` \| `blitz` \| `rapid` \| `classical` \| `untimed` |
| `EndMethod` | `checkmate` `resignation` `timeout` `timeout_vs_insufficient` `stalemate` `threefold` `fifty_move` `insufficient_material` `agreement` `abandoned` `aborted` |
| `AbortedBy` | `w` \| `b` \| `timeout` \| `stale` \| `no_show` |
| `TcPreset` | `1+0` `2+1` `3+0` `3+2` `5+0` `5+3` `10+0` `15+10` `30+0` |
| time | integer epoch milliseconds, server clock, unless a table says ISO |
| ply | **absolute**: `startPly` + plies played in this game. A game from move 10 starts at ply 18 |

### 6.2 `Clocks`

`{ w: ms ≥ 0, b: ms ≥ 0, run: Side | null, at: epoch ms }`. The `run` side counts down from its value at `at`. The other side stands still.

### 6.3 `GameState` (ack of join and sync, `game:snapshot`)

| Field | Type | Notes |
|---|---|---|
| `v` | 2 | |
| `ref` | Ref | |
| `seq` | int | last event included |
| `serverNow` | ms | seed the clock offset with it |
| `mode`, `rated`, `timeClass` | | |
| `tc` | `{initialMs, incrementMs, label ≤12}` \| null | null = untimed |
| `header` | `{left ≤160, right ≤80}` | print as is, e.g. right `"Blitz 5+3 · rated"`, `"Rematch · Blitz 5+3 · rated"`, `"Friend game · 5+3"`, `"vs Engine 800 · unrated"` |
| `position` | `{name ≤120, event\|null, year\|null, sideToMove, afterLabel ≤40\|null, legendSide\|null}` \| null | null = standard start |
| `startFen`, `startPly` | | |
| `prefix` | `{sans, startMoveNo ≥1, startsBlack}` \| null | moves before the game, SAN separated by spaces; shown greyed in the move list |
| `moves` | string | UCI separated by spaces, `""` at the start |
| `clocksMs` | int[] | the mover's remaining time after each ply |
| `fen`, `turn`, `inCheck` | | current position |
| `phase` | Phase | |
| `study` | `{endsAt, ready:{w,b}}` \| null | |
| `firstMove` | `{side, deadlineAt}` \| null | |
| `clocks` | Clocks | |
| `frozen` | `{since, reason:"restart"}` \| null | |
| `players.w/.b` | `{ref\|null, displayName 1..40, initials ≤3, avatarUrl ≤500\|null, rating\|null, isBot, online, graceEndsAt\|null, ready?, provisional?}` | print `1184?` when `provisional` |
| `you` | `{role: "player"\|"spectator", color?}` | |
| `drawOffer` | `{by, ply}` \| null | |
| `canOfferAtPly` | `{w, b}` | absolute ply from which each side may offer a draw |
| `rematch` | `{by, expiresAt, offersUsed}` \| null | |
| `spectators` | int | |
| `result` | `{winner\|null, method, ply, endedAt, abortedBy?}` \| null | |
| `bot?` | `{elo, name}` | |
| `rematchOf?` | Ref | this game is a rematch |
| `stakes?` | `{win, draw, loss}` \| null | rating change for the viewer; null = casual; absent = old game |
| `tournament?` | `{slug, name, endsAt, arenaClosed, place\|null, of, points\|null, fire}` \| null | |
| `staleAt?` | ms | waiting game whose friend has joined but not connected: automatic cancel time |
| `friendSide?` | Side | FRIEND: the side that joined through the link |

`GET /api/games/{ref}` returns `{data:{snapshot}}` = `GameState` plus `{status, watchable, updatedAt, rev, legend?}` with `status` in `WAITING_FOR_OPPONENT | IN_PROGRESS | COMPLETED | ABORTED | CANCELLED | EXPIRED` (`CT/http/games.ts:157-167`). Use it to paint the screen before the socket join and to open old games. A non-member gets 402 `subscription_required`, except a player of an `IN_PROGRESS` game; 404 when the viewer may not see it. Finished games have an `ETag`.

### 6.4 Smaller types

| Type | Fields |
|---|---|
| `MoveApplied` | `seq, ref, ply, uci, san, by, clocks, check?:true, premove?:true, drawOfferCleared?:true` |
| `MoveAck` | `seq, ply, san, clocks, clientMoveId` |
| `PositionPreview` | `slug\|null, name ≤80, event ≤80\|null, year\|null, sideToMove, afterLabel ≤24\|null, fen` |
| `LiveGameCard` | `ref, mode, timeClass, tcLabel, white{name, rating\|null}, black{...}, ply, spectators, startedAt` |
| `PersonLite` | `ref\|null, username\|null, displayName ≤40, initials ≤3, avatarUrl\|null, rating\|null` |
| `StandingRow` | `rank, prevRank\|null, player PersonLite, games, score, w, d, l, streak, fire` |
| `TopBoardView` | `gameRef, moveNo, fen, lastMove [from,to]\|null, clocks\|null, white/black (PersonLite + rank\|null, score, fire), gamesPlayed{w,b}` |

### 6.5 Acks

```
Ack<T>   = { ok: true, ...T } | AckError
AckError = { ok: false, code, message? ≤200, state? GameState, retryAfterMs?, canOfferAtPly?, gameRef?, reason? }
```

---

## 7. Client commands

Source: `CT/socket/commands.ts:122-208`. Every command is `emit(name, payload, ack)` with a 5 s ack timeout. "Rate" is per socket: limit / window. `bucket` = only the shared 20-burst bucket.

Any command may also answer `internal` or `rate_limited`. Player commands may also answer `not_found` (game no longer in memory) and `forbidden` (not your seat).

### 7.1 Game

| Command | Payload | Ok ack (besides `ok:true`) | Errors | Rate |
|---|---|---|---|---|
| `game:join` | `{ref, lastSeq?}` | `{role:"player", color, state}` | `not_found` `forbidden` `draining` | 5 / 10 s |
| `spectate:join` | `{ref}` | `{role:"spectator", state}`, or the player ack when you hold a seat | `not_member` `forbidden` `not_found` | 5 / 10 s |
| `game:leave` | `{ref}` | `{}` | | none |
| `game:sync` | `{ref}` | `{state}` | `not_found` | 2 / 1 s |
| `study:ready` | `{ref}` | `{ready:{w,b}}` | `phase` | 2 / 1 s |
| `game:move` | `{ref, ply, uci, clientMoveId, premove?}` | `MoveAck` | `phase` `ended`+state `not_your_turn` `stale_ply`+state `promotion_required` `illegal`+state | 10 / 1 s |
| `game:abort` | `{ref}` | `{}` | `phase` `not_allowed` `ended` | 1 / 1 s |
| `game:resign` | `{ref}` | `{}` | `phase` `ended` `not_allowed` | 1 / 1 s |
| `draw:offer` | `{ref}` | `{drawOffer:{by,ply}}`, or `{drawOffer:null}` when it accepted the opponent's offer | `phase` `draw_cooldown`+`canOfferAtPly` `ended` | bucket |
| `draw:accept` | `{ref}` | `{}` | `no_offer` `ended` | 2 / 1 s |
| `draw:decline` | `{ref}` | `{}` | `no_offer` | 2 / 1 s |
| `rematch:offer` | `{ref}` | `{expiresAt}`, or `{newRef}` when it accepted a crossing offer | `not_allowed` `expired` `draining` `phase` | bucket; 3 offers per game |
| `rematch:accept` | `{ref}` | `{newRef}` | `no_offer` `expired` `paywall` `not_member` | 1 / 1 s |
| `rematch:decline`, `rematch:cancel` | `{ref}` | `{}` | `no_offer` | 2 / 1 s |
| `clock:ping` | `{c}` your clock, ms | `{c, s}` s = server ms | | 1 / 1 s |
| `live:list` | `{timeClass?: "bullet"\|"blitz"\|"rapid"}` | `{games: LiveGameCard[≤20]}` | `not_member` | 1 / 2 s |
| `session:refresh_token` | `{token}` | `{ent}` unix s | `unauthorized` | 1 / 10 s |

`game:move.ply` is the number of plies **already played** (absolute). The move becomes ply + 1. So White's first move of a normal game is `ply: 0`.

### 7.2 Queue, presence, arena

| Command | Payload | Ok ack | Errors | Rate |
|---|---|---|---|---|
| `queue:join` | `{tc: TcPreset, position: "legend"\|"start", color: "w"\|"b"\|"random", since?}` | `{poolKey, pool, preset, joinedAt, serverNow, rating{value,provisional}, range{min,max,plusMinus}, widenAt, mergeAt\|null, timeoutAt, studySeconds 0\|30, preview PositionPreview\|null}` | `not_member` `already_in_game`+`gameRef` `draining` `invalid` `not_allowed` | 1 / 2 s per user |
| `queue:leave` | `{}` | `{}` | | none |
| `presence:watch` | `{targets: [{userRef, ticket ≤400}] 1..20}` | `{states}` | `not_member` `watch_limit` | 5 / 10 s; 50 refs per socket |
| `presence:unwatch` | `{userRefs: 1..50}` | `{}` | | |
| `tournament:watch` | `{slug}` | `{standingsVersion, liveCount, topBoard\|null, me:{searching:{since}\|null, inGameRef\|null}\|null}` | `not_found` | 10 / 10 s |
| `tournament:unwatch` | `{slug}` | `{}` | | |
| `tournament:find_match` | `{slug}` | `{since}` | `not_member`+`reason` (`trial_available` `trial_used` `expired`) `not_participant` `phase` `already_in_game`+`gameRef` `maintenance`+`message`+`retryAfterMs` `not_found` | 1 / 2 s |
| `tournament:cancel_search` | `{slug}` | `{}` | | |

After 3 aborts or no-shows in 10 min `queue:join` answers `rate_limited` with `retryAfterMs` for a 5 min cooldown.

---

## 8. Server events

Registry: `CT/socket/registry.ts:47-191`; schemas in `CT/socket/{events,queue,presence,tournament,analysis,user,system}.ts`. Every game event also carries `ref`.

### 8.1 Game events with `seq`

| Event | To | Payload |
|---|---|---|
| `game:snapshot` | you only | a whole `GameState`; replaces the store |
| `game:phase` | game, spectate | `{phase, study?:{endsAt, ready}, firstMove?:{side, deadlineAt}, clocks}` |
| `study:ready` | game | `{side}` |
| `move:applied` | game, spectate (one ply late) | `MoveApplied` |
| `clock:sync` | game, spectate | `{clocks, frozen?:{since, reason}}`; sent **only** on freeze and resume, not periodically (`GC/machine/reduce.ts:799, 819`) |
| `presence:update` | game, spectate | `{side, online, graceEndsAt?}` |
| `draw:offered` | game | `{by}` |
| `draw:declined` | game | `{by, canOfferAtPly, implicit}`; `implicit` = declined by moving |
| `draw:cancelled` | game | `{}` |
| `game:ended` | game, spectate | `{winner\|null, method, ply, endedAt, finalFen, clocks, rated, abortedBy?, abortReason?:"no_show"}` |
| `game:result` | game | `{ratings:{w,b:{pool, before, after, delta, provisional}}\|null, tournament:{sides:{w,b:{points, fire, rank\|null}}, of, endsAt, arenaClosed}\|null, review:{status:"queued"\|"skipped", etaSec\|null}}`; follows `game:ended` once saved |
| `rematch:offered` | game | `{by, expiresAt, youPlay?}` |
| `rematch:declined`, `rematch:cancelled` | game | `{by}` |
| `rematch:expired` | game | `{by, reason:"timeout"\|"left"}` |
| `rematch:started` | game | `{newRef, colors:{w,b user refs}}` |

`youPlay` in `rematch:offered` is the **receiver's** new colour, but the same payload goes to both players. The offerer must ignore it.

### 8.2 Game events without `seq`

| Event | To | Payload |
|---|---|---|
| `session:hello` | the new socket | `{bootId, useq, serverNow}` |
| `spectators:update` | game, spectate | `{ref, count}`, at most one per 5 s |
| `game:error` | you | `{ref, code, message ≤200}` |
| `server:restarting` | all game rooms | `{restartAt, resumes}`, 5 to 600 s ahead (`WS/http/broadcast.ts`) |
| `system:notice` | every socket | `null`, or `{v:1, id ≤40, mode:"scheduled"\|"active"\|"resolved", startsAt, endsAt (ISO with offset), message ≤200, affects:["all"\|"online"\|"coach"\|"import"], statusUrl?}` |

### 8.3 Queue events

| Event | To | Payload |
|---|---|---|
| `queue:status` | joining socket | `{widened:true, range, merged, group}` |
| `queue:held` | joining socket | `{reason:"recent_opponent", until}` |
| `queue:timeout` | joining socket | `{searchedMs, poolKey}` |
| `queue:moved` | joining socket | `{}`: another device of the user took over the search |
| `queue:matched` | **user room, all devices** | `{gameRef, you, opponent:{ref, displayName, initials, avatarUrl\|null, rating, provisional}, preset, merged, rated, pairCap?:true, startsAt, serverNow}` |

### 8.4 Presence, arena

| Event | To | Payload |
|---|---|---|
| `presence:state` | watchers | `{userRef, online, activity?:{kind:"game", gameRef, label ≤32, spectatable}}`, at most one per 2 s; offline after a 30 s grace |
| `tournament:paired` | user | `{slug, gameRef, color, opponent PersonLite, positionLabel ≤80, studyStartsAt}` |
| `tournament:search_ended` | user | `{slug, reason:"ended"\|"cancelled"\|"removed"\|"moved"\|"maintenance"}` |
| `tournament:starting_soon` | user | `{slug, name, startsAt}`, 5 min before |
| `tournament:player_joined` / `player_left` | room | `{player, count, seed, joinOrder}` / `{playerRef, count}` |
| `tournament:started` | room | `{startedAt, endsAt, lateJoinUntil}` |
| `tournament:updated` | room | `{fields:["name"\|"startsAt"\|"cap"\|"positions"\|"visibility"], startsAt?, delayed?}` |
| `tournament:game_started` / `game_ended` | room | `{gameRef, whiteRef, blackRef, liveCount}` / `{gameRef, liveCount}` |
| `tournament:standings_delta` | room | `{version, of, rows: StandingRow[1..2]}` |
| `tournament:top_board` | room | `TopBoardView` + `liveCount`, at most one a second |
| `tournament:ending_soon` | room | `{endsAt}`, 120 s before |
| `tournament:ended` | room | `{finalVersion}` |
| `tournament:cancelled` | room, user | `{reason:"not_enough_players"\|"admin"\|"stale"}` |

All arena events carry `slug` and `at` (ms).

### 8.5 User-room events

All carry `v:1` and `useq`. Datetimes (`retryAt`, `nextAt`, `expiresAt`, `subscriptionUpdatedAt`) are ISO strings here, not epoch ms. Not stored: see 5.3.

| Event | Payload |
|---|---|
| `analysis:queued` | `{gameRef, position, etaSec}` |
| `analysis:progress` | `{gameRef, from, gradedPlies, totalPlies, evals int[], best, j, depthP50}`; up to 8 plies per event. `evals` are from White's side in centipawns ± 9999, mate = sign × (30000 − n); `best` = UCI or `-`, space separated; `j` = one judgement char per ply from `.BGbEgkFNIMSX`. Ignore it when `gradedPlies` is not above what you hold |
| `analysis:writing` | `{gameRef, at?, of?}`: step `at` of `of` (0..8, both or neither), not a time |
| `analysis:done` | `{gameRef, analysisVersion, accuracy 0..100\|null, momentsCount, headline ≤80\|null, coachLine ≤160\|null, isClean, bank:null, bankAdded?:{count, plies[≤4]}\|null, bankDue?\|null}` |
| `analysis:failed` | `{gameRef, gradedPlies, totalPlies, failedAtPly, retryable, retryAt\|null, code:"engine_failed"\|"worker_stalled"\|"timeout"\|"internal"}` |
| `analysis:batch` | `{done, failed, queued, refs[≤20], bankAdded?, bankDue?}`, at most one per 60 s |
| `compare:ready` | `{gameRef, status:"ready"\|"failed"}` |
| `review:text_ready` | `{gameRef, color, status:"ready"\|"fallback", promptVersion}` |
| `games:changed` | `{gameRef?}` |
| `import:progress` | `{runRef, provider:"chesscom"\|"lichess", phase:"reading"\|"saving", seen, imported, total\|null, analysed}` |
| `import:finished` | `{runRef, provider, imported, skipped, total, newGames, analysisQueued, analysed, firstReviewGameRef\|null}` |
| `import:failed` | `{runRef, provider, code:"not_found"\|"closed"\|"upstream"\|"timeout"\|"rate_limited"\|"internal", retryAt\|null, imported, total\|null}`; `rate_limited` is a pause, not a failure |
| `entitlement:changed` | `{entitlement, subscriptionUpdatedAt\|null, paymentFailed?, cause?:"snapshot"\|"payment_failed"\|"payment_succeeded"\|"pause_start"\|"pause_end"\|"scheduled_change"}` |
| `bank:due_changed` | `{bankDue, dueRaw, total, nextAt\|null}` |
| `mistakes:added` | `{games, added, cardsAdded, total, bankDue}` |
| `weakness:progress` | `{pct, step:"import"\|"grade"\|"patterns"\|"compare", etaSec\|null, stalled, analysed, target, importDone\|null, importTotal\|null}` |
| `weakness:ready` | `{snapshotKey, status:"ready"\|"insufficient"\|"failed", version, bumped, topLabel\|null}` |
| `challenge:accepted` | `{code, gameRef, by:{displayName}}` |
| `challenge:declined` | `{code, by}` |
| `challenge:invited` | `{code, from:{displayName}, tc}` |
| `prefs:updated` | `{version}` |
| `profile:updated` | `{fields:["displayName"\|"avatar"\|"bio"\|"country"\|"visibility"\|"username"\|"timeZone"], private?}` |
| `blocks:changed` | `{username, blocked}` |
| `export:ready` | `{jobRef, expiresAt}` |
| `milestone:awarded` | `{kind, key, title ≤80, detail ≤120\|null}` |

`entitlement` (`CT/http/me.ts:32`): `{state: member|trial|grace|cancelling|lapsed|none|paused, member, entitled, paywall, planKey: monthly|yearly|lifetime|null, interval, priceCents, status: pending|active|on_hold|paused|cancelled|failed|expired|past_due|null, currentPeriodEnd, cancelAtPeriodEnd, trial{active, used, endsAt, daysLeft, eligible}, paymentIssue{state: banner|last_day|expired, accessEndsAt, accessEndsAtLabel}|null, hasBillingPortal}`.

What to do with each is in section 19. `test:echo` exists on dev only.

---

## 9. Error codes

`CT/socket/codes.ts:6-38`. Handshake codes (`connect_error`): `unauthorized`, `upgrade_required`, `rate_limited`.

| Code | Meaning | Client reaction |
|---|---|---|
| `unauthorized` | token invalid or for another user | refresh token, reconnect |
| `not_member` | membership needed | open the paywall |
| `paywall` | the other player's membership ended (rematch) | toast `rematch_paywall` |
| `forbidden` | not your game, or a bot game | "Game Not Found" screen |
| `not_found` | game not in memory, cancelled or expired | "Game Not Found" screen; on a late rematch, close Rematch |
| `phase` | wrong phase for the command | silent `game:sync` |
| `ended` | game over; carries `state` | replace the state, no toast |
| `not_your_turn` | | `game:sync` and toast `rejected` |
| `illegal`, `stale_ply` | carry `state` | replace the state and toast `rejected` |
| `promotion_required` | pawn reached the last rank without a piece | `game:sync` and toast `rejected`; a correct client never sees it |
| `no_offer` | the offer is gone | keep the optimistic result |
| `draw_cooldown` | carries `canOfferAtPly` | roll back, toast `draw_cooldown` |
| `not_allowed` | | per command |
| `expired` | window over | per command |
| `rate_limited` | carries `retryAfterMs` | moves: resend up to 3 times, each after min(1 s, `retryAfterMs`); others: toast |
| `draining` | server is restarting | toast `draining`, retry the join |
| `internal` | bad payload or server fault | `game:sync` |
| `already_in_game` | carries `gameRef` | "Return to Game" |
| `invalid` | queue parameters | generic queue error |
| `maintenance` | carries `message`, `retryAfterMs` | show the message |
| `watch_limit` | more than 50 presence refs | stop watching the oldest |
| `not_participant` | not in this arena | offer Join |
| *(no ack in 5 s)* | lost packet or unknown command | moves: `game:sync`; others: treat as `internal` |

Finding: `queue:join` does **not** check the maintenance notice; only the arena's `find_match` does (`WS/tournaments/TournamentRuntime.ts:559`, message "Online play is paused for maintenance."). Native should block Find Opponent itself while `system:notice` is `active` and `affects` holds `all` or `online`.

---

## 10. Clock model

### 10.1 Server clock on the device (`WEB/features/game/clock/serverClock.ts:7-34`)

```
serverNow() = deviceNow() + offset
seed        : request sent at t0, ack received at t1, rtt = t1 - t0
              offset = state.serverNow + rtt/2 - t1       (join and sync acks, only until the first ping sample)
ping sample : sent at t0 as c, ack {c, s} received at t1
              rtt = t1 - t0;  sample = s + rtt/2 - t1
              first sample: offset = sample;  later: offset += 0.2 * (sample - offset)
```

- Send `clock:ping` every 10 s while the phase is `study`, `first_move` or `playing` and the screen is visible.
- `deviceNow()` must be a **monotonic** clock anchored once to wall time (`mach_continuous_time` / `SystemClock.elapsedRealtime()`), so a user changing the device clock never moves the game clocks. Both keep counting while the device sleeps.

### 10.2 Display (`GC/clock/clock.ts:30-37`, `GC/clock/format.ts`)

`remaining(side) = max(0, clocks[side] − (clocks.run == side ? serverNow − clocks.at : 0))`

| Remaining | Text |
|---|---|
| ≤ 0 | `0:00` |
| < 10 s | `0:0S.t`, floored to tenths: `0:09.6` |
| < 1 h | `m:ss`, floored |
| ≥ 1 h | `h:mm:ss` |

| Chip | Background | Text |
|---|---|---|
| idle | none, border `rgba(0,0,0,.15)` | `rgba(0,0,0,.62)` |
| idle at zero | none, border red 50 % | `#a3412e` |
| running | `#3d3229` | white |
| running ≤ 60 s | `#8a5a12` | white |
| running ≤ 20 s | `#a3412e` | white |

Untimed games print `–`. In the study phase both chips read `STUDY`. Before the state is known: `–:––`.

Countdowns (study, first move, grace, rematch) are whole seconds **rounded up**: `0:30`, `0:05` (`formatCountdown`).

The client **never flags** anyone: at 0 it shows `0:00` and waits for `game:ended`.

### 10.3 Server charge per move (`GC/clock/clock.ts:60-120`)

```
credit = premove ? 0 : floor(max(0, min(rtt/2, 250 ms, 0.05 * initialMs - creditUsedSoFar)))
spent  = max(premove ? 100 ms : 0, now - turnStartedAt - credit)
left   = clock - spent;   left <= 0 -> the mover flags
clock  = left + incrementMs
```

- `rtt` is the server's own moving average (start 150 ms, alpha 0.2) from Engine.IO heartbeats. The client does nothing for lag compensation.
- Each side's **first move is free**: no time is spent and no increment is added.
- Flag against a bare king, king + knight or king + bishop is a draw: `timeout_vs_insufficient`.

---

## 11. Server game rules

Source: `GC/machine/reduce.ts` (attach 232, startGame 305, move 384, endGame 511, abort 587, resign 596, drawOffer 614, rematchOffer 666, timer 735, freeze 787, resume 804), `GC/machine/timers.ts:14-55`, constants `GC/constants.ts`.

### 11.1 Phases

| Phase | Enter | Leave |
|---|---|---|
| `waiting` | game created | both players attached (queue games: not before `startsAt`) → `study` when the start is not the standard position, else `first_move` |
| `study` | 30 s, moves locked | both pressed Ready, or time out → `first_move` |
| `first_move` | side to move has 30 s; after that ply the other side gets a new 30 s | second ply → `playing`; no move in time → `ended` `aborted`, `abortedBy: "timeout"` |
| `playing` | clocks run for the side to move | any end |
| `ended` | | the server forgets the game 60 s later (later commands: `not_found`) |

Waiting games that never start: a queue opponent missing 15 s after `startsAt` → `aborted`, `no_show`. A friend who took the seat but never connects → `aborted`, `stale` after 30 min (`staleAt`).

### 11.2 Move checks, in order

duplicate `clientMoveId` → same ack · `ended`+state · `phase` (also while frozen) · `not_your_turn` · `stale_ply`+state · bad UCI `illegal`+state · `promotion_required` · clock (flag → ack `ended`+state) · legality `illegal`+state · accepted.

Moving while the opponent's draw offer is open declines it (`drawOfferCleared:true` and `draw:declined {implicit:true}`).

Automatic ends, checked in this order after each move: checkmate, stalemate, insufficient material, threefold, fifty-move. No claim is needed.

### 11.3 Abort, resign, draw, rematch

| Action | Rule |
|---|---|
| Abort | only the side whose first move is pending in `first_move`; else `not_allowed` |
| Resign | `playing` → `resignation`. In `first_move` it counts as an abort, unless that side has already moved (`not_allowed`) |
| Draw offer | `playing` only. Offering while the opponent's offer is open accepts it. After a decline the offerer waits until `ply + 4` |
| Rematch | `FRIEND` and `ONLINE` only, game not aborted, both online, within 60 s of the end, offer lives 30 s, at most 3 offers per game. Crossing offers accept each other. Colours swap. Both must be members (`not_member` = you, `paywall` = the other). The opponent leaving → `rematch:expired {reason:"left"}` |
| Takeback | does not exist in live games |

### 11.4 Disconnects

- Presence is per **user**: a player is offline only when all their devices left the game.
- A drop is noticed at once on a clean close, or after up to 18 s of silence.
- Grace starts only in `playing` and only while the opponent is online: **30 s**, or **10 s** for a player who dropped 3 times within 2 min. The dropped player's clock keeps running.
- Grace over: fewer than 2 plies → `aborted` (`timeout`), else `abandoned`, the opponent wins.
- Both offline: no grace runs; the clocks decide.

### 11.5 Server restart

1. `server:restarting {restartAt}`: show the chip; play goes on.
2. At the restart the game freezes: `clock:sync {frozen}`; sockets drop.
3. The new process restores the game frozen. `game:join` returns a state with `frozen`. When both players are back, or after 60 s, `clock:sync` without `frozen` arrives. All deadlines moved by the frozen time.
4. While `frozen`, show the restart banner and ignore presence changes: nobody "disconnected".

### 11.6 Spectating

Members only. Spectators have their own `seq`, see each move **one ply late** with that ply's clock values, and get no draw or rematch events. A player who calls `spectate:join` gets the normal player ack.

---

## 12. Client game reducer: port one to one

Source: `GC/client/reducer.ts` (945 lines, pure TypeScript). Yes, there is a client reducer and it should be ported line by line to Swift and Kotlin, together with `GC/client/viewState.ts`. It needs only a chess rules library that gives: legal moves, apply UCI, SAN, FEN, in-check.

Shape: `reduce(store, action) -> (store, [Out])`. `Out` is `send(cmd, payload)`, `sync`, or `navigate(to, acceptedRematch?)`. The controller runs the outputs.

### 12.1 Store (`ClientGame`, line 122)

| Field | Initial | Meaning |
|---|---|---|
| `state` | snapshot | the `GameState` |
| `joined` | false | true after the join ack |
| `conn` | `connecting` | from section 4 |
| `disconnectedAt` | null | first time the link went down |
| `lastServerMessageAt` | now | |
| `restarting` | null | `{restartAt}` |
| `pending` | null | own move sent, not confirmed: `{clientMoveId, uci, ply, san}`, `ply` = plies before the move |
| `outbox` | null | one own move made while offline (same shape) |
| `premove` | null | `{uci, from, to}` |
| `needsSync`, `syncFailures`, `serverError` | false, 0, false | |
| `view` | null | absolute ply shown while browsing; null = live |
| `flashBackToLive` | false | a move came in while browsing |
| `selected`, `promotion{from,to}`, `promotionCancelled{square}`, `resignOpen` | | board UI |
| `toast` | null | `{code, kind, at, params?}` |
| `sawEnd`, `alreadyEnded` | false | ended here vs. already over on arrival |
| `rematchStarted`, `acceptedRematch`, `rematchClosed` | null, false, false | |
| `optimistic` | `{}` | `draw{prev}`, `drawAnswer{prev}`, `rematch{prev}`, `rematchAnswer{prev}`, `ready` |
| `animate` | true | false right after a snapshot replace |
| `bot` | null | bot games only |

Helpers: `absPly(s) = startPly + number of moves`; `canMoveNow` = not frozen and (`first_move`: `firstMove.side == me`; `playing`: `turn == me`); `endedLongAgo` = ended, no open rematch, and (`endedAt` missing or > 120 s ago).

### 12.2 Actions and transitions

| Action | Guard | Result | Outputs |
|---|---|---|---|
| **replace** (`join`, `sync`, `snapshot`, `local`) | | state replaced; clears `needsSync`, `syncFailures`, `serverError`, `pending`, `optimistic`, `premove` and its toast; `animate=false` (`local` keeps the premove and toast, `animate=true`) | |
| replace `join` | | `joined=true`; `alreadyEnded=true` if `!sawEnd` and `endedLongAgo` | |
| replace `join` after a drop | `disconnectedAt` or `outbox` set | clears `disconnectedAt`, `restarting`, `outbox`. No outbox: toast `reconnected` if it was joined before | |
| … with an outbox | same ply, my move, still legal | move applied, `pending = outbox`, toast `reconnected{san}` | `game:move` with the **same** `clientMoveId`, `premove:false` |
| … with an outbox | otherwise | dropped, toast `rejected` | |
| **conn** down (`reconnecting`, `offline`) | | `disconnectedAt = first time`; drops the premove and its toast | |
| **conn** other | | only `conn` changes (`disconnectedAt` clears at the join) | |
| **event** | see 12.3 | | |
| **move** | player, no `pending`, `canMoveNow` | promotion without a piece → opens `promotion`; illegal → toast `illegal{text, reason}` | |
| … link not live | | becomes the `outbox` (ghost, not applied); a second one → toast `outbox_full` | |
| … link live | | applied at once; clears `view`, `selected`, `promotion`; own clock charged (12.4); opponent's open draw offer cleared | `game:move {ref, ply, uci, clientMoveId, premove:false}` |
| **moveAck** ok | `pending` matches | clears `pending`; `seq = max`; clocks and `clocksMs` from the ack | |
| moveAck ok | not matching (the broadcast came first) | `seq = max(state.seq, ack.seq)` | |
| moveAck refused, with `state` | `pending` matches | replace(`sync`); toast `rejected` unless `ended` | |
| moveAck refused, no `state` | `pending` matches | `pending` cleared; toast `rejected` unless `rate_limited`, `phase`, `ended` | `sync` |
| **moveTimeout** | still pending | | `sync` |
| **illegal** `{from,to}` | | toast `illegal` with the full sentence (14.6) | |
| **premove** set | player, not `BOT`, `playing`, not my turn, `view == null` | `premove` set, toast `premove_set{uci}` | |
| **premove** null | one is set | cleared; toast `premove_cancelled` when `reason == "cancelled"` | |
| **syncFailed** | | `syncFailures + 1`; at 3: `serverError = true`, toast `server_error` | |
| **view** `ply` | | null or ≥ live → live; else `max(startPly, ply)`, premove dropped; `flashBackToLive=false` | |
| **select**, **resign** open, **promotion** open/close | | set the field; closing a promotion with `cancelled` sets `promotionCancelled{square: from}` | |
| **toastClear** | | clears `toast` and `promotionCancelled` | |
| **drawOffer** | `playing`, no own offer open | in cooldown → toast `draw_cooldown{canOfferAtPly}`; else optimistic offer (unless the opponent's is open: then it is an accept) | `draw:offer` |
| **drawAnswer** accept | opponent's offer open | | `draw:accept` |
| **drawAnswer** decline | opponent's offer open | offer cleared, opponent's `canOfferAtPly = absPly + 4`, toast `draw_declined_self` | `draw:decline` |
| **rematchOffer** | `ended`, no own offer open | optimistic `{by: me, expiresAt: serverNow + 30 000, offersUsed: 1}`, or nothing when the opponent's is open | `rematch:offer` |
| **rematchAnswer** | opponent's offer open | accept: nothing; decline: optimistic clear | `rematch:accept` / `rematch:decline` |
| **rematchCancel** | own offer open | optimistic clear | `rematch:cancel` |
| **ready** | `study`, not ready yet | own `ready` set at once | `study:ready` |
| **confirmResign** | | `resignOpen=false` | `game:resign` |
| **abort** | | | `game:abort` |
| **cmdAck** | see 12.5 | | |

### 12.3 Events

`seq` rule first (5.2). Then:

| Event | Effect |
|---|---|
| `game:phase` | replaces `phase`, `study`, `firstMove`, `clocks`; copies `study.ready` to `players.*.ready` |
| `study:ready` | sets that side ready; clears `optimistic.ready` if mine |
| `move:applied`, own pending (same uci, `ply == pending.ply + 1 == absPly`) | clears `pending`, takes `clocks` and `clocksMs`, clears the draw offer if `drawOfferCleared` |
| `move:applied`, `ply != absPly + 1` or illegal here | `needsSync`, output `sync` (once) |
| `move:applied`, opponent | applied; if browsing, `flashBackToLive=true` and the view stays; then the premove fires (below) |
| `clock:sync` | replaces `clocks`, `frozen` (absent → null) |
| `presence:update` | sets `online`, `graceEndsAt`; toast `opp_disconnected{graceEndsAt}` or `opp_reconnected` only for the opponent, in `playing`, not frozen, on a change |
| `draw:offered` | `drawOffer = {by, ply: absPly}`; clears `optimistic.draw` if mine |
| `draw:declined` | clears the offer, sets the offerer's `canOfferAtPly`; toast `draw_declined` for the offerer |
| `draw:cancelled` | clears the offer |
| `game:ended` | `phase=ended`, `result`, `clocks`; clears offer, study, firstMove, frozen, toast, premove, outbox, promotion, resign sheet, optimistic; `sawEnd=true` |
| `game:result` | advances `seq`; the controller keeps ratings, tournament and review data for the result card |
| `rematch:offered` | sets `rematch` (`offersUsed + 1` when it is a new offerer) |
| `rematch:declined` | clears; toast `rematch_declined` if my offer was declined |
| `rematch:cancelled` | clears |
| `rematch:expired` | clears; toast `rematch_expired{reason}` |
| `rematch:started` | output `navigate /game/{newRef}` |
| `spectators:update` | `spectators = count` |
| `server:restarting` | `restarting = {restartAt}` |
| `game:error` | `serverError = true`, toast `server_error` |
| `game:snapshot` | replace(`snapshot`) |

**Premove firing**, in the same step as the opponent's move: if `phase == playing` and it is now my turn, clear the premove; if legal, apply it, set `pending` with `clientMoveId = "pm-{seq}-{uci}"` (`seq` of the opponent's move), switch `clocks.run` to the opponent locally, send `game:move` with `premove:true`; if illegal, toast `premove_cancelled{reason:"illegal"}`.

`clocksMs` update: keep the first `ply − startPly − 1` entries, then append the mover's clock.

### 12.4 Optimistic move and clocks

Only when `phase == playing`, `tc != null` and my clock runs:

```
left = remaining(clocks, me, serverNow)
clocks = { ...clocks, [me]: left + incrementMs, run: opponent, at: serverNow };  clocksMs += left + incrementMs
```

In `first_move` the clocks are not touched. `clientMoveId` = base36 counter + `-` + random base36, cut to 16 chars (`WEB/features/game/store.ts:47-53`).

### 12.5 Rollback of optimistic commands (`cmdAck`, line 843)

| Command | Ok ack | Refused ack |
|---|---|---|
| `draw:offer` | clears the slot | restore the previous offer; code toast |
| `draw:decline` | clears the slot | `no_offer`: keep; else put the offer back; code toast |
| `rematch:offer` | takes `expiresAt` from the ack | restore; `expired`, `not_allowed`, `not_found` → `rematchClosed=true` and toast `rematch_expired{reason: "unavailable" if not_allowed and the opponent is offline, else "closed"}`; other codes → code toast |
| `rematch:accept` | output `navigate`, `acceptedRematch:true` | `ended`, `phase` → `sync`; code toast |
| `rematch:decline` | clears | `no_offer`, `expired`: keep; else restore; code toast |
| `rematch:cancel` | clears | `no_offer`: keep; else restore; code toast |
| `study:ready` | clears | un-ready; code toast |
| `game:resign`, `game:abort`, `draw:accept` | nothing (the event ends the game) | `ended`, `phase` → `sync`; code toast |

"Code toast": `draw_cooldown` (also stores `canOfferAtPly`), `expired` → `rematch_expired{timeout}`, `paywall` → `rematch_paywall`, `draining`, `rate_limited`; `internal` → output `sync` without a toast.

### 12.6 Toast kinds

`bad`: `illegal`, `rejected`, `server_error` · `warn`: `premove_set`, `opp_disconnected`, `outbox_full`, `study_reconnect` · `good`: `rematch_accepted`, `opp_reconnected`, `reconnected` · all others `info`.

A toast clears after **4 s on screen** (`pair_cap` 12 s). Sticky until their cause ends: `premove_set`, `opp_disconnected`, `study_reconnect`, `already_ended`, `rematch_accepted` (`WEB/features/game/screen/GameToast.tsx`).

### 12.7 Controller duties (`WEB/features/game/live/useGameSocket.ts`)

1. Load `GET /api/games/{ref}`, create the store, take the `game` hold.
2. On every connect start a new join round: `game:join {ref, lastSeq}` with a **15 s** limit (a restarted server holds joins until its restore ends). A round that is not answered or is refused with another code sends `syncFailed` and is retried after 2 s while the link is live and `serverError` is false. Ignore answers of older rounds.
3. Join refused: `not_found`, `forbidden` → "Game Not Found" screen: "This game doesn’t exist or is no longer available. If a friend sent the link, it may have been cancelled before it started." (`WEB/components/system/NotFoundBody.tsx:21-24`); `not_member` → paywall with reason `expired`; `draining` → toast, then the retry of step 2.
4. Drop events whose `ref` is not this game (except `server:restarting`).
5. Run one `game:sync` at a time; skip it while the link is down; a failure sends `syncFailed`.
6. Move ack `rate_limited`: resend the same move up to 3 times, each after `min(1 s, retryAfterMs)`, only while it is still pending; after the third refusal feed the ack to the reducer.
7. A lost ack of any other command counts as `internal`.
8. `clock:ping` every 10 s (10.1).
9. "Reload Game" = `game:sync`; if that fails, load the snapshot from HTTP and start again.
10. On leaving the screen: `game:leave`, release the hold.
11. After the join, once, when the pair cap made the game casual: toast `pair_cap`.

### 12.8 Premove rules

- Targets while it is the opponent's turn: `premoveDests(fen, side)` (`GC/rules/chess.ts:223`). Piece patterns with **blockers ignored** and own pieces allowed as targets; sliders reach the whole line; king one step plus `g`/`c` file castling squares while the FEN has the right and the king is on its home square; pawn one or two forward and both diagonals.
- Tap a target after selecting, or drag. Tap the premoved piece again to cancel.
- A promotion premove opens the piece chooser first (`isPromotionMove`, line 147).
- Setting `board.premove`: `off`, `one` (default behaviour above), `three` (up to 3 queued: `WEB/features/settings/premove-queue.ts`; when one becomes illegal, drop them all). Highlight colour (critic, corrected): a premove square is `rgba(138,90,18,.38)` (`WEB/components/board/board.css:93`); `rgba(138,90,18,.28)` marks a move held while you reconnect (`WEB/features/game/screen/GameBoardArea.tsx:67-68`).

---

## 13. View state: every UI state

Source: `GC/client/viewState.ts`. `deriveViewState(store, serverNow)` returns `primary` (one of 55 states), `modifiers`, `zone`, `actions`, `bar`, `toast`, `status`, two player bars, `countdown`, `tick`, `result`, `board`, `draw`. Copy is not in it; section 14 maps codes to text.

### 13.1 Primary state: first match wins (line 306)

| # | Condition | `primary` |
|---|---|---|
| 1 | not joined | `loading` |
| 2 | spectator | `over_spectator` if ended, else `spectate` |
| 3 | `serverError` | `server_error` |
| 4 | ended | `alreadyEnded` → `already_ended`; toast `rematch_declined` → `over_rematch_declined`; toast `rematch_expired` → `over_rematch_expired`; rematch open → `over_rematch_sent` (mine) / `over_rematch_received`; else by method (13.2) |
| 5 | `waiting` | `waiting` |
| 6 | link down | `study_reconnect` in study, else `reconnecting` |
| 7 | restart hold: player, `playing`, `frozen` | `reconnecting` |
| 8 | `study` | `rematch_study` if `rematchOf`; ≤ 5 s left `study_last5`; else `study` |
| 9 | `first_move` of a rematch | mine: `rematch_your` once a ply is played, else `abort`; theirs: `rematch_first` |
| 10 | `first_move` | promotion open `promotion`; toast `illegal`; toast `rejected`; mine `abort`; theirs `their_move` |
| 11 | `playing` | in order: `promotion`, `resign_confirm`, `illegal`, `rejected`, `premove_cancelled`, `premove`, `draw_received`, `draw_sent`, `draw_declined`, `reconnected`, `opp_disconnected`, `opp_reconnected`, `viewing`, `bot`, `check`, `low_time` (own clock running < 10 s), `your_move` / `their_move` |

### 13.2 State table: trigger and copy

`{opp}` = opponent's display name, `{Colour}` = White or Black. Each state the reducer can produce has a golden file of the same name in `FX/socket/transcripts/`.

| State | Trigger | What the screen says |
|---|---|---|
| `loading` | before the join ack | zone "Loading game", skeleton bars, controls disabled. If the first join fails 3 times the reducer still says `loading` (with toast `server_error`) and the controller stops retrying until the next reconnect: a native app should then show the `server_error` zone with Reload Game |
| `waiting` | friend link not used yet | zone "Waiting for opponent"; "Send this link. The game starts with a 30 s study phase when they join." or "Send this link. The game starts when they join."; link field, Copy, Cancel Challenge; opponent bar "Not joined yet"; board dimmed |
| `waiting` + `staleAt` | friend took the seat, not connected | "Waiting for {name} to connect"; "{name} has joined. The game starts when they connect. If they haven't connected by {hh:mm}, it is cancelled automatically."; bar "Joined · not connected yet"; no link, no cancel |
| `study` | study phase | ring and countdown, "Study the position", position card, "Moves are locked while you plan. Then each side gets 30 s for a first move; clocks start once both have moved.", button "I’m Ready · Start When Both Are", then "Waiting for {opp}…" |
| `study_last5` | ≤ 5 s left | the same, countdown large, red, pulsing |
| `study_reconnect` | link down in study | study zone stays; toast "Reconnecting… the study timer keeps running." |
| `rematch_study` | study of a rematch | label "Rematch · study as {Colour}"; the offerer's toast "{opp} accepted. Colours swapped: you play {Colour}." |
| `abort` | my first move | ring 30 s, "Make your first move", "No move by then and the game is aborted, unrated."; status "Clocks start once both sides have made a first move."; button Abort |
| `rematch_first` | rematch, their first move | "{opp}’s first move"; Offer Draw disabled |
| `rematch_your` | rematch, I move second | status "Your first move as {Colour} starts both clocks." |
| `your_move` | playing, my turn | my bar "Your move" (+ " · +N material") |
| `their_move` | playing or first move, their turn | their bar "Thinking" with a pulsing dot |
| `premove` | premove queued | my bar "Premove queued"; toast "Premove set: {label}. Tap the piece again to cancel."; ghost on the board |
| `premove_cancelled` | cancelled or illegal when it came to fire | toast "Premove cancelled." |
| `check` | I am in check | bar "Check"; status in red "Check · block, capture or move the king"; king square marked |
| `illegal` | illegal drop | toast "That move isn’t legal: {reason}" (14.6); piece slides back |
| `promotion` | pawn to the last rank | piece chooser; bar "Promote"; status "Choose a piece · Esc puts the pawn back" (see 22.2: drop the Esc part) |
| `rejected` | server refused the move | toast "Move not accepted. The board is back in sync with the server." |
| `low_time` | own running clock < 10 s | bar "Low time", tenths on the clock, ten-second sound |
| `viewing` | browsing an earlier move | dark zone "Viewing {11.Bxb5+} · clock running", button Back to Live (flashes when a move arrives); board input off |
| `draw_sent` | my offer open | draw button "Offer Sent", disabled |
| `draw_received` | their offer open | bar "{opp} offers a draw", Decline / Accept; notify sound |
| `draw_declined` | my offer declined | toast "{opp} declined the draw. You can offer again in {N moves}." |
| `resign_confirm` | Resign… tapped | sheet "Resign this game?" with the stakes text (14.5), Keep Playing / Resign |
| `reconnecting` | link down while playing | amber ring, "Reconnecting…", "Reconnect within {0:24}", "Your clock is running. {san} is queued and will be sent when you’re back."; Reload Game after 25 s |
| `reconnecting` (restart) | `frozen`, or drop after `server:restarting` | "Server update", "Back in a few seconds · clocks are paused"; no countdown |
| `reconnected` | re-joined | toast "Back online." or "Back online. {san} was sent." |
| `opp_disconnected` | opponent offline | amber ring, "Opponent disconnected", "{opp} has {0:24} to return", "If they don’t come back in time, you win. Their clock keeps running." or "Your clock is running. If they don’t come back, you win."; toast "{opp} disconnected. They have {30\|10} seconds to reconnect." |
| `opp_reconnected` | opponent back | toast "{opp} reconnected." |
| `bot` | bot game | hint zone; Hint, Undo |
| `tournament` | not produced by the reducer | arena strip drawn by the screen (17.5) |
| `already_ended` | opened > 2 min after the end | zone "This game has already ended" + one line (14.5); review link, Back to Play, "New Challenge with {opp}" |
| `server_error` | 3 failed syncs or `game:error` | "Server error", "Lost sync with the game server", "Your last move is safe. Reload to fetch the current position.", Reload Game |
| `spectate` | watching | "{n} watching" (at least 1), "Moves only · sound quiet"; header "Watching · Blitz 5+3" |
| `over_checkmate_win` / `_loss` | checkmate | "Victory" "You won by checkmate" / "Defeat" "{opp} won by checkmate"; "Checkmate · move N" |
| `over_resign_win` / `_loss` | resignation | "{opp} resigned" / "You resigned"; "Resignation · move N" |
| `over_timeout_win` / `_loss` | flag | "You won on time" "{opp} ran out of time · move N" / "You lost on time" "Your clock ran out · move N" |
| `over_timeout_insufficient` | flag, no mating material | "Draw · timeout vs insufficient material" |
| `over_stalemate` | | "Draw by stalemate"; "Stalemate · move N" |
| `over_threefold` | | "Draw by repetition"; "Threefold repetition · move N" |
| `over_fifty` | | "Draw by 50-move rule"; "50 moves without a capture or pawn move · move N" |
| `over_insufficient` | | "Draw · insufficient material"; "King and bishop vs king · move N" |
| `over_agreement` | | "Draw agreed"; "Draw by agreement · move N" |
| `over_abandoned` | grace ran out | "You won · {opp} left the game" "Opponent did not reconnect within 30 s" / "You left the game" "You did not reconnect within 30 s" |
| `over_aborted` | aborted | "Game aborted"; see 14.5 |
| `over_spectator` | watched game ended | "Spectating · result", "White wins by checkmate", "{w} vs {b} · 17.Rd8#", Watch Another Game |
| `over_rematch_sent` | my rematch offer open | bar "Rematch offered · colours swap, you’ll play {Colour}", Cancel |
| `over_rematch_received` | their offer open | bar "{opp} wants a rematch · you’d play {Colour}", countdown, Decline / Accept |
| `over_rematch_declined` | | toast "{opp} declined the rematch." |
| `over_rematch_expired` | | toast (14.4) |
| `over_analysing`, `over_legend`, `over_tournament`, `over_guest` | never produced | slots of the result card (13.6) |

### 13.3 Zone, actions, bar

| Zone (first match, line 350) | Condition |
|---|---|
| `loading` | primary `loading` |
| `ended` | primary `already_ended` |
| `result` | ended |
| `error` | `serverError` |
| `reconnect` | link down and not in study, or restart hold |
| `disc` | opponent offline with `graceEndsAt`, `playing`, human game |
| `viewing` | browsing |
| `waiting`, `study` | the phase |
| `abort` | `first_move` (both sides see it) |
| `spect` | spectator |
| `coach` | bot game |
| none | otherwise (arena games draw the strip here) |

| Actions | Condition | Phone control bar |
|---|---|---|
| `disabled` | loading, or their first move | Offer Draw (disabled), More |
| `none` | `already_ended` | no bar |
| `over` | ended | Back, Next |
| `spect` | spectator | Back, Next, Flip |
| `waiting` | waiting | Offer Draw (disabled), More; no draw button once the friend joined |
| `study` | study | Moves Locked (disabled), More |
| `abort` | my first move | Abort, More |
| `bot` | bot game | Hint, Undo, More |
| `online` | playing | Back, Next, Offer Draw / Offer Sent, More |

The code's bar for `online` has both Back and Next (`WEB/features/game/screen/GameActions.tsx:305-352`); the phone design boards draw only Back, Offer Draw, More. **More** menu: Resign… (`online`, `bot`), Abort Game (`abort`, or bot with < 2 plies), Offer Draw (bot with ≥ 2 plies), Flip Board, "Sound · On|Off", Board settings.

Draw button disabled when: not a player, not `playing`, own offer open, `absPly < canOfferAtPly[me]`, or a bot game with < 2 plies.

Offer bar: `draw` (their offer, playing), `rematch_in`, `rematch_out` (ended).

(critic) A bot game's Rematch or New Game is a new `POST /api/games`; a non-member's answers 402, see `00-index.md` §6 item 1.

### 13.4 Player bar line

| Condition | Text |
|---|---|
| loading | skeleton |
| opponent not connected yet | "Not joined yet" / "Joined · not connected yet" |
| my link down, or opponent away in a restart | "Reconnecting…" |
| opponent offline while playing | "Disconnected" |
| study | "Ready"; mine "Study · moves locked"; theirs "Study"; rematch: "{Colour} · moves locked" / "{Colour} · study" |
| first move, mine | to move "Your move · clock not started", else "Clock not started" |
| first move, theirs | to move "Thinking"; before any ply "Clock not started", after one "Clock starts after your move" |
| playing, mine | first of "Premove queued", "Check", "Promote", "Low time", "Your move" |
| playing, theirs to move | "Thinking" |
| otherwise | "+N material" when ahead (P1 N3 B3 R5 Q9); "Your move · +N material" joins both |
| ended | tag WON / LOST / DRAW (none for an aborted game) |

### 13.5 Status line, countdown, board

- Status: the first that applies of choose-a-piece (chooser open), promotion cancelled, check (my turn, `playing`), selection hint (a square selected on my turn, `playing`). If none applies, a player in `first_move` sees the first-move note (`rematch_your_note` in state `rematch_your`).
- Modifiers, any combination: `check`, `premove`, `low_time`, `viewing`, `promotion`, `draw_received`, `draw_sent`, `reconnecting`, `opp_disconnected`, `resign_confirm`, `restarting`, `frozen`, `study_last5`, `flash_back_to_live`, `outbox`. `tick` = the side whose clock runs while `playing`.
- Countdown: `study` → `study.endsAt`; `first_move` → `deadlineAt`; `reconnect` → `disconnectedAt + 30 s` on the **device** clock (none during a restart); `grace` → `graceEndsAt`; `rematch` → `expiresAt` for the receiver.
- Board: my colour at the bottom (spectators: White); last move squares; check square; ghost piece for an outbox move or premove; dimmed while `waiting`. End badges: mated king `mate` and winner's king `win`; resigned king `flag`; draws `draw` on both kings.
- Input: `move` on my turn; `premove` in `playing` on their turn (human games); `none` when browsing, frozen, a move is pending, not joined, or watching.
- Animation: piece slide 180 ms, capture fade 120 ms, drag starts after 4 pt, dragged piece scaled 1.06. No slide right after a snapshot replace.

### 13.6 Result card (`WEB/features/game/screen/GameOverCard.tsx`)

Order: kind label, title, method line, rating line, then slots `rating, tournament, accuracy, bank, coach, legendTeaser, legend`, then buttons.

| Button | Shown when |
|---|---|
| Primary (critic, corrected): with `review-v3` on (the shipping state) the disabled "Analysing · N%", then "See What the Coach Thinks" (`coach` on) or "See Your Review", or "Open Review"; full table in `10` §7 and `08` §4 (`WEB/features/review/game-over/model.ts`). "Analyse Game" appears only while `review-v3` is off: do not build it | player, not aborted |
| Rematch | `FRIEND` or `ONLINE`, not aborted, no offer open, ≤ 60 s since the end, opponent online (value held steady 3 s), `rematchClosed` false |
| New Challenge with {opp} | the same games when Rematch is not possible, with the reason below: "The rematch window has closed" or "{opp} has left the game" (no reason after an abandonment) |
| New Game / Find Another Opponent | aborted, not arena; the second for `no_show` |
| New Link + Back to Play | stale friend cancel; New Link only for the creator (`friendSide != me`) |
| Watch Another Game | spectator; opens `live:list` |
| Share or Download This Game | Copy Link `{web origin}/game/{ref}`, Download PGN (`GET /api/games/{ref}/pgn`) |

"New Challenge" = `POST /api/challenges` with the same time control, start and rated flag, colours swapped, `rematchOf: ref`; answer `already_in_game` with a `gameRef` → open that game.

New Game targets: `ONLINE` → queue with the same preset, `legend` if the game had a position else `start`, random colour; `FRIEND` → Friend tab; `BOT` → Bot or Legend tab.

### 13.7 Phone layout

Design boards `V3iPhoneGame` (393 × 852) and `V3AndroidGame` (412 × 915). One column:

| Part | iOS | Android |
|---|---|---|
| Header: 44 × 44 back button, centred mono label | 44 | 48 |
| Opponent bar: 28 avatar, name 13, rating and sub 11 mono, clock chip 17 mono (min width 72, padding 4/10) | 44 | 46 |
| Board, full width | 393 | 412 |
| Own bar | 44 | 46 |
| Scroll area: zone, status line (15), move list, offer bar, toast | rest | rest |
| Control bar + safe area | 56 | 56 |

- Move list: 3 columns (34 / 1fr / 1fr), prefix moves greyed and not tappable, divider "Game starts here" in `#8a5a12`; past 200 plies a "Show Earlier Moves" button.
- Grace ring: 22 pt, stroke `#8a5a12`, radius 15 in a 36 box, circumference 94.25. Offer-bar buttons ≥ 44 pt.
- Colours: background `#faf9f6`, text `#1a1a1a`, primary `#3d3229`, secondary text `rgba(0,0,0,.62)`, border `rgba(0,0,0,.08)` / strong `.15`, amber `#8a5a12`, red `#a3412e`, green `#4f6b3a`, link blue `#0369a1`. Fonts Geist, Geist Mono, Instrument Serif (result title).
- Where a board's text and section 14 differ, section 14 wins.
- (critic) Build the player bar from the code, not from this table: avatar 32 (`WEB/components/board/PlayerBar.tsx:63`), clock 20 medium with min width 84 (`game.css:59`), 17 only when the stage is 620 or less tall (`game.css:348-349`). `05` §9.2 and §9.3 have these values. A running clock on amber or red prints white on the web; the apps print black in dark mode for contrast (`05` `onStatus`).

---

## 14. Game copy, sounds, accessibility

Strings are verbatim from `WEB/features/game/copy.ts` (typographic apostrophes). Buttons are Title Case, sentences are sentence case; labels in capitals are styled, not typed.

### 14.1 Buttons (line 56)

Offer Draw · Offer Sent · Hint · Undo · Abort Game · Abort · Flip Board · Flip · Moves Locked · More · Back · Result · Next · Previous Move · Next Move · Resign… · Sound · On / Sound · Off · Show Earlier Moves · Keep Playing · Resign · Decline · Accept · Cancel · Copy · Copied · Cancel Challenge · I’m Ready · Start When Both Are · Back to Live · Reload Game · Analyse Game · Back to Play · New Link · Rematch · Rematch · as {Colour} (bot) · New Challenge with {name} · Creating Challenge… · Restart · Starting… · New Game · Find Another Opponent · Watch Another Game · Back to Tournament · Share or Download This Game · Copy Link · Link Copied · Download PGN · Moves · Try Again · Use This Tab · More Below · Board settings

Accessible name of the More button: `More: Resign, Flip Board, Sound, Board settings` (exactly the items in it).

### 14.2 Status line

| Code | Text |
|---|---|
| `first_move_note` | Clocks start once both sides have made a first move. |
| `rematch_your_note` | Your first move as {Colour} starts both clocks. |
| `check` (red) | Check · block, capture or move the king |
| `choose_piece` | Choose a piece · Esc puts the pawn back |
| `promotion_cancelled` | Promotion cancelled · the pawn is back on {sq} |
| `selection_hint` | King selected · castling both ways is legal / King selected · castling long is legal / King selected · castling short is legal / {Piece} selected |

### 14.3 In-game chips (line 577)

| When | Text |
|---|---|
| restart announced | Server restarting in {0:42} · Games in progress will resume. Keep playing. |
| restart begun | Server restarting · Games in progress will resume. |
| token refresh failing | Auth… refreshing sign-in · retry in {0:03} |
| token back (3 s) | Signed in · game continues |
| app update waiting | Update ready · installs after this game |

"Restart begun" = the game is frozen, or `restarting` is set and (the link is down or `restartAt <= serverNow`) (`GC/client/viewState.ts` `restartStage`).

### 14.4 Toasts (line 246)

| Code | Text |
|---|---|
| `illegal` | That move isn’t legal: {reason} · fallback "That move isn’t legal. The piece went back." |
| `rejected` | Move not accepted. The board is back in sync with the server. |
| `premove_set` | Premove set: {label}. Tap the piece again to cancel. |
| `premove_cancelled` | Premove cancelled. |
| `draw_declined_self` | You declined the draw. |
| `draw_declined` | {opp} declined the draw. You can offer again in {1 move \| N moves}. |
| `draw_cooldown` | You can offer again in {1 move \| N moves}. |
| `rematch_declined` | {opp} declined the rematch. |
| `rematch_expired` `closed` | The rematch window has closed. Start a new challenge with {opp} instead. |
| `rematch_expired` `unavailable` | {opp} has left the game, so a rematch can’t be offered. Start a new challenge instead. |
| `rematch_expired` `left` / `timeout` | Rematch offer expired: {opp} left. / Rematch offer expired. |
| `rematch_accepted` | {opp} accepted. Colours swapped: you play {Colour}. |
| `rematch_paywall` | {opp} can’t play a rematch right now. |
| `opp_disconnected` | {opp} disconnected. They have {30 \| 10} seconds to reconnect. (10 when ≤ 11 s of grace were left at the event) |
| `opp_reconnected` | {opp} reconnected. |
| `reconnected` | Back online. / Back online. {san} was sent. |
| `outbox_full` | One move is already queued. |
| `server_error` | Something went wrong on the game server. |
| `rate_limited` | Slow down a little. |
| `draining` | The server is restarting. Try again in a minute. |
| `pair_cap` | Casual: you’ve played 3 rated games with them today. (`PAIR_RATED_CAP = 3`, `GC/rating/rules.ts:20`) |
| `study_reconnect` | Reconnecting… the study timer keeps running. |
| tap on a piece in the study phase | Moves are locked during the study phase |

- Moves left = `max(1, ceil((canOfferAtPly − absPly) / 2))`.
- Premove label: piece letter, `x` when the target is occupied, square (`Rxd7`, `Nf3`); pawn `e4` or `exd5`; king two files `O-O` / `O-O-O`.
- Bot-only: "Took back your last move." · "The engine declined the draw. You can offer again in {…}." · "Draw offered. The engine is thinking it over."

### 14.5 Result, resign and ended lines

| Item | Text |
|---|---|
| Kind label | Victory / Defeat / Draw / Result (neutral, aborted) / Spectating · result |
| `N` in "move N" | `floor((ply − 1) / 2) + 1` with the absolute ply; when no ply was played: "before the first move" in place of "move N" |
| Aborted | "Game aborted" + "{You aborted the game \| Aborted by {opp} \| Opponent didn't join \| No first move within 30 s} · not rated" |
| Stale friend game | label "Cancelled", "Challenge cancelled", "{Your friend \| You \| {opp}} joined but never connected, so it was cancelled after 30 minutes · not rated" |
| Stale, other modes | "Cancelled", "Game cancelled", "The game never started · not rated" |
| Timeout vs insufficient, second line | "Your clock ran out · move N" or "{opp} ran out of time · move N" |
| Insufficient material, second line | "King and bishop vs king · move N", "Only kings left · move N" |
| Spectator titles | "White wins by checkmate", "White wins by resignation", "White wins on time", "White wins · {loser} left", draws as for players, "Game aborted" |
| Rating line | "Blitz 1184 → 1192 (+8)"; minus is U+2212 `(−8)`; `(0)`; provisional after "1662?" |
| Resign title | Resign this game? |
| Resign body, rated | {opp} wins and you lose about {n} rating points. The coach will still review it. ("1 rating point"; `n = abs(stakes.loss)`) |
| … loss is 0 | {opp} wins and your rating stays the same. The coach will still review it. |
| … casual (`stakes: null`) | This game isn’t rated. The coach will still review it. |
| … `stakes` absent | {opp} wins. |
| Already ended | "{name} won by checkmate on move 17." with "by checkmate", "by resignation", "on time", "after the opponent left"; "Drawn by stalemate \| repetition \| the 50-move rule \| insufficient material \| agreement \| timeout vs insufficient material on move N."; "The game was aborted before both sides moved." |
| New Challenge failed | Couldn’t create the challenge. Try again. |
| No live games | No live games to watch right now. |

### 14.6 Illegal-move reasons (`GC/rules/explainIllegal.ts`; golden file `FX/rules/illegal-reasons.json`, 26 cases)

Check in this order; the first hit wins. Text follows "That move isn’t legal: ".

1. Not my turn: `it’s {opp}’s move.` 2. Their piece: `that’s {opp}’s piece.` 3. Own piece on the target: `your {piece} is already on {sq}.`
4. King two files from its home square (castling), in order: no rights at all `your king has already moved.`; not on this wing `that rook has already moved.`; pieces between `there are pieces between your king and rook.`; in check `you can’t castle out of check.`; crossed square attacked `you can’t castle through check.`; else `that would leave your king in check.`
5. Wrong pattern: `a knight moves in an L shape.` · `a bishop moves diagonally.` · `a rook moves along ranks and files.` · `a queen moves along ranks, files and diagonals.` · `the king moves one square at a time.` · `a pawn moves straight ahead and captures diagonally.` A diagonal pawn step to an empty square beside an enemy pawn: `en passant is only possible right after the pawn moves two squares.`
6. Blocked line: `the {piece} on {sq} blocks the {d-file | 4th rank | diagonal}.`
7. King safety: in check `your king is in check.`; pinned `the {piece} on {sq} is pinned to your king.`; else `that would leave your king in check.`
8. Fallback: `the piece went back.`

### 14.7 Sounds (`WEB/features/game/sound/events.ts`)

Eleven files in `WEB/public/sounds/{name}.webm`: `move capture castle check promote premove illegal tenseconds game-start game-end notify`. They are WebM/Opus. (critic) **Do not ship or convert them:** their origin is unknown (`ARCHITECTURE.md` R13). The apps use the new set in `packages/native-design/sounds`, with the same eleven names and triggers.

| Cue | When |
|---|---|
| move sounds | a new ply; first of check, promote, castle, capture, move. Opponent's moves at gain 0.7. At most 2 new plies per change; none after a snapshot replace |
| `game-start` | phase becomes `playing` |
| `game-end` | phase becomes `ended`; no other cue in that change. The only cue for spectators |
| `premove`, `illegal` | premove set; illegal toast |
| `notify` | draw or rematch offer arrives; opponent goes offline |
| `tenseconds` | own running clock falls below 10 s; once, armed again above 11 s |

Sound obeys the user's "Sound" setting. Haptics do not exist in the web app; if added, use the same table.

### 14.8 Screen readers (`WEB/features/game/announce.ts`)

| Priority | Text |
|---|---|
| polite | "You: knight takes f3, check." / "{name}: castles kingside." / "e8 promotes to queen, checkmate" |
| assertive | the opponent's move when it checks you; "{name} disconnected."; "Game over. Victory. You won by checkmate. Checkmate · move 17." |
| polite | "Connection lost. Reconnecting." / "Back online." / "Back online. {san} was sent." / "Ten seconds left on your clock." |

Board label: "Board. You are White." or "Board. You are watching." Clock label: "{name} clock 4:12, running". Clocks themselves are never live regions.

---

## 15. Matchmaking

### 15.1 Server (`GC/matchmaking/config.ts:40`, `WS/queue/Matchmaker.ts:142, 653`)

| Rule | Value |
|---|---|
| Rating range | ± 100, then ± 200 after 20 s |
| Preset merging inside bullet / blitz / rapid | after 20 s |
| Timeout | 60 s |
| Place kept after a disconnect | **3 s** |
| Same opponent again | not within 60 s |
| `startsAt` | match + 3 s |
| No-show | not connected 15 s after `startsAt` |
| `since` honoured | when ≤ 70 s old and the search is unchanged |
| Cooldown | 3 aborts or no-shows in 10 min → 5 min |

Other answers: `game:error {code:"internal", message:"Couldn't start the game. Try again."}` after 3 failed creations; `game:error {ref, code:"already_in_game"}` when a game of yours started elsewhere. A second device that joins sends `queue:moved` to the first.

### 15.2 Client machine: port `WEB/features/play/queue/queue-machine.ts:212-360`

Model: `state, join{poolKey, pool, preset, joinedAt, rating, range, widenAt, mergeAt, timeoutAt, studySeconds, preview, offsetMs, ackMs}, since, widened{range, merged}, held{until, seconds}, match{…event, offsetMs, receivedAt}, error{kind, code, gameRef?, retryAt?, detail?}, searchedMs, restarting, attempt, cancelledFrom`. Search states = `initializing`, `searching`, `widened`. `offsetMs = serverNow − deviceNow`.

| Event | From | To and effect |
|---|---|---|
| `ack_ok` | search | `widened` if already widened or `serverNow >= widenAt`, else `searching`; `since = joinedAt`; clears `restarting`, `error` |
| `ack_error` | search | `error`: `already_in_game` → kind `in_game`; `rate_limited` → `retryAt`; `not_member`, `paywall` → `paywall`; else `default` |
| `ack_timeout` | search | `error` default / `timeout` |
| `connect_failed` | `initializing` | `error` default / `connect` |
| `status` | `searching`, `widened` | `widened` with range and merged |
| `held` | `searching`, `widened` | stores `until`, seconds left |
| `matched` | all but `matched`, `creating`, `timeout`, error `moved` | `matched` (also from `cancelling` and `offline`: the game exists) |
| `timeout` | search | `timeout`, `since = null` |
| `moved` | search | `error` moved |
| `restarting` | search | `restarting = true` |
| `creation_failed` | search | `error` default, `since = null` |
| `cancel` | search, `error`, `offline`, `timeout` | `cancelling` |
| `offline` | search, or error default | `offline` |
| `online` | `offline` | `initializing`, `attempt + 1`, `since` kept |
| `retry` | `error`, `timeout` | `initializing`, `attempt + 1`, `since` kept except after a timeout; from `bot_failed` → `creating` |
| `bot_start` | `timeout`, error `bot_failed` | `creating` |
| `bot_failed` | `creating` | `error` bot_failed (with `retryAt` on a 429) |

Controller:

- Send `queue:join` on every connect and every new `attempt`, with `since` when set; at least 2 s apart. Ignore the ack of an older join.
- `rate_limited` with `retryAfterMs ≤ 2 s`: retry silently after `max(250, retryAfterMs)`.
- `not_allowed`: once, refresh the token and retry (2.3).
- `draining`: event `restarting`, retry after 3 s.
- No live link 10 s after start: `connect_failed`.
- Cancel: `queue:leave`, wait up to 2 s, leave the screen.
- Match: load the game, open it once, 1 s after `startsAt`. Keep the socket hold for 5 s so the game screen reuses it.
- Play Against Bot: `POST /api/games` with mode `BOT`, strength = nearest of 400, 800, 1200, 1600, 2000 (ties go lower), start `initial`, or the legend position being searched.

### 15.3 Queue copy (`QUEUE_COPY`, line 397)

| State | Eyebrow | Title | Body and buttons |
|---|---|---|---|
| `initializing` | Connecting | Joining the {Pool} pool… | Cancel Search |
| `searching` | Searching · {0:07} | Finding an Opponent | with a position: "Study the position while you wait. You’ll get another 30 s once you’re matched."; Cancel Search |
| `widened` | same | same | "Still looking. We widened the range to ±{200} so you get a game sooner." + merged: " Other {Pool} time controls can match you now." |
| held | | | "The only player waiting is the one you just played. You can be paired with them again in about {n} s, or with anyone new who joins." At 0: "… You can be paired with them again now." Unknown: "… again soon, or with anyone new who joins." |
| restarting | | | Server update · rejoining in a few seconds |
| `cancelling` | Cancelling… | Leaving the Queue | Back to Play |
| `error` default | Error | Couldn’t Join Matchmaking | "The game server didn’t answer. No game was started." Try Again |
| … `in_game` | Error | You Have a Game in Progress | "Finish that game first. You can search again once it ends." Return to Game (only with a `gameRef`), Back to Play |
| … `rate_limited` | Error | Couldn’t Join Matchmaking | "You aborted several games. You can queue again in {4:12}." Try Again, disabled until 0 |
| … `moved` | Error | Searching in Another Tab | "You started a search in another tab. Only one tab can search at a time." Search Here Instead |
| … `bot_failed` | Error | Couldn’t Start the Bot Game | "Couldn’t start the bot game. No game was started." Try Again, Back to Play; with a `retryAt` the countdown line above instead |
| … `paywall` | | | open the paywall |
| `offline` | Offline | You’re Offline | "Matchmaking needs a connection. We’ll rejoin the queue when you’re back." Back to Play |
| `timeout` | Searched for {1:00} | No Opponent Found | "Nobody near your rating is queuing for {Pool} {tc} right now. Play the same position against the engine, or try again." (no `{tc}` after a merge). Play Against Bot, Try Again, Back to Play |
| `creating` | Creating game… | Setting Up the Engine | |
| `matched` | Match Found | vs {name} {1212} | "You play {Colour} · Blitz 5+3 · rated"; position card with "Paris Opera, 1858 · White to move after 9…b5"; 44 pt ring; "Study Phase Starts In" or "Game Starts In" {3}; at 0 "Starting"; "30 s to study. Clocks start once both sides have moved." or "White moves first. Clocks start once both sides have moved."; "Opens the board by itself a second after the countdown."; Go to the Board; if `merged` and the preset differs from yours "Matched on your opponent’s time control"; if `pairCap` "Casual: you’ve played 3 rated games with them today." |

A held banner replaces the widened banner. Rows: Time "Blitz 5+3 · rated" (merged: "Blitz · 5+3 or similar"), Position "Standard start" or "Paris Opera, 1858", Rating "1084–1284 · ±100" (blank until the ack). My bar's second line: "You play White", "You play Black" or "Colour picked at the match"; after the match "{Colour} · you". Opponent bar: "Opponent" with "Searching", "Nobody found" or "—". Announce: "Match found. Study phase starts in 3 seconds." / "Match found. The game starts in 1 second."

Match on another device: toast "Match found in another tab", action Open Game.

---

## 16. Friend challenges

HTTP: `CT/http/registry/play.ts`, `CT/http/challenges.ts`. Copy: `WEB/features/play/challenge/challenge-copy.ts`.

### 16.1 Endpoints

| Call | Body / answer |
|---|---|
| `POST /api/challenges` (header `Idempotency-Key`: UUID v4) | `{startFrom:"start"\|"legend"\|"shared", positionSlug?, sharedCode?, tc: TcPreset, color:"white"\|"black"\|"random", rated (default true), rematchOf?}` → 201 `{code, url, expiresAt, challenge}` |
| `GET /api/challenges/{code}` (public) | `ChallengePublic` |
| `POST /api/challenges/{code}/accept` | `{gameRef, you, rated}`; 409 `already_started`, `own_link`, `already_in_game` (+`gameRef` = you are busy; without = the creator is); 410 `expired`, `cancelled`, `declined`, `creator_unavailable` |
| `POST /api/challenges/{code}/decline` | 204 |
| `DELETE /api/challenges/{code}` | 204; 403; 409 `already_started` |

`ChallengePublic = {code, status: open|accepted|expired|cancelled|declined|unavailable, creator{ref, username|null, displayName, initials ≤2, avatarUrl, rating, provisional}, tc{preset, initialSeconds, incrementSeconds, label ≤12, long ≤40, group}, rated, creatorColor, startFrom, position|null, studySeconds 0|30, expiresAt, createdAt (ISO), gameRef|null}`.

Code: 8 characters of `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (`GC/codes/challenge.ts:6-11`). Links live 24 h; 50 a day per user. Share URL `{web origin}/join/{code}`: register it as a universal link and an app link.

### 16.2 Creator's waiting screen

States: `waiting` → `joined` (on `challenge:accepted`; open the game after 1 s) · `expired` · `cancelled` · `error`; "copied" shows for 2 s. **No polling.** Refetch on foreground, after a resync, and after a disconnect of ≥ 5 s, because `challenge:accepted` is not stored.

| Item | Text |
|---|---|
| Title / eyebrow | Challenge a Friend / "Friend game · Blitz 5+3 · rated · from the start" (or "from {position}", then " · for @{user}") |
| Link | Your Link · Copy Link · Copied · "Link copied. Send it in any chat." · "Scan to join on a phone." · Share… |
| Share-sheet text | {name} challenges you to a {5+3} game on ReplayChess |
| Waiting | "The board opens for both of you when they join." · "Not joined yet" · elapsed `m:ss` since `createdAt` |
| Buttons | Tell me when they join · Cancel Challenge · Cancelling… · Go to the Board |
| Joined / declined | "Your friend joined" / "{name} declined. The link still works for someone else." |
| Expired | "Link expired" · "Challenge links last 24 hours. Nobody used this one." · Create a New Link |
| Cancelled | "Cancelled" · "The link no longer works. Your friend will see “This game doesn't exist”." · New Link · Back to Play |
| Create failed | "Error" · "Couldn't create the challenge. Nothing was sent." · Try Again |
| Cancel failed | offline "Couldn't cancel: you're offline. The link still works; try again when you're back online." · timeout "Couldn't cancel: the server didn't answer in time. The link still works; try again." · 5xx "Couldn't cancel: the server had a problem. The link still works; try again." · 429 "Couldn't cancel: too many tries. Wait a moment and try again." · other "Couldn't cancel. The link still works; try again." |

### 16.3 Accept screen

| State | Text |
|---|---|
| open | "Challenge · Blitz 5+3 · rated" · "{name} challenges you" · "From the standard start. You play White." or "From {name, event year}. You play Black. 30 s to study before the first move." or "Your colour is decided when you accept." · Accept Challenge, Decline · "Joining…", later "Still joining…" |
| unavailable | "This Game Doesn't Exist" · "It may have been cancelled, or the link is mistyped." |
| expired | "This Link Has Expired" · "Challenge links last 24 hours. Ask your friend for a new one." · Find Another Game |
| started | "Someone Else Joined First" · "{name}'s challenge is being played. You can watch it." · Watch the Game, Play Someone Else |
| own link | "Share This Link With a Friend" · "You created this challenge. It opens for whoever you send it to." · Back to the Link |
| signed out | "Sign In to Accept {name}'s Challenge" · "New Here? Start a 7-Day Free Trial" · "You'll come straight back to this challenge." |
| busy | you: "Finish your current game first." Return to Game · creator: "{name} is in another game right now. Try again when it ends." |
| other | "Challenge declined." · "Couldn't accept. Try again." |
| paywall | "Start your 7-day free trial to accept {name}'s challenge." · "Your membership has ended. Renew to play {name}." |

### 16.4 Legacy friend games

A `FRIEND` game in `waiting` with an empty seat (old `/join/{gameRef}` links) is cancelled with `POST /api/chess/cancel-game {gameReferenceId}`; 409 `already_started` means the friend has joined: `game:sync` now and again after 6 s. New native clients create challenges only through 16.1.

---

## 17. Arena tournaments: realtime part

Sources: `WEB/features/tournaments/{arenaStore,useTournamentRoom,standings,copy}.ts`, `WS/tournaments/TournamentPairer.ts`. Lists, details and join are HTTP and belong to the tournaments spec.

### 17.1 Pairing on the server

Players near in standings first: window `min(800, 100 + 25·floor(wait / 3 s))`; not a blocked user; not the last opponent unless both waited ≥ 15 s; colours balanced. A searching player who loses every socket keeps the place for 10 s.

### 17.2 Client state per arena: port `reduceArena`

| Action | From | To |
|---|---|---|
| `find` | `idle`, `matched` | `searching {since: now, pending: true}` |
| `find_ok` | `searching` | `pending = false`; takes the server's `since`, or keeps its own on a re-emit |
| `find_failed` | `searching` | `idle` |
| `cancel` | `searching`, `matched` | `idle` |
| `paired` | any | `matched {gameRef, color, opponent, positionLabel, autoNavAt: receivedAt + 5 000}` |
| `search_ended` | `searching` | `idle`; banner for `ended`, `moved`, `removed`; none for `cancelled`, `maintenance` |
| `in_game` | any | `in_game`; a server report of the same game leaves the `matched` card counting |
| `game_ended` | `in_game`, `matched` | `idle` |
| `watch_sync` (the watch ack's `me`) | | null: `searching` → `idle`; `inGameRef`: `in_game`; `searching`: `searching` with its `since`; else `in_game` → `idle` |

After a reconnect: if the client is `searching`, not pending, and `me` shows no search and no game, send `find_match` again and keep the timer. Open the game by itself after 5 s only while the arena screen is visible.

### 17.3 Room data

- `tournament:watch {slug}` on every connect. If `standingsVersion` differs from the one shown, wait a random 0 to 2 s, then refetch the standings with that minimum version.
- `standings_delta`: `version == held + 1` applies the rows; lower is ignored; higher refetches.
- "JUST JOINED" tag for 6 s. `ended` → results after 2 s (at once when not in a game). `cancelled` → back to the list with a notice.

### 17.4 Copy

"Finding an opponent near {rating} · {0:12}" / "Finding an opponent · {0:12}" · "Few players are searching. Keep waiting or come back later." · "Reconnecting… your search resumes" · "vs {name}" · "You play White · study starts in {0:05}" · "Your tournament game is ready" · "You’re playing {name}" · "Move {n} · your clock {t} · it keeps running" · "Arena pairing is paused for maintenance. Games in progress continue." · "You searched a moment ago. Try again in a few seconds." · "Reconnecting to the arena. Try Find Match again in a moment." · "You have a game in progress. Finish it first." · "Couldn’t start the search. Try again." · "Under 2 minutes left. Games that start now still count; the arena closes when they finish." · "Arena closed. Games in progress still count."

Search ended: "The arena has closed. Your final score: {n}." / "The arena has closed." · "You started a quick-match search, so this search stopped." · "You can’t search in this arena right now." Cancelled: "This tournament was cancelled: not enough players joined." / "This tournament was cancelled."

Buttons: Find Match, Cancel, Go to Game, Return to Game, Back to Arena, See Results.

### 17.5 In-game strip and result line (`WEB/features/game/screen/tournament.ts:55-154`)

- Strip while no other zone is active, from `state.tournament`: "18:42 · 3RD · 14 PTS"; without a place "{n} PLAYERS"; closed "ARENA CLOSED · THIS GAME STILL COUNTS".
- Result card: "+2 points · 3rd of 24 · 18:42 left in the arena", with "2× streak" when `fire`, "0 points · early draw (before move 10)", "the arena has closed"; "Counting the arena points…" until `game:result`; "This game was aborted. No points either way."; "This game did not count for the arena."; "Waiting for the last games".

---

## 18. Presence and live list

- Presence of a person needs a ticket: `GET /api/players/{username}/me` → `presenceTicket` (or null when hidden). Send `presence:watch`; a bad ticket is dropped without an error. Tickets live 10 min: fetch and watch again at 9 min and after every reconnect. At most 50 people per socket.
- `presence:state.activity.label` is ready to print; offer Watch when `spectatable`.
- `live:list` returns running, unfrozen games ordered by average rating, then spectators; at most 20. Classical games come under `rapid`. Refresh on demand, at most every 15 s. Row: "{w} {rating} vs {b} {rating}" / "{tc} · move N · N watching".

---

## 19. User events, notifications and push

### 19.1 What each user event does (`WEB/lib/realtime/handlers/*.ts`)

| Event | Client effect |
|---|---|
| `analysis:queued/progress` | update that game's review: append plies when `from` continues the held data; a gap → refetch once |
| `analysis:writing` | "writing" flag, dropped after 45 s without news |
| `analysis:done`, `failed` | done: refetch the review and the games list; later `queued`, `progress`, `failed` for a finished review are ignored |
| `analysis:batch`, `games:changed` | refresh the games list, at most every 10 s |
| `compare:ready`, `review:text_ready` | refetch that review |
| `import:*` | update the import progress; unknown `runRef` → refetch; `rate_limited` → "queued" with `retryAt` |
| `entitlement:changed` | replace the entitlement in "me", refresh the socket token |
| `bank:due_changed`, `mistakes:added`, `bankDue` anywhere | set the Train badge at once; refetch plan and lists at most every 30 s |
| `weakness:progress`, `weakness:ready` | update progress; ready → refetch weakness, today, home; `bumped` → dot on Train |
| `challenge:accepted` | open the waiting screen's game; elsewhere a toast |
| `prefs:updated` | refetch settings only when the held `version` is lower |
| `profile:updated`, `blocks:changed` | refetch profile / player card |
| `export:ready` | export status ready |
| `milestone:awarded` | achievement toast (once per `kind:key`), refetch milestones |
| `system:notice` | banner; gate online play (section 9) |

### 19.2 In-app toasts

| Event | Text | Action |
|---|---|---|
| `challenge:accepted` | {name} accepted your challenge | Go to the Board |
| `challenge:declined` | {name} declined. The link still works for someone else. | |
| `challenge:invited` | {name} challenges you to a new game (3+2) | Accept (join screen); stays 60 s |
| `queue:matched` on another device | Match found in another tab | Open Game |
| `tournament:starting_soon` | {name} starts in 5 minutes | Open Lobby |
| `tournament:paired` away from the arena | Your tournament game is ready | Go to Game |

### 19.3 Push today: web push only

- Table `PushSubscription` (`packages/db/prisma/schema.prisma:2484`): `endpoint`, `p256dh`, `auth`, `platform` (`web | ios_pwa | android | desktop`), `failures`, `disabledAt`.
- Routes `WEB/app/api/me/push-subscriptions/{route.ts, [id]/route.ts, [id]/test/route.ts}`. The body schema (`CT/http/notifications.ts:21-28`) is strict and needs an `https://` endpoint with VAPID keys, on allowed hosts only (`CT/http/notifications.plain.ts`).
- Sender `apps/analysis-worker/src/notify/{dispatcher,webpush}.ts`, rules `packages/domain/src/notify/dispatch-rules.ts`. Quiet hours 22:00 to 08:00; disabled after 5 failures.
- Kinds: `CHALLENGE` (lives 1 h), `TOURNAMENT_STARTING` (5 min), `TOURNAMENT_NEW`, `REVIEW_READY`, `MISTAKES_DUE`, `WEEKLY_PROGRESS`, `IMPORT_DONE`, `TRIAL_ENDING`, `PAYMENT_FAILED`, `PRODUCT_NEWS`, `ACCOUNT`, `TEST`.

**There is no storage for APNs or FCM tokens and no sender for them**, and no push exists for "match found", "arena game ready" or "opponent moved". See 22.1.

---

## 20. Mobile lifecycle

These rules are native design, derived from the server timings above; no code exists for them yet.

| Situation | Do |
|---|---|
| App to background during a live game | Do not close the socket. iOS: `beginBackgroundTask` for the ~30 s the system grants. Android: keep the process with a short foreground service only while a game is live |
| iOS suspends the app anyway | The server notices after ≤ 18 s, then gives 30 s grace: about **48 s** from suspension until `abandoned`; about 28 s for a player who already dropped 3 times. The clock keeps running all the time |
| Return to foreground | If no server ping was seen for 18 s, treat the socket as dead: reconnect at once without back-off, re-join, let `replace(join)` repair the state |
| Background during a search | The queue place is lost 3 s after the socket drops. Either hold the background task until the 60 s timeout, or cancel the search and say so |
| Background otherwise | Close the socket after the background task ends; on return connect and apply the resync rule (5.3) |
| Network change (Wi-Fi to cellular) | Reconnect at once; the outbox keeps one move |
| Screen lock during a live game | Keep the screen awake while `phase` is `study`, `first_move` or `playing` and the user is a player |
| App killed and reopened | `GET /api/games/{ref}` for the running game, then join. `queue:join` also answers `already_in_game` with the `gameRef` |
| Sign-out | Send `game:leave` / `queue:leave`, close the socket, drop the token |

---

## 21. Golden vectors and test plan

### 21.1 Reuse as they are

| Fixture | Use |
|---|---|
| `FX/socket/transcripts/*.json`, **50 files**, one per state the reducer can produce | the main cross-platform contract |
| `FX/rules/illegal-reasons.json`, 26 cases | 14.6 |
| `FX/pgn/rules/*.pgn`, `FX/perft/positions.json` | the chosen chess library |
| `CT/socket/fixtures/{analysis,queue,tournament,user}.ts` | decoder tests: export them to JSON |
| `packages/game-core/test/fixtures/glicko2-vectors.json` | only if ratings are previewed on the device |

Copy them into the native repo with a script; never edit them there.

### 21.2 Transcript format and replay (`GC/testing/golden.ts`, `CT/socket/test/transcript.ts`)

```
{ format: 1, state, number, status: "golden", summary, t0: 1793563200000,
  expect: { w?, b?, spectator?: { primary, modifiers?, zone?, actions?, toast? } },
  steps: [ {t, actor, snapshot} | {t, actor, send, payload, ack} | {t, to: [roles], event, payload} | {t, actor, local, args?} ] }
```

For each role in `expect`, with `now = t0 + step.t + shift`:

1. `snapshot` of this role → new store (`conn: connecting`, `joined: false`); a `BOT` snapshot also gets `replace(local)`.
2. `event` sent to this role → `event` action.
3. Join or sync ack → create the store if there is none (`conn: live`), then `replace(join)`, or `replace(sync)` for `game:sync`.
4. `game:move` → `move` then `moveAck`; with `premove: true` only `moveAck`, using the pending move's id.
5. Any other command → its optimistic action, then `cmdAck`.
6. `local`: `disconnect`, `reconnect`, `advance{ms}` (adds to `shift`), `select`, `premove`, `cancel_premove`, `drop_illegal`, `promotion_open`, `promotion_cancel`, `view_ply`, `back_to_live`, `open_resign_confirm`; `ack_timeout` and `sync_failed` both → `syncFailed`.
7. After the last step derive the view at the last `now` and compare with `expect` (a missing key is not checked).

The web runs the same files in `packages/game-core/test/viewState.test.ts:198`, `CT/socket/test/transcripts.test.ts` and the server's own suite.

### 21.3 Tests to translate

| File | Covers |
|---|---|
| `packages/game-core/test/client-reducer.test.ts` (18 tests) | optimistic move, ack before and after the broadcast, rejection, gap, premove, outbox, draw / ready / rematch rollback, three failed syncs, restart |
| `packages/game-core/test/viewState.test.ts` | badges, modifiers, countdowns, ghosts, result views |
| `WEB/features/game/live/useGameSocket.test.ts` (16) | join rounds, `rate_limited` resend, sync, failures |
| `WEB/lib/realtime/{connection,resync}.test.ts` | connection manager |
| `WEB/features/game/clock/serverClock.test.ts`, `packages/game-core/test/clock.test.ts` | clock offset, formats |
| `WEB/features/play/queue/queue-machine.test.ts` | the whole queue machine and its copy |
| `WEB/features/tournaments/{arenaStore,useTournamentRoom,standings}.test.ts` | arena |

### 21.4 Integration

`apps/web-socket/test/helpers.ts startServer()` starts the real server in memory, with no database, and mints test tokens. Run it on the CI machine and drive two native clients against it: a full game, a kill and re-join in each phase, a rematch, a restart (freeze and resume), a second device.

---

## 22. Backend changes, owner decisions, risks

### 22.1 Backend changes

| # | Need | Where | Must for launch |
|---|---|---|---|
| 1 | Native push tokens: a table (or new columns) for `kind apns \| fcm`, token, bundle or package id, environment, user, failures, disabled | new migration in `packages/db/prisma/migrations/` + `packages/db/prisma/schema.prisma` (beside `PushSubscription`, line 2484); grants in `packages/db/scripts/roles/{replay_app,replay_worker,socket}.p10.sql` | yes, if the apps send push |
| 2 | Register, list, delete and test a native token (critic: `POST` and `DELETE /api/me/push-devices`, R9, `10` §9.5; list and test stay on `push-subscriptions`) | `CT/http/notifications.ts` (`PushDeviceBody`), `CT/http/notifications.plain.ts` (`PUSH_PLATFORMS`), `CT/http/registry/account.ts`, `WEB/app/api/me/push-devices/route.ts`, `WEB/lib/notify/subscriptions.server.ts` | with 1 |
| 3 | APNs and FCM senders, dead-token handling | beside `apps/analysis-worker/src/notify/webpush.ts`, called from `dispatcher.ts`; env names in `ops/env/manifest.ts` | with 1 |
| 4 | `GET /api/games/{ref}` lacks three things the web page reads on the server: finished ratings, the pair-cap flag, the position slug | `WEB/app/api/games/[ref]/route.ts`, `CT/http/games.ts`, `CT/http/registry/games.ts`; reuse `WEB/lib/play/finished-ratings.ts:40`, `WEB/lib/play/pair-cap.server.ts:30` (today called in `WEB/app/(app)/game/[ref]/page.tsx:42-75`) | yes: rating line and "Casual" note |
| 5 | `queue:join` ignores maintenance | `WS/queue/Matchmaker.ts`, reusing `WS/system/notice.ts:72-80` | no: the client gates on `system:notice` |
| 6 | Time-critical push: match found, arena game ready | `WS/queue/Matchmaker.ts`, `WS/tournaments/TournamentPairer.ts` + new kinds in `CT/http/notifications.plain.ts` and `packages/domain/src/notify/dispatch-rules.ts` | owner decision |
| 7 | Accept `proto: "2"`, or allow the socket host as `Origin` | `WS/server/handshake.ts:82`, `WS/config/env.ts:220-224` | only if a stock Socket.IO library is chosen |

No change is needed for auth (Bearer works by the code; confirm it with one real request first), for the socket token, or for native clients with no `Origin`.

### 22.2 Owner decisions

1. Leaving the app during a live game: accept the ~48 s limit and warn the player, or raise the grace for mobile clients (a server rule that also affects web opponents).
2. Send push for "match found" and "arena game ready"?
3. Wording: "another tab" → "another device"; drop "· Esc puts the pawn back".
4. Phone control bar: with "Next" (as the code) or without it (as the design).
5. Haptics: not in the design today.
6. Accounts only the owner can open: Apple Developer Program (APNs key), a Firebase project (FCM), universal-link and app-link files on the production domain.

### 22.3 Risks

| Risk | Mitigation |
|---|---|
| iOS suspends the socket; a short app switch can lose a game | section 20; test on real devices early |
| Three platforms, one reducer: drift | the 50 transcripts run in every platform's CI |
| Own move can be confirmed by the broadcast or by the ack | handled by the port; keep the first two reducer tests |
| User events are lost while offline | resync rule 5.3 and refetch on foreground |
| Mobile carriers share IP addresses; limits are 500 sockets and 300 handshakes a minute per IP | watch the refusals after launch |
| An unknown command gets no ack | 5 s timeout on every command |
| Older app versions stay installed for months | keep protocol 2 additive; `upgrade_required` must lead to an "update the app" screen |
| Chess library differences (SAN, FEN en-passant square, threefold) | check against `FX/pgn/rules` and perft before choosing one |
