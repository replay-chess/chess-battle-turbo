# Socket protocol v2: commands and events

Generated from `@repo/contracts` (`packages/contracts/src/socket/{commands,registry}.ts`) by `packages/contracts/scripts/socket-events.ts`. Do not edit by hand: run `cd packages/contracts && npx tsx scripts/socket-events.ts > ../../docs/api/socket-events.md`.

Every command is acked (`{ ok: true, … }` or `AckError`); every command may also answer `internal` and `rate_limited`. Rooms are built only by `ROOM` (`socket/rooms.ts`). `sender` = only the socket that caused the event; `all-games` = every game and spectate room. Events without a listed emitter are sent by the socket server itself and can never be injected over `/internal/emit`. Budgets are serialised bytes (default 120 B).

## Commands (client → server)

| Command | Payload | Ack errors | Own window |
|---|---|---|---|
| `game:join` | `ref`, `lastSeq?` | `not_found`, `forbidden`, `draining` | 5 / 10 s |
| `spectate:join` | `ref` | `not_member`, `forbidden`, `not_found` | 5 / 10 s |
| `game:leave` | `ref` | — | shared bucket only |
| `game:sync` | `ref` | `not_found` | 2 / 1 s |
| `study:ready` | `ref` | `phase` | 2 / 1 s |
| `game:move` | `ref`, `ply`, `uci`, `clientMoveId`, `premove?` | `phase`, `ended`, `not_your_turn`, `stale_ply`, `promotion_required`, `illegal` | 10 / 1 s |
| `game:abort` | `ref` | `phase`, `not_allowed` | 1 / 1 s |
| `game:resign` | `ref` | `phase`, `ended` | 1 / 1 s |
| `draw:offer` | `ref` | `phase`, `draw_cooldown` | shared bucket only |
| `draw:accept` | `ref` | `no_offer` | 2 / 1 s |
| `draw:decline` | `ref` | `no_offer` | 2 / 1 s |
| `rematch:offer` | `ref` | `not_allowed`, `expired`, `draining` | shared bucket only |
| `rematch:accept` | `ref` | `no_offer`, `expired`, `paywall`, `not_member` | 1 / 1 s |
| `rematch:decline` | `ref` | `no_offer` | 2 / 1 s |
| `rematch:cancel` | `ref` | `no_offer` | 2 / 1 s |
| `clock:ping` | `c` | — | 1 / 1 s |
| `live:list` | `timeClass?` | `not_member` | 1 / 2 s |
| `session:refresh_token` | `token` | `unauthorized` | 1 / 10 s |
| `queue:join` | `tc`, `position`, `color`, `since?` | `not_member`, `already_in_game`, `draining`, `invalid`, `not_allowed` | 1 / 2 s |
| `queue:leave` | `{}` | — | shared bucket only |
| `presence:watch` | `targets` | `not_member`, `watch_limit` | 5 / 10 s |
| `presence:unwatch` | `userRefs` | — | shared bucket only |

The `queue:join` ack is a named size exception: ≤ 704 B (`QUEUE_JOIN_ACK_BUDGET`).

## Game events (socket server)

| Event | To | seq | Budget | Fields |
|---|---|---|---|---|
| `game:snapshot` | `sender` | yes | 3072 B | `v`, `ref`, `seq`, `serverNow`, `mode`, `rated`, `timeClass`, `tc`, `header`, `position`, `startFen`, `startPly`, `prefix`, `moves`, `clocksMs`, `fen`, `turn`, `inCheck`, `phase`, `study`, `firstMove`, `clocks`, `frozen`, `players`, `you`, `drawOffer`, `canOfferAtPly`, `rematch`, `spectators`, `result`, `bot?`, `rematchOf?`, `stakes?` |
| `game:phase` | `game`, `spectate` | yes | 220 B | `seq`, `ref`, `phase`, `study?`, `firstMove?`, `clocks` |
| `study:ready` | `game` | yes | 120 B | `seq`, `ref`, `side` |
| `move:applied` | `game`, `spectate` | yes | 224 B | `seq`, `ref`, `ply`, `uci`, `san`, `by`, `clocks`, `check?`, `premove?`, `drawOfferCleared?` |
| `clock:sync` | `game`, `spectate` | yes | 160 B | `seq`, `ref`, `clocks`, `frozen?` |
| `presence:update` | `game`, `spectate` | yes | 120 B | `seq`, `ref`, `side`, `online`, `graceEndsAt?` |
| `draw:offered` | `game` | yes | 120 B | `seq`, `ref`, `by` |
| `draw:declined` | `game` | yes | 120 B | `seq`, `ref`, `by`, `canOfferAtPly`, `implicit` |
| `draw:cancelled` | `game` | yes | 120 B | `seq`, `ref` |
| `game:ended` | `game`, `spectate` | yes | 320 B | `seq`, `ref`, `winner`, `method`, `ply`, `endedAt`, `finalFen`, `clocks`, `rated`, `abortedBy?`, `abortReason?` |
| `game:result` | `game` | yes | 288 B | `seq`, `ref`, `ratings`, `tournament`, `review` |
| `session:hello` | `sender` | no | 120 B | `bootId`, `useq`, `serverNow` |
| `rematch:offered` | `game` | yes | 120 B | `seq`, `ref`, `by`, `expiresAt`, `youPlay?` |
| `rematch:declined` | `game` | yes | 120 B | `seq`, `ref`, `by` |
| `rematch:cancelled` | `game` | yes | 120 B | `seq`, `ref`, `by` |
| `rematch:expired` | `game` | yes | 120 B | `seq`, `ref`, `by`, `reason` |
| `rematch:started` | `game` | yes | 200 B | `seq`, `ref`, `newRef`, `colors` |
| `spectators:update` | `game`, `spectate` | no | 120 B | `ref`, `count` |
| `game:error` | `sender` | no | 260 B | `ref`, `code`, `message` |
| `server:restarting` | `all-games` | no | 120 B | `restartAt`, `resumes` |

## Queue events (socket server, P9)

| Event | To | seq | Budget | Fields |
|---|---|---|---|---|
| `queue:status` | `sender` | no | 120 B | `widened`, `range`, `merged`, `group` |
| `queue:matched` | `user` | no | 512 B | `gameRef`, `you`, `opponent`, `preset`, `merged`, `rated`, `pairCap?`, `startsAt`, `serverNow` |
| `queue:timeout` | `sender` | no | 120 B | `searchedMs`, `poolKey` |
| `queue:moved` | `sender` | no | 120 B | `{}` |
| `queue:held` | `sender` | no | 120 B | `reason`, `until` |

## User-room events (`POST /internal/emit`)

| Event | To | seq | Budget | Emitted by | Fields |
|---|---|---|---|---|---|
| `test:echo` (not in production) | `user`, `game`, `spectate`, `tournament` | no | 300 B | `web` | `text`, `at?` |
| `analysis:queued` | `user` | no | 80 B | `web`, `wk` | `v`, `gameRef`, `position`, `etaSec` |
| `analysis:progress` | `user` | no | 400 B | `web`, `wk` | `v`, `gameRef`, `from`, `gradedPlies`, `totalPlies`, `evals`, `best`, `j`, `depthP50` |
| `analysis:writing` | `user` | no | 60 B | `web`, `wk` | `v`, `gameRef`, `at?`, `of?` |
| `analysis:done` | `user` | no | 480 B | `web`, `wk` | `v`, `gameRef`, `analysisVersion`, `accuracy`, `momentsCount`, `headline`, `coachLine`, `isClean`, `bank`, `bankAdded?`, `bankDue?` |
| `analysis:failed` | `user` | no | 192 B | `web`, `wk` | `v`, `gameRef`, `gradedPlies`, `totalPlies`, `failedAtPly`, `retryable`, `retryAt`, `code` |
| `analysis:batch` | `user` | no | 672 B | `web`, `wk` | `v`, `done`, `failed`, `queued`, `refs`, `bankAdded?`, `bankDue?` |
| `compare:ready` | `user` | no | 64 B | `web`, `wk` | `v`, `gameRef`, `status` |
| `games:changed` | `user` | no | 60 B | `web`, `wk` | `v`, `gameRef?` |
| `import:progress` | `user` | no | 192 B | `web`, `wk` | `v`, `runRef`, `provider`, `phase`, `seen`, `imported`, `total`, `analysed` |
| `import:finished` | `user` | no | 256 B | `web`, `wk` | `v`, `runRef`, `provider`, `imported`, `skipped`, `total`, `newGames`, `analysisQueued`, `analysed`, `firstReviewGameRef` |
| `import:failed` | `user` | no | 192 B | `web`, `wk` | `v`, `runRef`, `provider`, `code`, `retryAt`, `imported`, `total` |
| `entitlement:changed` | `user` | no | 640 B | `web` | `v`, `entitlement`, `subscriptionUpdatedAt`, `paymentFailed?`, `cause?` |
| `bank:due_changed` | `user` | no | 120 B | `web`, `wk` | `v`, `bankDue`, `dueRaw`, `total`, `nextAt` |
| `mistakes:added` | `user` | no | 120 B | `web`, `wk` | `v`, `games`, `added`, `cardsAdded`, `total`, `bankDue` |
| `weakness:progress` | `user` | no | 180 B | `web`, `wk` | `v`, `pct`, `step`, `etaSec`, `stalled`, `analysed`, `target`, `importDone`, `importTotal` |
| `weakness:ready` | `user` | no | 160 B | `web`, `wk` | `v`, `snapshotKey`, `status`, `version`, `bumped`, `topLabel` |
| `review:text_ready` | `user` | no | 120 B | `web`, `wk` | `v`, `gameRef`, `color`, `status`, `promptVersion` |
| `challenge:accepted` | `user` | no | 120 B | `web` | `v`, `code`, `gameRef`, `by` |
| `challenge:declined` | `user` | no | 96 B | `web` | `v`, `code`, `by` |
| `challenge:invited` | `user` | no | 112 B | `web` | `v`, `code`, `from`, `tc` |
| `prefs:updated` | `user` | no | 32 B | `web` | `v`, `version` |
| `profile:updated` | `user` | no | 120 B | `web` | `v`, `fields`, `private?` |
| `blocks:changed` | `user` | no | 64 B | `web` | `v`, `username`, `blocked` |
| `export:ready` | `user` | no | 96 B | `web`, `wk` | `v`, `jobRef`, `expiresAt` |
| `milestone:awarded` | `user` | no | 384 B | `web`, `wk` | `v`, `kind`, `key`, `title`, `detail` |

## System events (socket server, signed ops broadcast, P11)

| Event | To | seq | Budget | Fields |
|---|---|---|---|---|
| `system:notice` | `all-sockets` | no | 640 B | — |

## Presence events (socket server, to ticket-holding watchers, P10)

| Event | To | seq | Budget | Fields |
|---|---|---|---|---|
| `presence:state` | `watchers` | no | 192 B | `userRef`, `online`, `activity?` |

