# Phase 13 sign-off record (production launch)

<!--
Template (phase-13 plan §12.6, testing X15; built on docs/qa/phase-NN-signoff.md). Filled in by the owner and Claude
during R#1, R#2, the window and hypercare (T+0 … T+14 d), then committed with the launch reports. Screenshots go to
docs/qa/phase-13/ (ego-browser page.screenshot, JPEG). Never paste a member's name, e-mail or any secret here: use
referenceIds, counts and names of variables. Every defect found gets a failing automated test first, named
`regression: <slug> (#issue)` (CT X14). Runbooks: docs/runbooks/launch.md (window), rollback.md, incident.md.
-->

| | |
|---|---|
| Phase | 13 · Production launch |
| Launch variant (`launch/variant.json`) | `<full / early / launch-a>` (OD-21) |
| Launch SHA (`main`) | `<sha>` |
| Release tag | `prod-<YYYYMMDD-HHMMSS>` |
| Vercel production deployment (replay-chess) | `<dpl_…>` · <url> |
| OCI image tags | socket `<tag>` · worker `<tag>` |
| Schema head (`/api/health?deep=1`) | `20261216100100_m13b_schema_head_fn` (every variant: Phase 12's folders are `20261203…` and sort before it) |
| Window | <start, ISO UTC> → <opened (step 17), ISO UTC> → <end, ISO UTC> |
| Point of no return | <first kept charge or T+72 h, ISO UTC> |
| Signed off by | <owner> on <date> |

## 1. Pipeline evidence

| Run | Link | Result |
|---|---|---|
| `ci.yml` on the launch SHA | | |
| `nightly.yml` on `dev` at the same tree; `apps/web/e2e/quarantine.json` empty | | |
| `release-prod.yml` (`mode: launch`, T−1 d): gate (enum rule, journal compatibility), deploy-oci (stopped), deploy-web | | |
| `deploy-oci.yml` (window step 12, `start: true`) | | |
| `@prod-smoke` against production (G2), every device project | | |
| `prod-smoke-schedule.yml`: every 6 h from T+60 min to T+14 d (runs, failures, issues) | | |
| Preflight at T−21 d, T−7 d, T−1 d, T−15 min (`preflight.ts --json` outputs, all 27 green at T−15 min) | | |

## 2. Rehearsals and drills (plan §8.9)

| Rehearsal / drill | Report | Budget | Measured | Result |
|---|---|---|---|---|
| Local rehearsals on synthetic data (stage A) | `launch/reports/rehearsal-local-{1,2}.json`, `restore-drill-local.json`, `rollback-drill-local.json` | — | steps 2–11: 141 s / 99 s; R4 36.7 s; R0 3.0 s; backup 4.2 s; drill 23.5 s | pass |
| R#0 on the real dump (owner laptop) | `launch/reports/<label>.json` + tick `P2.rehearsal-0` | end to end | | |
| R#1 (`rehearsal-1`, `next.`) | `launch/reports/rehearsal-1.json` | steps 2–11 ≤ 35 min | | |
| R#2 (`rehearsal-2`, `next.`) | `launch/reports/rehearsal-2.json` | steps 2–11 ≤ 30 min | | |
| D-web-move | rehearsal-2 | ≤ 5 min each way | | |
| D-dns | rehearsal-2 | ≤ 5 min | | |
| D-vercel | rehearsal-2 | ≤ 1 min | | |
| D-oci (journal-compatible, during a live game) | rehearsal-2 | ≤ 4 min each way, 0 plies lost | | |
| D-neon | rehearsal-2 | ≤ 10 min | | |
| D-freeze | rehearsal-2 | rules act ≤ 30 s | | |
| D-sw (emergency service worker) | rehearsal-2 | ≤ 10 min to a clean browser | | |
| D-notice | rehearsal-2 | broadcast ≤ 5 s | | |
| Rehearsal branches deleted (typed line each) | — | right after each rehearsal | | |

## 3. The window (`launch.md` §7)

| Step | Planned T+ | Started (UTC) | Duration | Result | Notes / waivers |
|---|---|---|---|---|---|
| 1 freeze | 0 | | | | |
| 2 dumps (sha256 recorded) | 2 | | | | |
| 3 target check, `prelaunch-empty` | 6 | | | | |
| 4 restore | 8 | | | | |
| 5 verify `restored` (`launch/reports/window-restored-<ts>.json`) | 10 | | | | |
| 6 C3/C3v confirmed | 12 | | | | |
| 7 migrate deploy, status | 12 | | | | |
| 8 grants, check-grants | 15 | | | | |
| 9 backfills 1–15 (`window-backfills-<ts>.json`) | 17 | | | | |
| 10 verify `upgraded`, `launch.data_migrated` | 30 | | | | |
| 11 `postlaunch-ready` | 34 | | | | |
| 12 OCI deploy, seed-recurring | 36 | | | | |
| 13 `ws-chess` flip | 38 | | | | |
| 14 maintenance, domain move, Clerk webhook, catalogue purge | 38–40 | | | | |
| 15 admin smoke | 43 | | | | |
| 16 reconcile (0 differences), member gate | 50 | | | | |
| 17 G2, open | 55 | | | | |
| 18 real money path (charge + refund visible) | 56 | | | | |
| 19 resolved, cron on, IndexNow, sitemaps, warm-cache | 60 | | | | |
| 20 after-open backfills, campaign B | 60–120 | | | | |

Gates: G0 <time, go/no-go> · G1 <time> · G2 <time> · G3 <time>. Rollback rungs used: <none / R… with the reason>.

## 4. Owner test (plan §1, production)

| # | Check | Result (pass / fail) | Screenshot | Notes |
|---|---|---|---|---|
| T1 | `/api/health`: `env: "production"`, `buildId` = launch SHA; `ws-chess/ready` ready; `/worker/ready` 200; status page green | | `docs/qa/phase-13/t1-health.jpg` | |
| T2 | sign in with the existing Google account → `/home` in the v3 shell; `/games` = the old count; a legacy game → Review analyses and shows badges | | | |
| T3 | `/admin`: Users ≥ 104, Games ≥ 378, Positions 3,641, Legends 51, Tournaments 18 (or the probe's numbers); "System · Nightly backup OK" the morning after | | | |
| T4 | Coaching monthly trial with a real card → "Trial · 7 days left"; forced renewal → the $4.99 charge in the provider's dashboard → active; refund → access changes within a minute; smoke account trial + immediate cancel ("Trial ends on <date>. You won't be charged.") | | | |
| T5 | rated friend game between the two accounts on phone and desktop; socket restart from `deploy-oci.yml` mid-game (same tag): the game resumes | | | |
| T6 | five old URLs from Google results (`/openings/<cuid>`, `/legends/<uuid>`, `/analysis/<id>`, `/profile/<ref>`, `/try/x`): each lands in one redirect | | | |
| T7 | rollback rehearsed: `launch/reports/rehearsal-2.json` shows every drill within budget | | | |
| T8 | restore drill from the first nightly backup passed (`launch/reports/restore-drill-<date>.json`); `backup-live.yml` disabled; CLAUDE.md rules only, the recovery line gone | | | |
| T9 | PostHog "Launch hypercare": production events only (`app_env = production`, internal and synthetic users excluded); RDAP expiry ≥ 2 years out with the registrar lock | | | |

## 5. Manual checklist (plan §12.6: ego-browser on `next.`, then production; real iPhone and Android phone)

| # | Area | `next.` | Production | Notes |
|---|---|---|---|---|
| M1 | Signed out: landing, pricing toggle, a blog post, help search, contact form (real send → `hello@`), legal pages, third-party licences page (Stockfish `COPYING` and `SOURCE.txt` reachable), cookie bar (no PostHog before a choice) | | | |
| M2 | Sign in with Google (owner) and e-mail + password (smoke account); wrong password message; reset e-mail arrives (`clkmail` DKIM passes) | | | |
| M3 | `/home` populated; `/games` legacy games; open one → analysing → summary; `/@username`; Settings › Connected accounts shows the backfilled Chess.com link (initials, no Chess.com avatar until OD-2) and "Sync now" imports | | | |
| M4 | Train: bank session from a freshly analysed game; puzzles from `media.playchess.tech` shards; media responses carry `nosniff` and the media CSP | | | |
| M5 | Coach: one question on a reviewed game; the answer streams; Stop stops it; the usage counter moves (OpenRouter production key) | | | |
| M6 | Play: bot game; friend challenge accepted on the phone; quick match with bot fallback; tap-to-move and drag on the real phones | | | |
| M7 | Tournaments list and a legacy tournament's results (B7 under `full`; the legacy pages under `early` / `launch-a`) | | | |
| M8 | Membership: trial state, cancel flow copy, a legacy $8 member's view (a consenting live subscriber, or the `legacy` persona on dev) | | | |
| M9 | Admin dashboard counts and the activity feed (after the Phase 12 merge); a position's FEN check opens | | | |
| M10 | PWA: install on Android Chrome and iOS Safari from `www`; reopen offline → `/offline`; a no-op deploy during a bot game → the update chip waits for the game's end | | | |
| M11 | Maintenance: `notice:set` → page and in-game chip; `notice:clear` | | | |
| M12 | Old bookmarks from a browser that had the old site installed: the first load cleans the old caches and shows the welcome toast once | | | |
| M13 | Every ego-browser page closed at the end (`task.finish({ keep: [] })`) | | | |

## 6. Devices, browsers and zoom

| Device (model, OS version) | Browser (version) | Zoom levels | Checks run | Result |
|---|---|---|---|---|
| desktop | | 80 / 100 / 125 / 150 % | | |
| iPad (landscape, portrait) | | | | |
| iPhone (real) | Safari | | | |
| Android phone (real) | Chrome | | | |

## 7. Data and verification

| Check | Evidence | Result |
|---|---|---|
| `verify-counts` `restored` and `upgraded` | `launch/reports/window-restored-<ts>.json`, `window-upgraded-<ts>.json` | |
| Backfills of the variant, each verification (or a written waiver) | `launch/reports/window-backfills-<ts>.json`, `after-open-<ts>.json` | |
| Billing reconciled, 0 differences | step 16 output | |
| `prisma migrate status` up to date; C3/C3v confirmed | step 7 | |
| `check-grants` 0 missing, 0 extra | step 8 | |
| URL parity: 0 failures over the 3,681 sitemap URLs (T+60 min, T+24 h) | `launch/reports/url-parity-prod-*.json` | |
| Restore drill from the first nightly backup | `launch/reports/restore-drill-<date>.json` | |
| Rehearsal branches and laptop plaintext dumps deleted; the encrypted image detached | owner note | |

## 8. Error window and telemetry

Paste `pnpm exec tsx scripts/qa/error-window.ts --since <window start>` (production project) and triage every new issue:

```
<output>
```

| Issue | Triage (fixed in / accepted because) |
|---|---|

Production telemetry check at T+24 h (plan §10.1, testing §2 P13): a PostHog query over the first 24 h shows no event
with `app_env ∈ {dev, test}` in the production dashboards, none from CI (blank key) and none from `is_internal` or
`is_synthetic` users in the funnels.

```
<query and result>
```

## 9. Performance

| Run | Result file | Threshold | Result | `perf/compare.ts` |
|---|---|---|---|---|
| `ws-ramp` on `ws-next` (R#2) | `perf/results/p13-ws-ramp-<sha>.json` | `ws.move_latency_ms` p95 < 50 ms, `ws.loop_lag_ms` p99 < 20 ms, RSS < 1 GB, 0 lost plies | | |
| worker throughput on the worker VM | `perf/results/p13-worker-throughput-<sha>.json` | ≥ 150 games/h; GAME_ENDED badges ≤ 3 s p95, complete ≤ 22 s p95 | | |
| `boot-cold` on `next.` | `perf/results/p13-boot-cold-<sha>.json` | first request p99 ≤ 2.5 s | | |
| Lighthouse CI (mobile) on `next.` and production at T+60 min | | Performance ≥ 90, LCP ≤ 2.5 s, CLS ≤ 0.05, TBT ≤ 200 ms | | |
| Speed Insights p75 (T+24 h, T+7 d) | | OPT §2.3 | | |
| `pg_stat_statements` top 20 (T+24 h, T+7 d); `scripts/explain-hot-queries.ts` index check on rehearsal-2 | | no new statement in the top 5 unexplained | | |

## 10. Defects found

| Defect | Issue | Regression test | Status |
|---|---|---|---|

## 11. Definition of done (plan §15)

Copy plan §15's checklist here and tick each line with its evidence (a report path, a screenshot, a link). Under the
`early` or `launch-a` variant, mark the Phase 12 lines "not in variant" with the variant file as evidence.
