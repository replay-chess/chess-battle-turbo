# Phase 7 sign-off record

<!--
From the template docs/qa/phase-NN-signoff.md (phase-01 plan §12.9, CT X15). Stage A (the local build) is recorded
below; stage B (the dev deploy, the live OpenRouter model, real phones, the 24 h error window) fills the rows marked
"stage B" during the phase's test window. Every defect found gets a failing automated test first (CT X14).
-->

| | |
|---|---|
| Phase | 07 · AI coach |
| Final `dev` SHA | stage B (stage A: branch `p7` on base `b81a763`, uncommitted worktree) |
| Vercel deployment (replay-chess-dev) | stage B |
| OCI socket image tag (dev) | stage B |
| Test window | stage B (≥ 24 h after the last dev deploy) |
| Signed off by | stage B (owner) |

## 1. CI evidence

CI was **not run** in stage A (owner's instruction of 2026-11-17: the Blacksmith quota for the month is used up). The
workflows are written: `ci.yml` (e2e-smoke step "P7 coach specs", job `devices-p7` with a coach path gate),
`coach.yml` (golden adversarial + injection, mock provider), `coach-live.yml` (nightly live smoke, skipped without
`OPENROUTER_API_KEY_CI`), `nightly.yml` (e2e-full and devices-full pick the coach specs up), `post-deploy-dev.yml`
(`--grep "@smoke|@deployed"`: the coach @smoke specs and `coach-abort.deployed.spec.ts`). Local equivalents ran on the
CI-like harness (`build/phase7/RUN-REGRESSION.md`), against a throwaway Docker Postgres.

| Run | Link | Result |
|---|---|---|
| `ci.yml` on the final SHA (verify, integration, e2e-smoke incl. the P7 step, devices-p7) | stage B | |
| `nightly.yml` (e2e-full, devices-full, visual, state-coverage, flags-off, dev-url) | stage B | |
| `coach-live.yml` three nights in a row (≥ 90 % verified, ≤ 10 % regenerated, ≤ 2 % refusals, ≤ $2 a run) | stage B | |
| `post-deploy-dev.yml` for the final deployment (coach @smoke + `coach-abort.deployed.spec.ts`) | stage B | |
| Quarantine (`apps/web/e2e/quarantine.json`) | — | no P7 entry |

## 2. Owner tests

Stage A: T1–T15 (plan §1.2) were walked in Chromium on the local stack (mock provider, the OpenRouter fake, the fake
engine; T1–T6, T10, T11 also on the real Stockfish) by INTEGRATE-FULL, and every row is now an automated spec of
`apps/web/e2e/specs/coach/` (the column "spec"). Stage B repeats them on the dev URL with ego-browser, a real iPhone and a
real Android phone, with the live model.

| # | Check | Spec (stage A, local) | Stage A | Stage B (dev URL) | Notes |
|---|---|---|---|---|---|
| T1 | Moment → Ask about this move | `coach-explain.spec.ts` (desktop, iPhone) | pass | | ≤ 1 CO-1 GET for three hovered moments (D20) |
| T2 | Explain 19.Qd2 (stored, verified, not counted) | `coach-explain.spec.ts` | pass | | `model = "stored"`, SAN chips `data-checked` |
| T3 | Typed question streams verified sentences | `coach-ask-stream.spec.ts`, `coach-states.spec.ts` | pass | | |
| T4 | What if Nd5? (engine pre-run) | `coach-whatif.spec.ts` (desktop, iPad L) | pass | | "Checking Nd5 with the engine", `coach_tool_called{play_moves}` |
| T5 | Show on board | `coach-ask-stream.spec.ts`, `coach-keyboard.spec.ts` (`B`) | pass after fix D3 | | |
| T6 | Engine offline → engine line, not counted; Try again | `coach-fallback.spec.ts` (`engine_down`) | pass | | the worker-stop variant is stage B (OCI) |
| T7 | Burst limit, live countdown | `coach-ratelimit.spec.ts` (desktop, Android) | pass | | real 60 s window (Postgres clock) |
| T8 | coach-capped | `coach-fairuse.spec.ts` | pass | | `/help#fair-use` exists |
| T9 | Membership ends mid-session | `coach-paywall.spec.ts` (402), `coach-entitlement-event.spec.ts` (socket) | pass | | reason `trial_used` for a lapsed trialist |
| T10 | ⌘K Ask on /home | `coach-general.spec.ts` | pass | | |
| T11 | Game over: template → verified LLM line | `review-llm-text.spec.ts` (desktop, iPhone) | see §8 D4 | | swap made observable by the `pause_at:reviewtext` kick fault |
| T12 | Devices and zoom | `e2e/devices/coach/coach-layout.spec.ts` | see §3 | | |
| T13 | Stop → ABORTED ≤ 2 s, not counted | `coach-stop.spec.ts`, `coach-abort.deployed.spec.ts` | pass | | Vercel `supportsCancellation` is stage B |
| T14 | coach-trial-capped | `coach-trial.spec.ts` | pass | | next local day via `x-rc-now` |
| T15 | Legend compare → Ask | `coach-compare-ask.spec.ts` | pass | | the seeded legend game has no analysis: `not_ready` |

## 3. Devices, browsers and zoom

| Device (model, OS version) | Browser (version) | Zoom levels | Result |
|---|---|---|---|
| Local: Playwright Chromium (1.58.2), desktop 1440/1280, iPhone, Android, iPad P/L contexts | Chromium | 100 % (+ the devices tier) | stage A, see the hand-back |
| Real iPhone | Safari | 100 / 125 / 150 % | stage B |
| Real Android phone | Chrome | 100 / 125 / 150 % | stage B |

## 4. Design-state coverage

`pnpm exec tsx scripts/qa/state-coverage.ts --phase 7 --only-phase 7` (stage A, tags): every state of the 11 coach
boards is tagged `@state:` (real data) by `apps/web/e2e/specs/coach/**`; the desktop boards draw one screen in seven
highlighted states, the phone and tablet boards are walked by `coach-states.spec.ts`; `V3CommandPalette.ask` (deferred
to P7 by P1) is reached by `coach-general.spec.ts`. The `--require-run` table of a CI run is pasted here in stage B.

```
stage B: the reached table from the e2e and devices results.json
```

| Board | Route | Matches | Notes |
|---|---|---|---|
| V3CoachSuggested … V3CoachPaywall, V3iPhoneCoach, V3AndroidCoach, V3iPadPCoach, V3iPadLCoach | `/review/<G-01>/coach`, `/dev/ui/coach?state=…` | stage B | side-by-side with the `.dc.html` boards |

## 5. Error window

```
stage B: pnpm exec tsx scripts/qa/error-window.ts --since <last dev deploy>
```

| Issue | Triage (fixed in / accepted because) |
|---|---|

## 6. Telemetry

Stage A: the coach specs assert the server events in the local PostHog sink (`coach_answer_completed` with
`counted`/`status`, `coach_tool_called`, `coach_rate_limited`, `coach_fallback_shown`) and the client events
(`coach_paywall_shown`); every spec that types a question registers it with `telemetry.forbid` (no question text in any
event): since FIX-2 the `ask(page, question, telemetry)` helper does it itself, and the specs that fill the box directly
call `forbid` first. Server cost events against the DB: `test/api/coach/telemetry-parity.int.test.ts`. Stage B: the PostHog live view
(`app_env=dev`) and the §10 dashboards and alerts.

## 7. Performance

| Scenario | Result | Threshold | Result | Notes |
|---|---|---|---|---|
| k6 `coach-context` (local, P7-H-OPS) | p95 13.2 ms | < 150 ms | pass | local `hops` database |
| k6 `coach-sse` (local, P7-H-OPS) | first frame p95 133 ms, replay p95 164 ms, prestream p95 52 ms, 19/19 aborts ≤ 2 s | < 400 / 300 / 120 ms | pass | 4 → 12 streams locally; the 50-stream run is against dev (stage B) |
| k6 `engine-analyse` (local, P7-H-OPS) | p95 110 ms | < 1.2 s | pass | fake engine |
| Live first verified sentence (20 questions on dev) | stage B | p50 ≤ 3 s, p95 ≤ 6 s | | |
| Vercel GB·s per stream | stage B | §9.6 gate | | |

## 8. Defects found

Found by the QA stage's specs on the local stack (stage A), each fixed with its regression test:

| Defect | Regression test | Status |
|---|---|---|
| D1 The mock's G-01 plan and legend answers named moves of a line the model had not checked (the design answers were grounded by a `play_moves` result): the plan chip fell back to the engine line (V1) | `lib/coach/llm/mock.test.ts` "check their line with play_moves"; `coach-ask-stream.spec.ts` | fixed (the scripts call `play_moves` first) |
| D2 `/review/<live game>/coach` answered "We couldn’t find that game" instead of `not_ready` (plan §12.5) | `lib/coach/context.test.ts` "a live game …", `test/api/coach/context.int.test.ts`, `coach-live-game-guard.spec.ts` | fixed (`liveGuard`) |
| D3 "Show on board" drew only the last sentence's annotation during a live answer (often a single square), while a reload drew the stored, merged one | `features/coach/coachMachine.test.ts` "turnAnnotation", `coach-ask-stream.spec.ts` | fixed (`turnAnnotation`) |
| D4 The template → LLM swap on the game-over card could not be shown (REVIEW_TEXT finished before the card painted) | `apps/analysis-worker/src/jobs/review-text.int.test.ts` "pause_at:reviewtext", `review-llm-text.spec.ts` | test hook added (dev/test worker only) |
| D5 `unverified_once` always failed the first sentence, so no retract was ever visible | `lib/coach/llm/mock.test.ts`, `coach-retract.spec.ts` | fixed (`x-rc-fault-at` places it) |

## 9. Definition of done

The plan's §15 checklist, with the stage A evidence (the rest is stage B):

- [x] With `coach` off, no entry point renders and every coach route returns 404: the `coach-off` project (only the P7 flags off: `e2e/specs/coach/coach-off.spec.ts` plus the P1 shell, P3 review and P2 game-over specs; P7-R45) and `e2e/specs/flags-off.spec.ts` "coach off @p7" (every phase's flags off). FIX-2 runs: see `handback-FIX-2.md`.
- [x] All Playwright coach specs (§12.5), with the paywall on and leased personas, plus the device × zoom coach spec, axe and the visual spec: `apps/web/e2e/specs/coach/`, `apps/web/e2e/devices/coach/` (local runs in the QA hand-back).
- [x] Every value of the 7-state enum on all 11 boards is tagged from real data (§4) and on `/dev/ui/coach`.
- [x] Also reachable: `not_ready`, `offline`, `in_flight`, `stopped`, not-found, the trial fair-use states (`coach-trial-spent` added for the trial total) and the general empty state.
- [x] 0 unverified sentences emitted in any test; the injection corpus and the golden set pass with the mock provider (`run-golden.ts --provider mock`).
- [x] Burst, daily, monthly and trial caps are enforced with the documented 429 bodies (`coach-ratelimit`, `coach-fairuse`, `coach-trial`, `test/api/coach/limits.int.test.ts`).
- [x] Nothing is counted for replays, fallbacks, aborts, stops or errors; cost is recorded (`coach-fallback`, `coach-stop`, `coach-abort.deployed`).
- [x] A mid-session 402 and `entitlement:changed` both show `RenewSheet` in place (`coach-paywall`, `coach-entitlement-event`).
- [x] The §11.1 authz matrix passes (`test/api/coach/authz.int.test.ts`, `coach-privacy.spec.ts`).
- [ ] Stop verified on the deployed dev site (`coach-abort.deployed.spec.ts` from `post-deploy-dev.yml`): stage B.
- [ ] The nightly live smoke green 3 nights in a row: stage B (needs `OPENROUTER_API_KEY_CI`).
- [ ] Owner test T1–T15 on the dev URL with ego-browser and real phones; `error-window.ts` clean for 24 h: stage B.
- [ ] Dashboards and alerts of §10: stage B.
