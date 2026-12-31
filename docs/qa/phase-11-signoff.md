# Phase 11 sign-off record

<!--
Template (phase-11 plan §12.0 X15, §12.5, §15; phase-01 plan §12.9), filled in two stages. Stage A (local build, no
deploy, no CI: the Blacksmith quota of 2026-11 was used up) is recorded below with the data each check ran on. Stage B
(the owner's deploy to dev, the dev-site test window of at least 24 h, real devices, dashboards) fills the blanks.
Screenshots go to docs/qa/phase-11/ (ego-browser page.screenshot). Every defect found gets a failing automated test
first, named `regression: <slug> (#issue)` (CT X14).
-->

| | |
|---|---|
| Phase | 11 · Public site, auth, system screens, PWA |
| Stage A branch / base | `p11` from `dev@b5ad278` (Phases 0–6), built locally 2026-11-19 |
| Final `dev` SHA | `<sha>` (stage B) |
| Vercel deployment (replay-chess-dev) | `<dpl_…>` · https://replay-chess-dev-replaychess007-1069.vercel.app (stage B) |
| OCI image (dev socket) | `<tag>` (stage B: the `notice` broadcast and the maintenance guard) |
| Test window | <last dev deploy, ISO time> → <sign-off, ISO time> (≥ 24 h) |
| M11 on the dev branch | `prisma migrate deploy` at <time> (stage B; never `migrate dev`, never `db push`) |
| Switches on dev | `NEXT_PUBLIC_PUBLIC_V3`, `NEXT_PUBLIC_CONSENT_BAR`, `NEXT_PUBLIC_PWA_V3` = `on` at <time>; Edge Config `replay-ops` `notice: null`, `flags.auth_custom_flows: true` |
| Signed off by | <owner> on <date> |

## 1. CI evidence

CI was **not run** in stage A (owner's instruction of 2026-11-17: the month's Blacksmith quota is used up). The workflow
edits are written (Blacksmith runners only) and wait for stage B:

| Run | Link | Result |
|---|---|---|
| `ci.yml` on the final SHA: verify (v3 switches on: P11 bundle rows hard, SW precache ≤ 600 KB, SW routes), integration, e2e-smoke (+ the `@p11` step, `auth-prebuilt`, the `sw-on` service-worker specs, the marketing document size gate), devices-p11 | | |
| `nightly.yml`: e2e-full (v3, `sw-on` on shard 2, `auth-prebuilt` on shard 3), devices-full (P11 specs on all 40 projects), state-coverage (P11 step), lighthouse-p11, sw-kill, flags-off | | |
| Quarantine (`apps/web/e2e/quarantine.json`): entries and expiry | | |

Stage A local equivalents (the CI-like harness, `RUN-REGRESSION.md` of the build; Docker Postgres `rc-p11-dev-pg` with
every migration and the data loaded through the product's own code: members A–P, the P3 review seed of member A,
persona S's real imports analysed by the worker, the P5 bank):

| Check | Result | Data |
|---|---|---|
| Bundle budgets (`check-bundle-budgets.mjs`, P11 rows hard, no `pendingUntil`; the script's reading, not `next build`'s "First Load JS" column: `docs/decisions.md`) | unit 14/14 on the script; on the last measured on-build every P11 row was within budget (`/` 126.2 kB of 180, `/pricing` 155.0 of 200, auth ≤ 151.6 of 210, `/offline` 143.9 and `/maintenance` 146.1 of 150, root 404 112.9 of 150); the REGRESSION `build` suite re-measures | none (build output) |
| Device × zoom (PR tier) `layout/p11-viewport.spec.ts`, `ui/p11-states.spec.ts`, `routes.real.ts @p11` | QA: 60 passed / 0 failed (viewport + real routes), 39 passed / 0 failed (states: 155 board states on their device). REGRESSION round 2: p11 job 58 passed / **7 failed** (the member consent test, A had a stored choice; the footer selector; the phone hero under the card), 11 failed alone (verify-2 tests M3). FIX-2: `layout/p11-viewport.spec.ts` (whole file) + P5 `train.spec.ts:265` on every device project, 24 passed / 0 failed (16 skipped by project), member load CLS with the first-visit bar ≤ 0.02 asserted on /home and /train **FIX-2's 24/0 was never re-checked; review round 3 (FIX-3):** the first-visit test now measures every primary action and board against the bar's box after the load and once scrolled into view (clipped by the page's own scroll region), and the load's CLS with the first-visit bar (≤ 0.05). Run on 24 projects (8 device families × 100/125/150 %): first run **18 failed** of 66 (desktop and iPad landscape at 125–150 %: the hero's actions under the bar; phones at 125–150 %: Home's board under the card; 262 px wide: sideways scroll on `/` and a blog post; plus the test counting a submit button hidden by its own scroll region); after the fixes 66 passed / 0 failed (30 skipped by project). PR tier P11 job (viewport, states, real routes): 67 passed / 0 failed. P5 `layout/train.spec.ts` + `layout/home.spec.ts` (PR tier, the consent changes): 235 passed / 0 failed. WebKit projects report no layout shifts, so CLS is measured on the Chromium ones only | member A (consent rows removed first), a leased `none` persona, user Q; member A's P3 seed |
| Design-state coverage, 41 P11 boards | §4 below | spec listings |
| Telemetry coverage (`test/qa/p11-telemetry-coverage.test.ts`) | every §10.1 event asserted by a spec, 6 listed with their reason; 4 more (`auth_reset_completed`, `auth_verify_completed`, `auth_signup_completed`, `account_created`) are asserted only by stage-B tests and counted apart (FIX-1) | e2e sources |
| Service worker (`sw-on`, SW specs) | 6 passed / 0 failed | `replay` (members A, B, O, S) |
| Marketing documents (`scripts/qa/check-document-size.mjs`) | every static document 11.6–18.1 kB compressed (budget 60) | none |
| k6 `p11` local smoke | 0 errors; search MISS p95 33 ms; return-target p95 39 ms; notice p95 37 ms; static documents p95 17 ms | none |

## 2. Owner tests (plan §1, dev site, ego-browser; then a real iPhone and a real Android phone)

Stage A walked every row locally (INTEGRATE-FULL hand-back §1: all rows PASS on the production e2e build with the
switches on; the flags-off walk 14/14). Stage B repeats them on the dev URL:

| # | Check | Result (pass / fail) | Screenshot | Notes |
|---|---|---|---|---|
| 1 | Signed out: landing, pricing (monthly/yearly, required, checkout failed), about, blog, a post, help, contact, legal, licences | | `docs/qa/phase-11/1-….png` | |
| 2 | Pricing signed in: never trialled, trial used, member, legacy, past due | | | |
| 3 | Auth: wrong password, unknown email, Google, rate limit, sign-up + verify (a throwaway address the owner approves), reset (a disposable user), return target | | | the creating/resetting steps are stage B only |
| 4 | Errors: 404 signed out / signed in / missing game, 500 (Event ID, Copy, Report, Try again twice), global error | | | |
| 5 | Offline: cached pages, the offline page rows, Back online | | | |
| 6 | Maintenance: `notice:set --target dev` (all, then online), the page, the in-game chip, a refused pairing (P9) | | | |
| 7 | Consent: first visit, reject, preferences, a second device of the same member | | | |
| 8 | PWA: desktop popover, Android card, iPhone steps, iPad popover, update during a game | | | |

## 3. Devices, browsers and zoom (plan §12.5 item 1)

| Device (model, OS version) | Browser (version) | Zoom levels | Result |
|---|---|---|---|
| desktop 1440×900 | Chrome | 100 %, 150 % | |
| desktop 1280×800 | Chrome | 100 % | |
| iPad (portrait) | Safari | 100 % | |
| iPhone | Safari | 100 % | |
| Android phone | Chrome | 100 % | |

## 4. Design-state coverage

`pnpm exec tsx scripts/qa/state-coverage.ts --phase 11 --only-phase 11` (stage A, listing mode, 2026-11-19):

```
| Board | Phase | Real data | Demo only | Missing | Deferred | Ignored |
|---|---|---|---|---|---|---|
| V3About | P11 | default | — | — | — | — |
| V3AndroidPwaInstall | P11 | prompt, installing, snoozed, gone | installed | — | — | — |
| V3BlogIndex | P11 | default, empty_category | loading | — | — | — |
| V3BlogPost | P11 | default | — | — | — | — |
| V3Contact | P11 | default, sending, sent, error | — | — | — | — |
| V3CookieConsent | P11 | bar, preferences, saved, gone | — | — | — | — |
| V3Error404 | P11 | signed_out, signed_in, missing_game | — | — | — | — |
| V3Error500 | P11 | default, retrying, failed_again, report_form, reported | — | — | — | — |
| V3ErrorGlobal | P11 | light, dark | reloading | — | — | — |
| V3Help | P11 | default, no_results | — | — | — | — |
| V3iPadLanding | P11 | default | — | — | — | — |
| V3iPadPCookie | P11 | bar, preferences, saved, gone | — | — | — | — |
| V3iPadPError404 | P11 | default | — | — | — | — |
| V3iPadPError500 | P11 | default | retrying, failed_again, report_form, reported | — | — | — |
| V3iPadPOffline | P11 | offline | checking, back_online | — | — | — |
| V3iPadPPwaInstall | P11 | steps, dismissed, gone | — | — | — | — |
| V3iPadPricing | P11 | logged_out, logged_in, required, checkout_failed, trial_used, monthly, yearly | — | — | — | — |
| V3iPadSignIn | P11 | default | loading, wrong_password, unknown_email, rate_limited, oauth_loading | — | — | — |
| V3iPadSignUp | P11 | default | loading, email_taken, weak_password, empty_fields | — | — | — |
| V3iPhoneCookie | P11 | bar, preferences, saved, gone | — | — | — | — |
| V3iPhoneError404 | P11 | default | — | — | — | — |
| V3iPhoneError500 | P11 | default, retrying, failed_again, report_form, reported | — | — | — | — |
| V3iPhoneLanding | P11 | default | — | — | — | — |
| V3iPhoneOffline | P11 | offline | checking, back_online | — | — | — |
| V3iPhonePricing | P11 | logged_out, logged_in, required, checkout_failed, trial_used, monthly, yearly | — | — | — | — |
| V3iPhonePwaInstall | P11 | steps, dismissed, gone | — | — | — | — |
| V3iPhoneSignIn | P11 | default, loading, wrong_password, unknown_email, rate_limited, oauth_loading | — | — | — | — |
| V3iPhoneSignUp | P11 | default, loading, email_taken, weak_password, empty_fields | — | — | — | — |
| V3Landing | P11 | default, signed_in | loading | — | — | — |
| V3Legal | P11 | default | — | — | — | — |
| V3Maintenance | P11 | page, in_game | — | — | — | — |
| V3Offline | P11 | offline, checking, back_online | — | — | — | — |
| V3PaywallHard | P11 | monthly, yearly | — | — | — | — |
| V3PaywallSoft | P11 | — | under_limit, limit_reached, sheet_open | — | — | — |
| V3Pricing | P11 | logged_out, logged_in, required, member, checkout_failed, legacy, trial_used, monthly, yearly | — | — | — | — |
| V3PwaInstall | P11 | prompt, installing, installed, snoozed, gone | — | — | — | — |
| V3PwaUpdate | P11 | ready, later, in_game | refreshing | — | — | — |
| V3ResetPassword | P11 | default, sending, unknown_email, sent, saving, done | — | — | — | — |
| V3SignIn | P11 | default, loading, wrong_password, unknown_email, rate_limited, oauth_loading | — | — | — | — |
| V3SignUp | P11 | default, loading, email_taken, weak_password, empty_fields | — | — | — | — |
| V3VerifyEmail | P11 | default, verifying, wrong_code, expired, resend_cooldown | — | — | — | — |
Real 130 · demo 25 · demo without reason 0 · missing 0 · deferred 0 · ignored 0
```

Stage A reading (FIX-1, verify-1 tests m1): this listing counts tests that carry the `@state:` tag, whether they run
here, are skipped (stage-B-only, unprovisioned pool users) or failed, so "Real 130" above means **tags present: 130**,
not 130 states proven. Known tag-only states in stage A: `V3ResetPassword.done` (`auth/reset.spec.ts`, `stageBOnly`),
the leased-persona `V3Pricing` states when no pool user is provisioned. No state counts as real until
`--require-run --from-json` has read the results of a run.

For the sign-off, re-run with `--require-run --from-json` on the CI results of the final SHA (only passing tests count).

## 5. Lighthouse (plan §12.5 item 2) and the network panel (item 3)

| Page | Performance | Accessibility | LCP | TBT | CLS | LCP element |
|---|---|---|---|---|---|---|
| `/` | | | | | | |
| `/pricing` | | | | | | |
| `/sign-in` | | | | | | |
| `/blog/kasparov-karpov-valencia-2009-nf6-sacrifice` | | | | | | |
| `/help` | | | | | | |

`/` signed out, network panel: no clerk-js, no PostHog, no GA, no TanStack chunk; total transfer: <kB>.

## 6. Dashboards (plan §12.5 items 4–7)

- Clerk (development): paths, bot protection, email-code verification, session token claims `md`, `ini`, `usn`: <screenshots>.
- Vercel `replay-chess-dev`: env names present (§7.9), Edge Config connected, Firewall rules (60/min per IP on
  `/api/search` and `/api/return-target`, `/sign-*` bursts), Edge Config reads for the window: <n> of 100k,
  `get_runtime_errors` for the window: <empty | triaged>.
- Sentry: a test 500's Event ID = the page's; the feedback item is linked; no PII in the event.
- PostHog: with consent `landing_viewed` arrives with `app_env=dev`; without consent nothing for that session.

## 7. Error window

`pnpm exec tsx scripts/qa/error-window.ts --since <last dev deploy>`: <output; every new issue triaged>.

## 8. Performance

- k6 `perf/k6/src/scenarios/p11.ts` against dev (`WEB_APP_URL=<dev URL> k6 run dist/p11.js`, inside the 60 % quota
  rule): `perf/results/p11-public-<sha>.json`; thresholds of §9.1 (search MISS p95 ≤ 250 ms, HIT > 90 %, return-target
  p95 ≤ 200 ms, notice and documents HIT).
- Stage A (FIX-1, 2026-11-20): the plans of the contact limit count, the daily send budget, the support retry and prune
  sweeps and the member search are part of the hot-query gate (`apps/web/scripts/explain-hot-queries.ts`
  `p11HotQueries()`, run by the `int` suite with `enable_seqscan`/`enable_sort` off): all five `ok` on a fresh local
  Postgres after `prisma migrate deploy` (support_requests via `support_requests_createdAt_idx`; the member search in
  `game_players_userId_endedAt_gameId_idx` order, no Sort).
- Stage B: `EXPLAIN (ANALYZE, BUFFERS)` of the same statements on the perf branch (`--scale 100`): <attach>.
- Speed Insights after one week on dev (p75 per route against §9.1): <table>.

## 9. Defects

| Slug | Found in | Regression test | Fix |
|---|---|---|---|
| sw-navigate-gate | INTEGRATE-FULL walk (F3) | `e2e/specs/system/maintenance.spec.ts` "member A with the v3 service worker in control" | `lib/system/maintenance-gate.ts` `isGateDocument()` |
| absolute-redirect-url | INTEGRATE-FULL walk (F2) | `e2e/specs/auth/sign-in.spec.ts` "signed out on a member URL" | `lib/navigation/return-to.ts` `returnPathFromParam()` |
| blog-skeleton-aria | QA `ui/p11-states.spec.ts` (axe: `aria-prohibited-attr`) | `ui/p11-states.spec.ts` V3BlogIndex.loading | `role="status"` on the skeleton grid |
| hit-targets-blog-footer | QA `layout/p11-viewport.spec.ts` | the same spec (hit targets) | breadcrumb and footer links `tap-target`; category chips 44 px wide on touch |
| signin-completed-after-step | QA telemetry coverage | `e2e/specs/auth/sign-in.spec.ts` (auth_signin_completed) | `SignInCompletion` reports a sign-in Clerk finished on its own step |
| pwa-launch-never-sent | QA telemetry coverage | `e2e/specs/p11/telemetry.spec.ts` | `AppSwBoot` reports `pwa_launch` once per tab |

## 10. Definition of Done (plan §15) with evidence

| Item | Stage A evidence | Stage B |
|---|---|---|
| Deployed | — | |
| Boards (41, 0 missing, demo-only reasons) | §4 | re-run with `--require-run` |
| Routes | INTEGRATE-FULL walk; `layout/p11-viewport.spec.ts` | |
| Lit slots | `/help#fair-use`, Pricing → Help, How we grade → Pricing (P3's `how-we-grade.spec.ts`); the queue row (P9), Settings rows (P10) and the guest header (P10) are cross-phase | |
| APIs | `test/api/*.contract.int.test.ts`, `test/api/contract.test.ts` (int suite), `e2e/specs/p11/security.spec.ts` | |
| Middleware | unit tests (route classes, scanner, auth-page rule, maintenance gate) | |
| Consent | `consent.spec.ts`, `consent-reject.spec.ts`, the telemetry fixture's default cookie | PostHog live view |
| SW/PWA | `sw-on` specs, precache check, `sw-kill.spec.ts` | kill switch rehearsed on dev; installability on devices |
| Legacy removed | deferred (interface check R0.2): after the switches are on in production | owner action |
| CI green | not run (quota) | |
| Regression | the separate REGRESSION step | |
| Owner test | §2 | |
| No new errors | — | §7 |
| Telemetry | `test/qa/p11-telemetry-coverage.test.ts` | PostHog `app_env=dev` |
| Performance | budgets, CLS ≤ 0.05 in the device suite | k6, EXPLAIN, Lighthouse, Speed Insights |
| Docs | `docs/implementation-plan.md` pointer, `docs/runbooks/{maintenance,rollback}.md`, `docs/decisions.md` | |
