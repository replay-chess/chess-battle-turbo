# Phase 8a sign-off record

<!--
From the template (docs/qa/phase-NN-signoff.md, phase-01 plan §12.9, CT X15). P8 signs off in two halves (phase-08
plan D8-16, §15): this file is P8a (public catalogues, SEO, legend practice, the lesson build pipeline); P8b is
docs/qa/phase-08b-signoff.md. Stage A (the local build, 2026-11-18/19) filled in what a local run can prove; every
"stage B" cell is filled in after the deploy to dev. CI was not run in stage A (Blacksmith quota, owner's instruction
2026-11-17): the CI rows below are empty until the first run on the final dev SHA.
-->

| | |
|---|---|
| Phase | 8a · Learn: legend positions, legends, openings, guides, legend practice, SEO |
| Final `dev` SHA | stage B |
| Vercel deployment (replay-chess-dev) | stage B |
| OCI socket image tag (dev) | unchanged (P8 changes no socket or worker code) |
| Test window | stage B: last dev deploy → sign-off (≥ 24 h) |
| Signed off by | stage B |

## 1. CI evidence

| Run | Link | Result |
|---|---|---|
| `ci.yml` on the final SHA (verify, integration, e2e-smoke + its P8 step, devices-p8) | stage B | not run in stage A |
| `nightly.yml` (e2e-full, devices-full, visual, state-coverage P8 gate, flags-off, dev-url) | stage B | not run in stage A |
| `post-deploy-dev.yml` (Learn cache, SEO check, @smoke on the dev URL) | stage B | not run in stage A |
| Quarantine (`apps/web/e2e/quarantine.json`) | — | no P8 entry |

Stage-A local evidence (Docker Postgres `rc-p8-*`, the catalogue written by the P8 pipelines, production builds on
:3805; logs under `build/phase8/logs/`, not in the repo): the hand-backs `build/phase8/handbacks/handback-*.md`, the
runbook `build/phase8/RUN-REGRESSION.md` (§11 lists the QA suites and their commands).

## 2. Owner tests (§1.2 steps 1–8)

| # | Check | Result | Screenshot | Notes |
|---|---|---|---|---|
| 1–8 | §1.2 signed out, R, member steps | stage A: pass on desktop 1440×900 and Android 412×915 (INTEGRATE-FULL, `owner-script*.spec.ts`, real Stockfish) | `build/phase8/review/owner-script/` (147 files) | stage B: the same on the dev URL with ego-browser, a real iPhone and a real Android phone |

## 3. Devices, browsers and zoom

| Device | Browser | Zoom levels | Result |
|---|---|---|---|
| The 40 device × zoom projects (`playwright.devices.config.ts`) | Chromium, WebKit | 80–150 % | stage A: the PR tier (4 projects) of `layout/learn.*.spec.ts` + `ui/learn.a11y.spec.ts`, see the QA hand-back; the full tier is nightly (stage B) |
| Real iPhone, real Android phone | Safari, Chrome | 100 % | stage B |

## 4. Design-state coverage

`pnpm exec tsx scripts/qa/state-coverage.ts --only-phase 8 --phase 8` (a listing; the sign-off run passes the run reports
with `--require-run`): stage A result in the QA hand-back §4. Reviewed exceptions: `docs/qa/design-states.overrides.json`
(P8 entries: `over_guest` dropped; V3TryGameOver/V3LegendsEmpty enum states of their parent boards; S2 `loading` has no
moment; S1 `loading`/`error` and S3 `check`/`promotion` on `/dev/ui/learn/*`).

| Board | Route | Matches | Notes |
|---|---|---|---|
| S1–S6, S9–S12, S14 boards | the routes of plan §4 | stage B (side by side with the `.dc.html` boards) | stage-A reference screenshots: `build/phase8/review/` |

## 5. Error window

`pnpm exec tsx scripts/qa/error-window.ts --since <last dev deploy>`: stage B.

| Issue | Triage |
|---|---|

## 6. Telemetry

Stage A: every §10.1 event is registered in `packages/analytics/src/events/learn.ts` (its test refuses `fen`/`pgn`/`san`/
`uci`/`q` keys); the server events are asserted exactly once through the PostHog sink in the e2e specs, with the PII
guard on every spec. Stage B: PostHog dev live view; Sentry `catalog.volume` spans.

## 7. Performance

| Scenario | Result file | Threshold | Result | `perf/compare.ts` |
|---|---|---|---|---|
| k6 `learn-catalogue.ts` (≤ 20k requests) | `perf/results/p08-learn-catalogue-<sha>.json` | HIT ≥ 95 % (2nd half), dbq=0, no cookie, HIT TTFB p95 ≤ 100 ms | stage B (k6 is not installed on the build machine) | stage B |
| Neon dev-branch queries during the crawl | — | 0 | stage B | — |
| Lighthouse mobile (`apps/web/lighthouserc.learn.cjs`) on the four pages | `lhci-report-learn/` | perf ≥ 0.90, LCP ≤ 2.0 s, CLS ≤ 0.05 | stage B | — |
| `next build` bundle report (P8 rows, `check-bundle-budgets.mjs`) | build log | §9.5 | stage A: see the QA hand-back | — |

## 8. Defects found

| Defect | Issue | Regression test | Status |
|---|---|---|---|
| S6 "Positions to play" row CTA said "Play" to visitors | INTEGRATE-FULL §2.1 | `owner-script-visitors.spec.ts` row 3, `LessonProgressIsland.test.ts` | fixed (stage A) |
| `/legends` and `/legends/positions` served two `<h1>` (the loading fallback's title is prerendered next to the page) | QA hand-back §2 | `learn-public-catalogues.spec.ts` "one h1 in the served HTML" | fixed (stage A) |
| S3 result card: the Rematch button's accessible name ("Rematch, you play Black") did not contain its visible label (WCAG 2.5.3); P2's phone footer Back had the same defect | QA hand-back §2 | `ui/learn.a11y.spec.ts` "S3 over demo" (axe) | fixed (stage A) |
| S1 `error` state scrolled by the safe-area insets on iPhone and iPad portrait | QA hand-back §2 | `layout/learn.one-viewport.spec.ts` "demo S1 error" | fixed (stage A) |
| The P1 authz walker expected 200 from CAT-2/4/5/6 called with a sample cuid and no query | QA hand-back §2 | `test/authz/walker.test.ts` (PUBLIC_SAMPLES) | fixed (stage A; a test defect, not a product one) |

## 9. Definition of done (plan §15, P8a)

| Line | Evidence |
|---|---|
| Deployed to every dev target, M8 on the dev branch, B3/B4/B11/B12/J7/J8 applied | stage B |
| `learn-v3` on for the owner and the E2E pool on dev | stage B |
| Boards reachable; state-coverage 0 missing for the P8a boards | stage A: QA hand-back §4 |
| Public catalogues static, cached, no Set-Cookie; HIT on the second request | stage A: `learn-public-catalogues.spec.ts` (x-nextjs-cache on `next start`); stage B: `x-vercel-cache`, k6 crawl |
| SEO: slugs, redirects 307/308, sitemaps, JSON-LD, member noindex, seo-check | stage A: `learn-redirects.spec.ts`, `learn-public-catalogues.spec.ts`, `seo-check.ts`; stage B: post-deploy |
| Legend practice owner steps 5–8; teaser from PLAY-4; `learn-spoiler.spec.ts` green | stage A: INTEGRATE-FULL owner walk, the learn specs |
| Middleware: matcher/route classes, admin routes authenticate, no Set-Cookie on CAT-* | stage A: `test/api/learn/authz.contract.int.test.ts`, `security.test.ts` |
| Portraits licensed and credited; living legends "Play This Position" | stage A: `legends.test.ts`; owner content (B12) |
| Fixtures `transpositions.json`, `negative.json`, `morphy-anderssen-1858-9.json` source | stage A: `packages/chess-fixtures/learn/` |
