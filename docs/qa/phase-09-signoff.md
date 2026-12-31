# Phase 09 sign-off record

Phase 9 (Play hub, matchmaking, challenges, ratings), plan `docs/plan/phase-09-play-hub-matchmaking-challenges-ratings.md`
§12.0 X15 and §15. This record has two parts:

- **Stage A** (local build, 2026-11-18/19): filled in below. Everything ran on this machine against throwaway Docker
  Postgres databases, with the P9 flags on, the fake engine except where noted, the upstream / PostHog / puzzle-shard
  mocks, and the Clerk development instance's E2E users. **No CI ran** (owner's instruction of 2026-11-17: the
  Blacksmith quota for the month is used up); nothing was deployed and nothing was written to Neon.
- **Stage B** (deploy to dev, the owner's walk, real devices, the 24 h error window, k6 on the dev box): the rows marked
  *stage B* are filled in by whoever runs it, with the same headings.

| | |
|---|---|
| Phase | 09 · Play hub, matchmaking, challenges, ratings |
| Stage A tree | branch `p9`, based on `b81a763`, uncommitted at the time of writing (the QA step makes no commit) |
| Final `dev` SHA | *stage B* |
| Vercel deployment (replay-chess-dev) | *stage B* |
| OCI socket image tag (dev) | *stage B* |
| Test window | *stage B* (≥ 24 h after the last dev deploy) |
| Signed off by | *stage B* (owner) |

## 1. CI evidence

| Run | Link | Result |
|---|---|---|
| `ci.yml` on the final SHA (verify, integration, e2e-smoke incl. the `@p9` step, devices-p9) | *stage B* | not run in stage A (no CI) |
| `nightly.yml` (e2e-full, devices-full, visual, state-coverage incl. the P9 step, lighthouse-join, flags-off, dev-url) | *stage B* | not run in stage A |
| `post-deploy-dev.yml` for the final deployment | *stage B* | — |
| Quarantine (`apps/web/e2e/quarantine.json`) | no P9 entry | — |

Stage A's local equivalent of ci.yml + nightly.yml is `build/phase9/RUN-REGRESSION.md` (`reg.sh all` plus the QA
suites of its §7); its results are in the REGRESSION step's hand-back.

## 2. Owner tests (§1.3)

Stage A walked §1.3 rows 1–13 locally with Playwright (desktop 1440×900 and an emulated Pixel 7) against the full local
stack: real Clerk development users A–P and R, the p09 dev seed plus the walk's own games, the real Stockfish 18 worker
for the seed's socket-played games. Screenshots: `build/phase9/review/owner-script/` (97 files; outside the repo, copied
into `docs/qa/phase-09/` in stage B together with the dev-site screenshots).

| # | Check | Stage A (local) | Stage B (dev, ego-browser; then a real iPhone and Android: rows 1, 2, 6, 11) |
|---|---|---|---|
| 1 | Hub: tabs, legend search, strength saved across devices, no "not yet calibrated" | pass / pass (phone) | |
| 2 | Quick match: searching → match found → the same game, opposite colours, no `/api/matchmaking` | pass / pass | |
| 3 | Rating: the resign stake, the result card, Home, `/games`; a rematch | pass / pass | |
| 4 | No opponent: widened at 20 s, timeout at 60 s, Play Against Bot | pass / partial (phone bot create 400 under a 14 GB `next dev`; the same button passes on the production build in `queue-timeout.spec.ts`) | |
| 5 | Merge 5+3 / 3+2 after 20 s on the older preset | pass / pass | |
| 6 | Challenge signed out → sign in → accept; Black for the creator | pass / pass; **sign-up + payment-provider test checkout not walked** (creates a Clerk user) | |
| 7 | Challenge states (own link, someone else joined, cancelled, expired, paywalled) | pass / pass | |
| 8 | `/play/friend?opponent=@martin_k` | pass / pass | |
| 9 | Shared position: member, R paywalled, guest preview, Stop Sharing → 404 | pass / pass | |
| 10 | Second tab, offline and back | pass / pass | |
| 11 | Devices: zoom 80/125/150 %, phones | pass (emulated); real hardware *stage B* | |
| 12 | Cost: 0 statements and 0 HTTP while two members search for a minute | pass / pass (`pg_stat_statements`) | Neon monitoring and the Vercel function log |
| 13 | Close every browser page | pass | |

## 3. Devices, browsers and zoom

| Device (model, OS version) | Browser (version) | Zoom levels | Result |
|---|---|---|---|
| Emulated desktop 1440×900, 1280×800 (Playwright Chromium 1.58.2) | Chromium | 100, 125 (PR tier), 80/125/150 (owner walk) | pass: `e2e/devices/layout/play.spec.ts` on the PR tier, 0 failures (see §4) |
| Emulated iPhone, iPad portrait (Playwright WebKit 1.58.2) | WebKit | 100 | pass (same spec) |
| Emulated Pixel 7 (owner walk) | Chromium | 100 | pass except row 4's bot (environment) |
| Real iPhone | Safari | 100, 125 | *stage B* |
| Real Android phone | Chrome | 100 | *stage B* |
| iPad landscape and portrait (real) | Safari | 100 | *stage B* |

## 4. Design-state coverage

`pnpm exec tsx scripts/qa/state-coverage.ts --phase 9 --only-phase 9` (listing mode, `E2E_PLAY_HUB_V3=on`): **0 missing,
0 demo-only without a reason** across the 20 P9 boards. Real data reaches every desktop board's states that a member can
reach; the demo-only states carry a written reason in `docs/qa/design-states.overrides.json` (the route skeletons, the
share page's network error, and the device boards V3iPhone*/V3Android*/V3iPadP*/V3iPadL*, which are the desktop screens at
another size and are proven on the demo routes by `play.spec.ts` on every family); the signed-out accept board's states
that need a session and V3NoOpponent's copies of V3Queue's enum are `ignore`d with the reason. With `--from-json` of the
nightly run (`--require-run`), the table counts passing tests only: *stage B*.

Design parity against the canvas boards (side by side): *stage B* (the `.dc.html` boards need the design runtime).

| Board | Route | Matches | Notes |
|---|---|---|---|
| V3PlayHub (4 tabs) | `/play` | *stage B* | visual baselines `hub-{legend,bot,friend,online}-{light,dark}` |
| V3Queue, V3NoOpponent | `/play/online` | *stage B* | baselines `queue-{searching,widened}` |
| V3MatchFound | `/play/online` (matched) | *stage B* | baseline `match-countdown` |
| V3ChallengeShare | `/play/friend/<code>` | *stage B* | baseline `challenge-waiting` |
| V3ChallengeAccept, V3ChallengeAcceptGuest | `/join/<code>` | *stage B* | baseline `accept-default` |
| V3PositionShare | `/s/<code>` | *stage B* | baseline `share-default` |

Visual baselines (§12.6): 40 images (10 screens × desktop-1440@100 and iphone@100 × light and dark) under
`apps/web/e2e/__screenshots__/{desktop-1440-100,iphone-100}/layout/p09.visual.spec.ts/`, made and compared in the
official image `mcr.microsoft.com/playwright:v1.58.2-noble`.

## 5. Error window

| | |
|---|---|
| `error-window.ts` output (≥ 24 h after the last dev deploy) | *stage B* |
| Stage A: browser console | 0 unexpected errors in every passing spec (the console guard enforces) |
| Stage A: server logs | no 5xx from P9 routes outside the overloaded `next dev` effect noted in §8 |

| Issue | Triage (fixed in / accepted because) |
|---|---|
| *stage B* | |

## 6. Telemetry

Every §10 event is registered in `packages/analytics/src/events/play.ts` (parsed by its schema in the e2e sink audit) and
asserted with real data:

- Client, through the e2e sink (`telemetry.expect`): `play_hub_viewed`, `play_tab_changed`, `legend_search`,
  `bot_strength_changed`, `play_cta_clicked`, `play_create_failed`, `challenge_created`, `challenge_link_copied`,
  `challenge_cancelled`, `challenge_expired_seen`, `challenge_viewed` (signed in and out), `challenge_trial_clicked`,
  `challenge_accept_clicked`, `queue_joined`, `queue_widened`, `queue_timeout`, `queue_fallback_bot`, `queue_cancelled`,
  `queue_error`, `match_found_viewed`, `match_go_clicked_early`, `shared_position_created`, `shared_position_viewed`,
  `shared_position_play` (bot and friend), `shared_position_revoked`.
- Server, exactly once where the plan says so: `queue_matched` and `game_created` (queue) in `queue-match.spec.ts`;
  `challenge_accepted` and `game_created` (challenge) in `challenge.spec.ts` and the CHL-3 contract test;
  `rating_changed` once per player and none for an aborted game in `ratings.spec.ts`; `play_hub_rendered` in
  `play-hub.spec.ts`; `queue_no_show` and `ratings_repaired` in `apps/web-socket/test/queue.int.test.ts`.
- PII guard: the specs register the challenge code, the share note, the FEN and the opponent hint with
  `telemetry.forbid()`; every captured event (client and server) is parsed and checked after each test.
- PostHog live view on dev with no FEN, note or raw code: *stage B*.

## 7. Performance

| Scenario | Result file | Threshold | Result | `perf/compare.ts` |
|---|---|---|---|---|
| `queue-socket.ts`, 200 VUs, 10 min, dev OCI box | `perf/results/p09-queue-socket-<sha>.json` | join ack p95 < 300 ms, matched p95 < 1.5 s after the second join, loop lag p99 < 50 ms, RSS growth < 50 MB, statements = matches | *stage B* | new scenario |
| `queue-socket.ts` local, 200 VUs, 3 min | `perf/results/p09-queue-socket-local-b81a763.json` | the same gates | pass: join ack p95 36 ms, matched p95 1.0 s (server: second joiner p95 65 ms), loop lag p99 7 ms, no RSS growth, 1,068 matches = 1,068 inserts, 0 statements while searching | — |
| `api-challenges.ts`, 50 VUs, dev | `perf/results/p09-api-challenges-<sha>.json` | p95 < 300 ms, 0 duplicate games | *stage B* | new scenario |
| `api-challenges.ts` local smoke, 5 VUs × 6 | `perf/results/p09-api-challenges-local-b81a763.json` | the same gates | pass: create p95 153 ms, GET 11 ms, accept 61 ms, 30 races with exactly one winner, 0 duplicate games | — |
| Bundle budgets (§9.5) | `check-bundle-budgets.mjs` rows `/play` 230, `/play/online` 250, `/play/friend/[code]` 240, `/join/[code]` and `/s/[code]` 200 kB | blocking | green locally (`reg.sh build`) | — |
| `EXPLAIN (ANALYZE, BUFFERS)` §9.2 | `scripts/explain-hot-queries.ts` | the §9.2 plans | local Docker Postgres green (`reg.sh int` explain steps); the perf branch at `--scale 100`: *stage B* | — |
| Lighthouse mobile, `/join/<code>` signed out | `apps/web/lighthouserc.join.cjs` (nightly `lighthouse-join`) | Performance ≥ 90, CLS ≤ 0.05 | *stage B* (needs `@lhci/cli`, not installed locally) | — |

## 8. Defects found

| Defect | Issue | Regression test | Status |
|---|---|---|---|
| A cold game route made the queue screen request `/game/<ref>` twice (the match-found effect re-scheduled its navigation) | INTEGRATE-FULL §5.2 | `features/play/queue/open-once.test.ts` ("regression: queue-duplicate-game-navigation") | fixed: `useQueue` opens each matched game once (`open-once.ts`) |
| A create whose navigation is superseded (a click inside Clerk's load-time refresh) leaves its button pending | INTEGRATE-FULL §5.1 | — | open (low): milliseconds-wide in production; the navigating mutations live in the shared data layer |
| Bot / share create 400 under a 14 GB `next dev` with 20–86 s middleware lag | INTEGRATE-FULL §3.1 | — | environment, not product (passes on the production build) |

## 9. Definition of done

Stage A state of plan §15 (stage B ticks the rest):

- [x] Visual baselines (§12.6) made (40 images).
- [x] `state-coverage` shows 0 missing P9 states; every demo-only state has a written reason.
- [x] One-viewport and tap-target assertions pass on the 4 PR projects for every P9 demo route plus the real-route layer.
- [x] Every §10 event registered and asserted through the sink; the PII guard green.
- [x] k6 `queue-socket.ts` and `api-challenges.ts` written; local smokes recorded in `perf/README.md`.
- [ ] CI green on the final `dev` SHA; the nightly suites (*stage B*).
- [ ] k6 on the dev box, EXPLAIN on the perf branch, Lighthouse (*stage B*).
- [ ] §1.3 on the dev URL and on real phones; link previews in Slack and WhatsApp (*stage B*).
- [ ] The deletion PR (§7.10) after the parity check on dev (*stage B*).
