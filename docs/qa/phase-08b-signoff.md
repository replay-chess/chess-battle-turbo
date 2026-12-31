# Phase 8b sign-off record

<!--
From the template (docs/qa/phase-NN-signoff.md, CT X15). P8b (phase-08 plan D8-16, §15): the lesson player, the
opening deck and the lights-up slots. Stage A (the local build) filled in what a local run proves; "stage B" cells are
filled in after the deploy to dev. CI was not run in stage A (Blacksmith quota, owner's instruction 2026-11-17).
-->

| | |
|---|---|
| Phase | 8b · Learn: legend lessons, the opening deck, lights-up slots |
| Final `dev` SHA | stage B |
| Vercel deployment (replay-chess-dev) | stage B |
| OCI socket image tag (dev) | unchanged |
| Test window | stage B (≥ 24 h) |
| Signed off by | stage B |

## 1. CI evidence

| Run | Link | Result |
|---|---|---|
| `ci.yml` on the final SHA (integration incl. `test/api/learn/*`, e2e-smoke P8 step, devices-p8) | stage B | not run in stage A |
| `nightly.yml` (e2e-full, devices-full, visual, P8 state-coverage gate, flags-off) | stage B | not run in stage A |
| `post-deploy-dev.yml` | stage B | not run in stage A |

## 2. Owner tests (§1.2 steps 9–14)

| # | Check | Result | Screenshot | Notes |
|---|---|---|---|---|
| 9–13 | lessons, resume, stars, the opening drill and deck, the hub/plan/summary/caught-up/Home/⌘K slots | stage A: pass on desktop and Android (INTEGRATE-FULL owner walk) | `build/phase8/review/owner-script/` | stage B: dev URL, real iPhone and Android |
| 14 | P6 weakness rows link the lesson | N/A in stage A (P6 not in the base) | — | after P6 merges: `learn-lights-up.spec.ts` S16 (`@p6-merged`) + `handbacks/p6-lessons-for-weakness.patch` |

## 3. Devices, browsers and zoom

S7 (narrating, guess, Story), S8, S11 member states and S15 on the device × zoom suite: stage A, the PR tier of
`layout/learn.one-viewport.spec.ts` (real routes as a leased `learn-fresh` + `/dev/ui/learn/lesson`); full tier nightly.

## 4. Design-state coverage

`state-coverage.ts --only-phase 8 --phase 8`: see the QA hand-back §4 (P8a and P8b boards are one list in
design-states.json, phase 8).

## 5. Error window

stage B.

## 6. Telemetry

`learn_lesson_completed {stars}` exactly once (lesson.spec), `learn_opening_drill_*` and the LRN events through the sink;
the PII guard on every spec; stage B: PostHog dev live view.

## 7. Performance

| Scenario | Result file | Threshold | Result |
|---|---|---|---|
| k6 `learn-writes.ts` (LRN-2 20 rps, LRN-3 5 rps, PLAY-1 5 rps, 2 min) | `perf/results/p08-learn-writes-<sha>.json` | server p95 ≤ 150 / 250 / 300 ms, 0 errors, < 1 % 429 | stage B |
| `EXPLAIN (ANALYZE, BUFFERS)` Q-V1…Q-T1 on a dev child branch | attached to the PR | data-model §13.6 | stage B |

## 8. Defects found

| Defect | Issue | Regression test | Status |
|---|---|---|---|
| (see the P8a record and the hand-backs; none open from stage A for P8b) | | | |

## 9. Definition of done (plan §15, P8b)

| Line | Evidence |
|---|---|
| M8b on dev one release before the first OPENINGS write; the Opera Game published; WP-C lessons published | stage B; owner content (QA hand-back owner actions) |
| S7, S8, S11 member states reachable; state-coverage 0 missing | stage A: QA hand-back §4 |
| Lessons: steps 9–10; idempotent progress; lessonsDone and the plan bit; `build.test.ts` for every lesson file | stage A: `lessons.contract.int.test.ts`, `scripts/lessons/build.test.ts` |
| Opening drill: step 11; LRN-3 idempotent; the bank cap unaffected; OPENINGS session with a due card | stage A: `drill.contract.int.test.ts`, `opening-drill*.spec.ts` |
| Lights up L1–L9 and S16 with real data; hidden with `learn-v3` off | stage A: `learn-lights-up.spec.ts`, `owner-script-learn-off.spec.ts`; S16 after P6 |
