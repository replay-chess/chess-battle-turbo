# Performance tests (k6 and the phase results)

k6 scenarios, their committed results and the regression comparison. There is no dedicated perf environment any more:
the old EC2 box, its scripts and the separate perf Vercel project and Neon database were retired in Phase 13 (plan §3.3,
OPT §9.6). k6 runs against:

| Target | When | How |
|---|---|---|
| a local build or the local stack | every phase, stage A | the scenario sections below (`SMOKE=1` variants, loopback URLs) |
| the dev deployment and the dev OCI box | once per phase, stage B (owner) | `perf-tests.yml` (dispatch) or a laptop run; `VERCEL_AUTOMATION_BYPASS_SECRET` for the Vercel Security Checkpoint |
| the production OCI boxes on the **rehearsal** branch, before they go live | Phase 13 R#2 only (§"Phase 13") | the rehearsal lane `next.playchess.tech` / `ws-next.playchess.tech`, never live production |

k6 never runs against live production, `PERF_AUTH_BYPASS` never on a production build (production refuses it at module
load), and no run touches a database with real member data other than the rehearsal branch. Every run's JSON summary is committed as
`perf/results/p<NN>-<scenario>-<sha>.json`; tokens and manifests (`perf/k6/setup/*-manifest.json`) are gitignored and never
printed.

```sh
cd perf/k6 && pnpm run build      # esbuild → perf/k6/dist/<scenario>.js
```

## Phase results and `compare.ts` (phase-01 plan §12.8, §12.9; CT X18)

k6 runs only against the dev deployment (or a local build), never production. Every phase commits its k6 summaries as data:

- `perf/results/p<NN>-<scenario>-<sha>.json`: the summary of one run (`RESULT_FILE`, or `k6 run --summary-export=…`). Phase 1's scenario is `me` (`perf/k6/src/scenarios/me.ts`: `GET /api/me` p95 < 150 ms cold, 304 rate > 95 % with `If-None-Match`).
- `perf/compare.ts`: compares the newest result of the current phase with the newest of an earlier phase for the shared scenarios (`me`, `api-read-mix`, `ws-ramp`, `train-session`) and fails on a regression above 15 % in p95/p99 duration, failure rate, `ws_connecting` or iteration time. The first phase that runs a scenario has nothing to compare and passes.

```sh
cd perf/k6 && pnpm run build
# me.ts mints its own Clerk session tokens through the DEVELOPMENT instance's Backend API
CLERK_SECRET_KEY=sk_test_… ME_USER_EMAILS=<E2E user emails> \
  RESULT_FILE=../results/p01-me-$(git rev-parse --short HEAD).json k6 run dist/me.js
cd ../.. && pnpm exec tsx perf/compare.ts --phase 1          # or --current a.json --baseline b.json
```

The dev deployment answers bursts from scripts with the Vercel Security Checkpoint (403 `x-vercel-mitigated: challenge`). Set `VERCEL_AUTOMATION_BYPASS_SECRET` (Vercel → Deployment Protection → Protection Bypass for Automation) before a k6 run against it.

## Phase 2: socket protocol v2 (phase-02 plan §9.6, §12.8)

`perf/k6/src/lib/protocol-v2.ts` speaks protocol v2 (engine.io 4 + socket.io with `auth: {token, proto: 2}` in the CONNECT packet, acked commands `42<id>[…]` → `43<id>[ack]`) over `k6/websockets`, which needs a k6 build that ships `k6/websockets` (tested with `grafana/k6:latest` = v2.3.0; v1.2.3 and older only have `k6/experimental/websockets`). Each game is a fixture game (`G-THREEFOLD`: initial position, 5+0, no study) between two seats of one VU; White's socket keeps the board, the side to move plays a random legal move every `moveEveryMs` and resigns after `maxPlies`. `ws_move_duration` = `game:move` → ack.

Tokens are never minted inside k6. `perf/k6/setup/v2-manifest.ts` creates the games through the app's writers and mints one token per seat with the target server's `SOCKET_TOKEN_SECRET`; tokens live 15 minutes, so mint right before the run. The manifest (`setup/v2-manifest.json`, mode 600) is gitignored and never printed.

```sh
cd apps/web && set -a && . ./.env.test && set +a && cd ../../perf/k6 && node esbuild.config.mjs
npx tsx setup/v2-manifest.ts --games 25 --ws ws://host.docker.internal:3002 --env test --out setup/v2-manifest.json
docker run --rm --add-host=host.docker.internal:host-gateway -v "$PWD":/k6 -v "$PWD/../results":/results -w /k6/dist \
  grafana/k6:latest run ws-ramp.js -e SMOKE=1 -e MANIFEST=../setup/v2-manifest.json \
  --summary-export /results/p02-ws-smoke-local-$(git rev-parse --short HEAD).json
```

| Scenario | Where | Load | Gates (client) | Server gates (read from `/internal/metrics` and Sentry) |
|---|---|---|---|---|
| `ws-ramp.js -e SMOKE=1` | local socket (:3002, `APP_ENV=test`) | 25 games = 50 sockets, joins spread over 7.5 s, 1 move/s, 12 plies | connections > 99 %, completion > 95 %, move RTT p95 < 100 ms | — |
| `ws-ramp.js` | dev OCI box from a GitHub runner, once per phase, after the Neon split (owner, stage B) | 250 → 2,000 sockets (125 → 1,000 games), 1 move / 5 s per game, 15 min | connections > 99 % and move RTT p95 < 250 ms (`abortOnFail`) | `ws.move_latency_ms` p95 < 5 ms, `ws.loop_lag_ms` p99 < 20 ms, RSS < 1 GB, 0 `ws.persist.fail`, ≤ 1 checkpoint per 10 plies per game |
| `ws-games.js` | any | `GAMES` games, 1 move / `MOVE_EVERY_MS` | move RTT p95 < `RTT_MS` + 50 ms | — |

For the dev-box run, mint the manifest with `--env dev --ws wss://ws-dev.80-225-200-210.sslip.io` and the dev socket's `SOCKET_TOKEN_SECRET` (owner), record Vercel usage and Neon CU-h before and after through their usage APIs, and commit the summary as `perf/results/p02-ws-ramp-<sha>.json`.

**Results**

| Date | Run | Result |
|---|---|---|
| 2026-11-06 | `p02-ws-smoke-local-a8798c9.json`: local smoke, uncommitted P2 tree on a8798c9, socket on this machine against the Neon dev branch (`connection_limit=3`) | 50/50 sockets, 25/25 games, 300 moves; move RTT avg 2.4 ms, p95 5 ms, max 8 ms; connect p95 6 ms. **Pass.** |
| 2026-11-06 | same, all 25 games joining at once (no stagger) | 7/25 joins failed `internal`: the socket's game load exceeded its 8 s budget with 50 first joins queued on a 3-connection pool to Neon (WP-D follow-up: coalesce or widen the pool before the dev-box ramp; a deploy restore is the same burst). |

## Phase 3: worker throughput and co-location (phase-03 plan §9.1, §12.7)

Both gates run on the dev VM against the dev branch (stage B), with the worker deployed:

```bash
# Once, from a machine with the dev branch's DIRECT_URL (guarded: the dev branch or a local Postgres only):
pnpm --filter @repo/db exec tsx seed/bench.ts --apply            # the bench member + 60 games, average ~60 plies

# Throughput: ≥ 60 games/hour, 0 failed, 0 per-game emits at BACKLOG; the cache hit ratio and nps are reported.
ssh -i ~/.ssh/oci_deploy deploy@80.225.200.210 \
  'cd /opt/replay-chess && docker compose exec -T analysis-worker node dist/worker-flood.cjs --out /tmp/p03-worker-throughput.json'
# copy /tmp/p03-worker-throughput.json to perf/results/p03-worker-throughput-<sha>.json

# Co-location: socket loop lag p99 < 50 ms while the worker runs flat out (else P3-D8's fallback to cpus: 0.5).
#   1. on the VM, start the flood with the socket probe (it samples GET /internal/load every 5 s, signed wk):
docker compose exec -T analysis-worker node dist/worker-flood.cjs --colocation --out /tmp/p03-colocation.json
#   2. at the same time, from a GitHub runner or the laptop, the P2 ramp against the dev socket (250 → 1,000 sockets):
npx tsx setup/v2-manifest.ts --games 500 --ws wss://ws-dev.80-225-200-210.sslip.io --out setup/v2-manifest.json
k6 run dist/ws-ramp.js -e MANIFEST=../setup/v2-manifest.json --summary-export ../results/p03-ws-ramp-colocation-<sha>.json
```

`worker-flood` exits 1 when a gate fails and lists why. Locally (Docker stack, fake or native engine):
`pnpm --filter analysis-worker exec tsx scripts/worker-flood.ts --games 6` with the worker's env file sourced.

## Phase 4: import status, connected accounts, onboarding PATCH (phase-04 plan §9.7, §12.9)

| Scenario | Users | Load | Gates |
|---|---|---|---|
| `import-status.js` | members with linked accounts (pool users reset to `connected-both`) | `IMPORT_VUS` (50) poll ACC-7 every 2–3 s with `If-None-Match` | `server_total` p95 < 100 ms (`abortOnFail`), ≥ 95 % 304, 0 errors |
| `accounts.js` | the same | `ACCOUNTS_VUS` (30) revalidate ACC-1 every 3–5 s | `server_total` p95 < 150 ms (`abortOnFail`), ≥ 90 % 304, 0 errors |
| `onboarding-patch.js` | users at Plan (`onboarding-plan`), one per VU | `ONB_VUS` (10), one PATCH every 1.2–1.8 s (under the 60 / 60 s limit) | `server_total` p95 < 150 ms (`abortOnFail`), 0 errors |

```sh
# personas (dev branch or a local Postgres only; scripts/dev/personas.ts refuses anything else)
cd apps/web && npx tsx scripts/dev/personas.ts --reset 1 --persona connected-both   # also 2; 3–4 with onboarding-plan
cd ../../perf/k6 && pnpm run build
k6 run -e WEB_APP_URL=https://<dev url> -e IMPORT_USER_EMAILS=<pool logins> dist/import-status.js \
  -e RESULT_FILE=../results/p04-import-status-$(git rev-parse --short HEAD).json      # CLERK_SECRET_KEY (sk_test_) in the env
```

`setup()` mints its warm-up token for the first user itself (`mint`), because setup runs outside any VU (`__VU` = 0).
The `/api/me` regression stays `me.js` (p95 < 150 ms with the P4 joins).

**Results**

| Date | Run | Result |
|---|---|---|
| 2026-11-12 | `p04-import-status-local-05b90fb.json`, `p04-accounts-local-05b90fb.json`, `p04-onboarding-patch-local-05b90fb.json`: local smoke (6 / 6 / 2 VUs, 40 s) against the P4 test build (`next start`) on Docker Postgres 17, k6 0.57 in Docker | import status p95 9.9 ms server, 100 % 304; accounts p95 10.4 ms server, 100 % 304; onboarding PATCH p95 11.5 ms server; 0 errors. **Pass** (smoke only: the dev run with 50 VUs is stage B). |

## Phase 5: training sessions and the member read mix (phase-05 plan §9.6, §12.6)

| Scenario | Users | Load | Gates |
|---|---|---|---|
| `train-session.js` | members with a bank (pool users reset to `bank-member`) | `TRAIN_VUS` (20) for `TRAIN_DURATION` (5m): W2 (a bank practice session, then a 10-puzzle session) → W1 per item after 3–6 s, 20 % as batches of 5 → the last applied batch replayed → W4 | W1 p95 < 150 ms, W2 BANK p95 < 250 ms, W2 PUZZLES p95 < 400 ms (run on a fresh deployment: cold shard LRU), replays 100 % `duplicate`, 0 errors |
| `api-read-mix.js` | the same | `MIX_RATE` (30/s) for `MIX_DURATION` (3m): `/api/me` 40 %, `/api/train/today` 15 %, `/api/home` 10 %, `/api/me/badges` 10 %, `/api/train/bank` 10 %, `/api/import/status` 15 % | R1 (`train/today`, `home`) server p95 < 100 ms and end to end < 250 ms; the bank page server < 160 ms, end to end < 400 ms; 0 errors |

VUs share members round-robin, so with fewer members than VUs two VUs can grade the same card: the later grade is a
`conflict` (counted in `attempt_conflicts`, not an error; the outbox drops it the same way). Never production; before a
dev run check the `replay-chess-dev` usage page and skip the run above 60 % of any Hobby quota (feasibility F-VER-2).

```sh
cd apps/web && for n in 1 2 3 4; do npx tsx scripts/dev/personas.ts --reset $n --persona bank-member; done
cd ../../perf/k6 && pnpm run build
k6 run -e WEB_APP_URL=https://<dev url> -e TRAIN_USER_EMAILS=<pool logins> dist/train-session.js \
  -e RESULT_FILE=../results/p05-train-session-$(git rev-parse --short HEAD).json      # CLERK_SECRET_KEY (sk_test_) in the env
k6 run -e WEB_APP_URL=https://<dev url> -e MIX_USER_EMAILS=<pool logins> dist/api-read-mix.js \
  -e RESULT_FILE=../results/p05-api-read-mix-$(git rev-parse --short HEAD).json
cd ../.. && pnpm exec tsx perf/compare.ts --phase 5
```

**Results**

| Date | Run | Result |
|---|---|---|
| 2026-11-14 | `p05-train-session-local-0b44741.json`: local smoke (2 VUs, 60 s, one `bank-member` pool user) against the P5 test build (`next start`) on Docker Postgres 17, puzzle shards from the CI shard server (:4012), k6 0.57 in Docker | W1 p95 55.0 ms, W2 BANK p95 77.7 ms, W2 PUZZLES p95 38.9 ms (warm), replays 100 % duplicate, 0 errors. **Pass** (smoke only: the dev run with 20 VUs on a fresh deployment is stage B). |
| 2026-11-14 | `p05-api-read-mix-local-0b44741.json`: local smoke (5/s, 40 s, same member and build) | `/api/train/today` p95 27.9 ms client / 12.9 ms server; `/api/home` 42.6 / 27.8 ms; `/api/train/bank` 39.4 / 25.4 ms; `/api/me` 24.7 ms; `/api/me/badges` 27.1 ms; `/api/import/status` 26.5 ms; 0 errors. **Pass** (smoke only: 30/s on dev is stage B). |

## Phase 7: the coach (phase-07 plan §12.7)

| Scenario | Users | Load | Gates |
|---|---|---|---|
| `coach-sse.js` | members with analysed games (the P3 review seed), **one per concurrent stream** | `stream`: `COACH_SSE_START_VUS` (10) → `COACH_SSE_MAX_VUS` (50) over `COACH_SSE_RAMP` (5m) + `COACH_SSE_HOLD` (1m), CO-3 typed questions read to the end, then the same body again (`replay`: same clientId, served from the stored row); `abort`: `COACH_ABORT_VUS` (20 %) members of their own hang up 1.5 s into a `slow` answer | first frame p95 < 400 ms, replay first frame p95 < 300 ms, `Server-Timing: prestream` p95 < 120 ms, `http_req_failed{scenario:stream}` < 1 %, 0 stream errors, every aborted row `aborted` within 2 s and not counted |
| `coach-context.js` | the same | `COACH_CONTEXT_RATE` (30/s) for `COACH_CONTEXT_DURATION` (3m): CO-1, 80 % game threads, 20 % general | p95 < 150 ms (game and general), 0 errors |
| `engine-analyse.js` | none (internal HMAC, kid `opswk`, `ENGINE_KEY`) | `ENGINE_RATE` (2/s) for `ENGINE_DURATION` (5m) of `POST /engine/analyse` while the worker drains a 50-game analysis backlog | p95 < 1.2 s, 0 errors, `busy` (503) < 5 %; the socket loop lag (p99 < 100 ms) is read at the same time with the Phase 3 co-location probe |

The target answers with the **mock** LLM provider: `COACH_LLM_PROVIDER=mock`, or `PERF_AUTH_BYPASS=true`, which makes
the web refuse `openrouter` (a load test can never spend money). Two product rules shape a run:

- A member streams **one answer at a time** (409 `in_flight`, the `coach_messages_streaming_key` index), so the number
  of concurrent streams is the number of members. VU ids are numbered across both scenarios, so collision-free
  streams need `COACH_SSE_MAX_VUS + COACH_ABORT_VUS` members in `COACH_USER_EMAILS` (the plan's run: 50 + 10 = 60),
  plus the abort scenario's own members in `COACH_ABORT_USER_EMAILS`. With fewer, VUs share members and the
  collisions are counted in `coach_in_flight`, not as errors.
- The fair-use limits (`COACH_LIMITS`: 5 a minute, 30 a day per member) still apply. Raise `COACH_LIMIT_BURST`,
  `COACH_LIMIT_MEMBER_DAY`, `COACH_LIMIT_MEMBER_MONTH` and `COACH_DAILY_BUDGET_FLOOR_USD` on the target for the run
  window and put them back after; 429s are counted in `coach_rate_limited`.

The plan's paced answer (4 sentences over ≈ 6 s) and the abort scenario use the mock's `slow` fault: `COACH_FAULT=slow`
plus `E2E_TEST_TOKEN`, honoured only where test hooks are on (dev, test). Without the token the abort scenario is
skipped. Never production; before a dev run check the `replay-chess-dev` usage page and skip above 60 % of any Hobby
quota; at most two `coach-sse` runs in the phase. Record the Vercel GB·s per stream from Usage / Observability after
the run (plan §12.7 "Vercel memory").

```sh
cd perf/k6 && pnpm run build
k6 run -e WEB_APP_URL=https://<dev url> -e COACH_USER_EMAILS=<60 members> -e COACH_ABORT_USER_EMAILS=<10 others> \
  -e COACH_FAULT=slow -e RESULT_FILE=../results/p07-coach-sse-$(git rev-parse --short HEAD).json dist/coach-sse.js
  # CLERK_SECRET_KEY (sk_test_), E2E_TEST_TOKEN and VERCEL_AUTOMATION_BYPASS_SECRET in the env
k6 run -e WEB_APP_URL=https://<dev url> -e COACH_USER_EMAILS=<members> \
  -e RESULT_FILE=../results/p07-coach-context-$(git rev-parse --short HEAD).json dist/coach-context.js
# On the worker box (or through its tunnel), with ENGINE_KEY = the opswk key of the worker's ring (never printed):
k6 run -e WORKER_URL=<worker origin> -e RESULT_FILE=../results/p07-engine-analyse-$(git rev-parse --short HEAD).json dist/engine-analyse.js
```

**Results**

| Date | Run | Result |
|---|---|---|
| 2026-11-18 | `coach-sse`: local smoke (4 → 12 streams over 90 s + 30 s hold, 13 members, `COACH_FAULT=slow`, 1 abort VU with a member of its own) against the P7 test build (`next start`, mock provider, fair-use limits raised) on Docker Postgres 17 (the P3 review seed for each member), k6 0.57 in Docker | first frame p95 133.3 ms, replay first frame p95 163.6 ms, prestream p95 51.9 ms, whole stream p95 4.46 s; 284 verified answers, 0 stream errors, 0 in flight; 19 of 19 aborts `aborted` within 2 s and not counted. **Pass** (smoke only: 50 streams on dev is stage B). |
| 2026-11-18 | `coach-context`: local, 30/s for 60 s, the same members and build | game thread p95 13.2 ms, general p95 13.2 ms, 0 errors. **Pass** (3 min on dev is stage B). |
| 2026-11-18 | `engine-analyse`: local, 2/s for 90 s, kid `webwk` (the local ring has no `opswk`), against the worker from source with `ENGINE=fake` while it drained 72 queued ANALYZE_GAME jobs | p50 11.4 ms, p95 109.7 ms, 0 errors, 0 busy. **Pass** for the harness only: the fake engine says nothing about Stockfish latency; the real-engine run on the worker box is stage B. |

## Phase 9: socket matchmaking and friend challenges (phase-09 plan §9.6, §12.10)

Matchmaking moved into the socket server's memory, so `queue-socket.ts` replaces `matchmaking.ts` and `quick-match.ts`
(those poll `/api/matchmaking` and go with the legacy routes in the deletion PR, plan §7.10).

| Scenario | Where | Load | Gates |
|---|---|---|---|
| `queue-socket.js` | dev OCI box, once per phase after the Neon split (owner, stage B) | 200 members (one per VU), 3 buckets (Blitz 5+3, Blitz 3+2, Rapid 10+0), arrivals in waves; each match is joined, one move each, a draw agreed; 10 min | `queue_join_ack` p95 < 300 ms, `queue_match_latency` p95 < 1.5 s, `socket_loop_lag` p99 < 50 ms (all `abortOnFail`); join success > 99 %, rounds > 95 %. Read outside k6: RSS growth < 50 MB; Postgres statements = matches (the match insert) + the games' finishes, 0 from searching (`pg_stat_statements`) |
| `api-challenges.js` | dev (stage B) | 50 VUs × 2: create → GET → two members accept at once | p95 < 300 ms per route, 0 duplicate games (one accept wins, the other is 409 `already_started` with the same game) |

```sh
cd apps/web && set -a && . ./.env.test && set +a && cd ../../perf/k6 && node esbuild.config.mjs
# members + tokens (r claim included) minted with the target socket's SOCKET_TOKEN_SECRET; local Postgres or the Neon dev endpoint only
npx tsx setup/queue-manifest.ts --users 200 --ws wss://ws-dev.80-225-200-210.sslip.io --env dev --out setup/queue-manifest.json
k6 run dist/queue-socket.js -e MANIFEST=../setup/queue-manifest.json -e HEALTH_URL=https://ws-dev.80-225-200-210.sslip.io/health \
  --summary-export ../results/p09-queue-socket-$(git rev-parse --short HEAD).json
CLERK_SECRET_KEY=sk_test_… CHL_USER_EMAILS=<member logins> k6 run dist/api-challenges.js \
  -e WEB_APP_URL=https://<dev url> -e RESULT_FILE=../results/p09-api-challenges-$(git rev-parse --short HEAD).json
```

`queue-socket.js` uses `k6/websockets` (as P2's scenarios). The local smokes below ran k6 0.57 in Docker, which has the
same API as `k6/experimental/websockets`: the stage-A harness (outside the repo) points the import there.

**Results**

| Date | Run | Result |
|---|---|---|
| 2026-11-19 | `p09-queue-socket-local-b81a763.json`: local run at the plan's load (200 VUs, 3 min instead of 10) of the uncommitted P9 tree on b81a763, socket from source on this machine (`APP_ENV=test`, real timings) against Docker Postgres 17, k6 0.57 in Docker | `queue:join` ack p95 36 ms; `queue_match_latency` (own join → matched) p95 1.0 s, and from the server's `queue_matched` events the second joiner waited p50 8 ms / p95 65 ms; loop lag p99 7 ms; RSS 244 → 112 MB (no growth); 1,068 matches = 1,068 match inserts, 1,068 finishes (one per game), 197 identity reads (one per member at its first join), 0 statements while searching; joins 100 %, rounds 99.4 % (3 sockets refused at the opening burst, 9 searches past 45 s). **Pass.** At 60 VUs (20 per bucket) the recent-opponent rule strands a few searchers in such small buckets (rounds 93.7 %, by design: plan §8.2.1). |
| 2026-11-19 | `p09-api-challenges-local-b81a763.json`: local smoke (5 VUs × 6, 15 members A–O entitled on the local database, Clerk DEVELOPMENT sessions) against the P9 test build (`next start`) on Docker Postgres 17 and the local socket | create p95 153 ms, GET p95 11 ms, accept p95 61 ms; 30 links, 30 parallel races: each exactly one 200 and one 409 `already_started` with the same game, 0 duplicate games (also 0 FRIEND games without their challenge in the database); every new game aborted on the socket; 0 errors. **Pass** (smoke only: the 50-VU dev run needs 150 members, stage B). Earlier runs on the same day found the scenario's own faults, fixed: members shared between VUs (409 `already_in_game`, a member has one live game) and a burst over `challenge-create` 10 / 60 s (429, by design). |

## Phase 11: the public endpoints and documents (phase-11 plan §9.1, §12.6)

| Scenario | Users | Load | Gates |
|---|---|---|---|
| `p11.js` | none (signed out; no database writes) | after a 30 s warm-up of 50 queries, side by side for `P11_DURATION` (2m): `/api/search` `P11_SEARCH_RPS` (20/s), `/api/return-target` `P11_RT_RPS` (10/s), `/api/system/notice` `P11_NOTICE_RPS` (10/s), `/` and `/pricing` `P11_DOC_RPS` (20/s) | search MISS p95 < 250 ms (abort), errors < 0.5 % (abort), return-target p95 < 200 ms, notice p95 < 150 ms, documents p95 < 400 ms; on Vercel also `x-vercel-cache` HIT > 90 % for search, notice and documents (`P11_EXPECT_CDN`) |

Dev only (D25), inside the 60 % quota rule; a local `next start` has no CDN, so the HIT shares are reported, not asserted.

```sh
cd perf/k6 && pnpm run build
k6 run -e WEB_APP_URL=https://<dev url> dist/p11.js -e RESULT_FILE=../results/p11-public-$(git rev-parse --short HEAD).json
cd ../.. && pnpm exec tsx perf/compare.ts --phase 11
```

**Results**

| Date | Run | Result |
|---|---|---|
| 2026-11-19 | `p11-public-local-b5ad278.json`: local smoke (search 2/s, the others 1/s, 20 s) against the P11 e2e build (`next start`, the three switches on) on Docker Postgres 17, k6 0.57 in Docker | search MISS p95 33.1 ms, return-target p95 38.5 ms, notice p95 36.8 ms, 0 errors; `/` and `/pricing` answered the Clerk development instance's handshake (307) to the cookie-less client, counted apart. **Pass** (smoke only; the dev run at the plan's rates is stage B). |
| 2026-11-19 | `p11-public-static-docs-local-b5ad278.json`: `P11_ONLY=documents P11_DOCS=/about,/help,/blog`, 2/s for 15 s | documents p95 16.6 ms, 0 errors. **Pass** (smoke). |

## Phase 10: profile, settings, membership, notifications (phase-10 plan §9.7, §12.10)

| Scenario | Users | Load | Gates |
|---|---|---|---|
| `account-reads.js` | signed-in members (`ACCT_USER_EMAILS`), looking at public members (`ACCT_PLAYERS`, the p10-profile / p10-rival handles) | `ACCT_VUS` (50) for `ACCT_DURATION` (3m), one read every 1–2 s: PLY-1, PLY-7, PLY-3 page 1 and with two filters, PLY-4, BIL-3 and `GET /api/me/preferences` (the last two with `If-None-Match`) | `account_read` p95 < 200 ms overall (abort) and per name, errors < 0.5 % |
| `guest-profile.js` | none (signed out) | 30 s warm-up, then `GUEST_VUS` (100) for `GUEST_DURATION` (2m) on `GUEST_PLAYERS` (20 handles): `/@{u}` and every fourth time PLY-1 | document and PLY-1 p95 < 150 ms (abort), errors < 0.5 %, on Vercel `x-vercel-cache` HIT ≥ 90 % (`GUEST_EXPECT_CDN`); the Clerk dev handshake is counted apart |
| `prefs-write.js` | members (`PREFS_USER_EMAILS`, ≥ VUs × 30 / 120: the `prefs` limit) | `PREFS_VUS` (30) for `PREFS_DURATION` (3m): a PATCH of 1–3 random boolean leaves every 2 s, each VU on its own leaves of a shared member | PATCH p95 < 200 ms (abort), `prefs_lost_leaves` = 0 (every PATCH answer and every tenth GET holds the VU's last value of each of its leaves), errors < 0.5 % |
| `notify-burst.js` | the perf members `perf-notify-<n>` planted by `setup/notify-burst.ts` | 1,000 MISTAKES_DUE rows due at one instant, pushed by the worker (real web-push encryption and VAPID) to `setup/push-mock.ts` | every row pushed (`notify_drained` = 1), last push − due instant < 60 s, socket `loopLagMs` p99 < 100 ms during the burst |
| `delete-heavy.js` | 5 throwaway Clerk development users with the 2,000-game fixture (`seed/perf-archive.ts --email`), tokens taken right after Clerk's step-up | one `DELETE /api/me` per member, then DEV-5 until the purge completes | DELETE p95 < 1.5 s, every deletion 200, every purge complete (≤ `DEL_PURGE_TIMEOUT`) |

Dev only, inside the 60 % Hobby quota rule; never production. `delete-heavy` deletes the accounts it is given: only
throwaway users made for it (never pool users 1-24, never a shared letter); a token minted through the Backend API
has no recent verification, so its members sign in and pass the step-up in a browser first (owner, stage B). The
notify burst on the dev VM uses the VM's loopback mock (`--endpoint http://127.0.0.1:5024`) and the dev worker; the
setup refuses any other push host. Query plans: `docs/perf/p10-plans.md` (`apps/web/scripts/explain-hot-queries.ts
--capture-p10`).

```sh
cd perf/k6 && pnpm run build
CLERK_SECRET_KEY=sk_test_… ACCT_USER_EMAILS=<pool logins> ACCT_PLAYERS=<handles> k6 run dist/account-reads.js \
  -e WEB_APP_URL=https://<dev url> -e RESULT_FILE=../results/p10-account-reads-$(git rev-parse --short HEAD).json
GUEST_PLAYERS=<20 handles> k6 run dist/guest-profile.js -e WEB_APP_URL=https://<dev url> \
  -e RESULT_FILE=../results/p10-guest-profile-$(git rev-parse --short HEAD).json
CLERK_SECRET_KEY=sk_test_… PREFS_USER_EMAILS=<≥ 8 pool logins> k6 run dist/prefs-write.js -e WEB_APP_URL=https://<dev url> \
  -e RESULT_FILE=../results/p10-prefs-write-$(git rev-parse --short HEAD).json
# on the dev VM (worker and socket there), with the dev database's DIRECT_URL and the web's INTERNAL_API_SECRET in the env:
npx tsx perf/k6/setup/push-mock.ts --port 5024 &
npx tsx perf/k6/setup/notify-burst.ts --rows 1000 --members 50 --endpoint http://127.0.0.1:5024 --lead 20   # prints NOTIFY_DUE_AT_MS
k6 run -e NOTIFY_DUE_AT_MS=<printed> -e SOCKET_HEALTH_URL=http://127.0.0.1:<socket port>/health dist/notify-burst.js \
  -e RESULT_FILE=../results/p10-notify-burst-$(git rev-parse --short HEAD).json
npx tsx perf/k6/setup/notify-burst.ts --cleanup
DEL_TOKENS=<jwts> DEL_CONFIRMS=<usernames> DEL_REFS=<user refs> E2E_TEST_TOKEN=… k6 run dist/delete-heavy.js \
  -e WEB_APP_URL=https://<dev url> -e RESULT_FILE=../results/p10-delete-heavy-$(git rev-parse --short HEAD).json
cd ../.. && pnpm exec tsx perf/compare.ts --phase 10
```

**Results**

| Date | Run | Result |
|---|---|---|
| 2026-12-02 | `p10-account-reads-local-1a4308ca.json`: local smoke (4 VUs, 40 s; pool users 1-4 with Clerk DEVELOPMENT sessions looking at 4 public P10 persona handles) against the P10 e2e build (`next start`, `account-v3` on) on Docker Postgres 17 (`replay`), k6 0.57 in Docker | all reads p95 23.0 ms; PLY-1 / PLY-7 / PLY-3 / PLY-3 filtered / PLY-4 / BIL-3 / ME-3a each p95 ≤ 30 ms; 304 on every repeat; 0 errors. **Pass** (smoke; the first run of the session had 6 non-200 answers on PLY-3/PLY-4 whose statuses were not logged; the scenario now logs them, and two re-runs had 0). |
| 2026-12-02 | `p10-guest-profile-local-1a4308ca.json`: 5 VUs, 30 s after 5 s, `GUEST_PATH=/p/` (the ISR page) on 20 public handles, same build | document p95 12.9 ms, PLY-1 p95 10.6 ms, `x-nextjs-cache` HIT 96.9 %, 0 errors. **Pass** (smoke). With `/@{u}` every cookie-less document got the Clerk development instance's handshake (307, counted apart, as in p11.ts): the `/@` path's HIT share is a stage-B check on the dev URL. |
| 2026-12-02 | `p10-prefs-write-local-1a4308ca.json`: 6 VUs on 2 members (3 VUs per member on disjoint leaves), 60 s, same build | PATCH p95 79.8 ms, **0 lost leaves**, 0 rate limited, 0 errors (a 4-VU, 40 s run: p95 31.1 ms, 0 lost). **Pass** (smoke; 30 VUs on ≥ 8 members on dev is stage B). |
| 2026-12-02 | `p10-notify-burst-local-1a4308ca.json`: 1,000 MISTAKES_DUE rows over 50 perf members, planted with `setup/notify-burst.ts` (the worker's statements) and drained by the stack's worker (from source, real web-push encryption and VAPID) into `setup/push-mock.ts` on :5024 | 1,000 of 1,000 pushed, last push 0.5 s after the due instant, socket `loopLagMs` p99 2 ms (socket and worker on one machine). **Pass** (local; the dev-VM run with its 1 OCPU is stage B). The burst's rows and subscriptions were removed afterwards (`--cleanup`). |
| — | `delete-heavy.js` | not run in stage A: it needs throwaway Clerk users that just passed step-up (no Clerk user is created in stage A). The same gate on the service runs in `apps/web/test/integration/account-deletion.int.test.ts` (the transaction on the 2,000-game member, p95 ≤ 1.5 s over 5 runs). |

## Phase 12: tournaments and admin (phase-12 plan §9.6, §9.7, §12.6)

Against the dev deployment and the dev OCI socket only (never prod), once per phase, after the Neon dev split; record
the Vercel and Neon usage before and after and stop if a Hobby quota passes 60 %. Users: Clerk DEVELOPMENT sessions
(`CLERK_SECRET_KEY` = `sk_test_…`) for `MEMBER_USER_EMAILS` (one active member per player) and `ADMIN_USER_EMAILS`
(one account whose `users.role` is ADMIN on the dev database); never production keys.

| Scenario | What | Gates |
|---|---|---|
| `src/scenarios/tournament.ts` (rewritten for protocol v2) | ADM-8b creates a cap-N arena (N = 64, or 256 with `PROFILE=256`); N players join through TOU-4a within 30 s; TOU-9a at 40 s; every player then loops `tournament:find_match` → `tournament:paired` → P2's commands (4 plies, Black resigns) until `endsAt`; one watcher per 8 players | `tournament_find_to_paired_ms` p50 < 1.2 s, p95 < 2 s (abortOnFail); `standings_delta_lag_ms` p95 < 800 ms; `http_reqs{phase:arena}` = 0 (no HTTP while searching or playing); `duplicate_pairings` = 0; `ws_errors` = 0; `http_req_failed` < 1 %; `socket_loop_lag` p99 < 50 ms with `HEALTH_URL` |
| `src/scenarios/tournament-join-race.ts` | 50 members join one cap-32 arena at the same instant | exactly 32 × 201, 18 × 409 `tournament_full`, nothing else; TOU-2 `players` = 32 afterwards (the `joinOrder` 1…32 check runs on local Postgres in `apps/web/test/api/tournament-join-race.int.test.ts`) |

```bash
cd perf/k6 && node esbuild.config.mjs
k6 run dist/tournament-join-race.js -e WEB_APP_URL=https://replay-chess-dev-replaychess007-1069.vercel.app \
  -e MEMBER_USER_EMAILS=<50 members> -e ADMIN_USER_EMAILS=<admin> -e VERCEL_AUTOMATION_BYPASS_SECRET=… \
  --summary-export ../results/p12-join-race-<sha>.json
k6 run dist/tournament.js -e WEB_APP_URL=… -e WS_URL=wss://ws-dev.80-225-200-210.sslip.io -e HEALTH_URL=https://ws-dev.80-225-200-210.sslip.io/health \
  -e MEMBER_USER_EMAILS=<64 members + 8 watchers> -e ADMIN_USER_EMAILS=<admin> --summary-export ../results/p12-tournament-<sha>.json
# The 256-player run (O12-15): TOURNAMENT_MAX_PLAYERS=256 on the dev web and socket for the run only, then back to 64.
k6 run dist/tournament.js -e PROFILE=256 … --summary-export ../results/p12-tournament-256-<sha>.json
```

Read outside k6: the socket's RSS growth over the run (≤ 150 MB on the 256 run), `/internal/metrics`
(`findToPairedP50Ms`, the delta and top-board lags, timer drift), and the Neon `pg_stat_statements` delta ÷ games played
(≤ 6 tournament statements per game beyond P2's checkpoint and finish). Query plans: `perf/explain/phase-12.md`
(`apps/web/scripts/explain-hot-queries.ts --capture-p12`; the CI gate plans the same statements). Stage A wrote and
compiled both scenarios but did not run them (the plan's runs are dev-only; no local twin).

## Phase 13: pre-launch capacity runs (phase-13 plan §9.5, §12.7)

The plan asks for four runs against the production OCI boxes while they still serve the rehearsal branch `rehearsal-2`
(window rehearsal R#2), with the smoke accounts' sessions of the production Clerk instance (never `PERF_AUTH_BYPASS`).
Summaries go to `perf/results/p13-<scenario>-<sha>.json`; `pnpm exec tsx perf/compare.ts --phase 13` flags a regression
above 15 % against the newest earlier phase for the shared scenarios; the rehearsal report links them.

| Run | Target | Load | Pass | Tooling today |
|---|---|---|---|---|
| `ws-ramp.js` (protocol v2) | `wss://ws-next.playchess.tech` | 250 → 2,000 sockets, one move per 5 s per game, 15 min | server `ws.move_latency_ms` p95 < 50 ms; `ws.loop_lag_ms` p99 < 20 ms; RSS < 1 GB; 0 lost plies; checkpoint writes p95 < 500 ms | the scenario (Phase 2 section) with a rehearsal manifest: `cd perf/k6 && DIRECT_URL=<rehearsal-2 direct URL> LAUNCH_ALLOWED_HOSTS=<its host> SOCKET_TOKEN_SECRET=<the production socket key ring> npx tsx setup/v2-manifest.ts --env production --rehearsal --i-am-in-the-window --games 1000 --ws wss://ws-next.playchess.tech --users <smoke account e-mails> --out setup/v2-manifest.json`, then `k6 run dist/ws-ramp.js -e MANIFEST=../setup/v2-manifest.json --summary-export ../results/p13-ws-ramp-<sha>.json`. The manifest writer's guards (`apps/web/scripts/launch/lib/rehearsal-target.ts`) refuse any database that has opened (`launch.opened`), any host not listed, and any socket but `ws-next.` (never `ws-chess.`). The server-side gates are read from Sentry (`ws.move_latency_ms`, `ws.loop_lag_ms`) and the box (`docker stats`) during the run |
| worker throughput (`analysis-throughput`) | the worker VM serving `rehearsal-2` | 200 bench games at `BACKLOG` + 5 just-finished games at `GAME_ENDED` | ≥ 150 games/hour; GAME_ENDED complete (`readyMs`, `worker.review_ready_ms`) ≤ 22 s p95 and queue pickup ≤ 3 s p95 under the backlog; no failed game | `REHEARSAL_DIRECT_URL=<rehearsal-2 direct URL> LAUNCH_ALLOWED_HOSTS=<its host> ANALYSIS_WORKER_URL=<the lane's worker URL> INTERNAL_API_SECRET=<a ring with opswk or webwk> pnpm exec tsx perf/analysis/enqueue.ts --apply --rehearsal --i-am-in-the-window` (report `perf/results/p13-analysis-throughput-<sha>.json`, exit 1 on a gate). It seeds the bench member's games (`packages/db/seed/bench.ts`), enqueues, kicks the worker (its loop has no polling) and reads the jobs and `game_analyses."readyMs"`; the same guards as the manifest writer. Stage A: run on the local stack (fake engine, rc-p13 `replay`): 20 + 3 games, all gates green with the socket up (12,743 games/h, readyMs p95 1.0 s, pickup p95 0.8 s); with the socket down the GAME_ENDED jobs' emit retries pushed readyMs p95 to 120 s (the gate caught it). First-badge times are the Sentry metric during the run |
| `boot-cold` | `https://next.playchess.tech` after 10 idle minutes | 50 VUs × 1 | first request p99 ≤ 2.5 s | `perf/k6/src/scenarios/boot-cold.ts` (QA package): 50 VUs × one request, `first_request_duration` p(99) < 2500 ms; refuses www/apex; on the lane it needs `BOOT_TOKENS` (fresh session JWTs of the allow-listed smoke account, production instance, minted right before the run); no warm-up request. Dev: `perf-tests.yml` suite `boot-cold` (public documents, dispatch after 10 idle minutes). Built and type-checked locally, never run here (k6 is not installed on the build machine) |
| Lighthouse CI (mobile) | `next.` `/`, `/pricing`, `/openings/<slug>`, `/legends`; production at T+60 min | — | Performance ≥ 90, LCP ≤ 2.5 s, CLS ≤ 0.05, TBT ≤ 200 ms | `apps/web/lighthouserc*.cjs` / `lighthouserc.p11.json` with the target URL |

After launch, production performance is watched, not load-tested: Speed Insights p75 (T+24 h, T+7 d), Sentry
`api.duration_ms{class}` and `worker.review_ready_ms` p95, `pg_stat_statements` (`docs/runbooks/neon-quota.md`), and the
weekly `ops-weekly.yml` report.

## Retired (Phase 13)

The legacy perf environment (an EC2 socket box, a separate Vercel project and a perf Neon database seeded from
production with `prisma db push`) and its scripts `setup-ec2.sh`, `deploy-ec2.sh`, `seed-perf-db.sh`,
`cleanup-perf-db.sh`, `status.sh`, `ssh-ec2.sh` and `logs-ec2.sh` were removed: the socket servers now run on OCI
(`deploy/oci/`, `docs/runbooks/socket-restart.md`), production data never enters a test database, and every schema change
is a migration applied with `prisma migrate deploy` (never `db push`). `perf/.env.example` (the old EC2 names) and
`scripts/seed-perf-db.ts` (it upserted production rows into a perf database, with no host guard) were deleted too.
