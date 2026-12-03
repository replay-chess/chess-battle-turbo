# Phase 10 sign-off record

Phase 10 (profile, settings, membership, notifications), plan `docs/plan/phase-10-profile-settings-membership-notifications.md`
§12.9, §12.11 and §15. This record has two parts:

- **Stage A** (local build, 2026-12-01/02): filled in below. Everything ran on this machine against the throwaway Docker
  Postgres `rc-p10-dev-pg` (databases `replay`, `p10reg`), with `account-v3` on, the fake engine except where noted,
  the upstream mock (Chess.com, Lichess and the payment provider), the PostHog sink, the email dry-run transport, the
  local push sink, the S3 fake for R2, and the Clerk development instance's E2E pool users. **No CI ran** (owner's
  instruction of 2026-11-17: the Blacksmith quota for the month is used up); nothing was deployed, nothing was written
  to Neon, no Clerk user was created or deleted, no real email or push left the machine.
- **Stage B** (deploy to dev, the owner's walk, real devices, the 24 h error window, k6 on dev): the rows marked
  *stage B* are filled in by whoever runs it, with the same headings.

| | |
|---|---|
| Phase | 10 · Profile, settings, membership, notifications |
| Stage A tree | branch `p10`, based on `1a4308c`, uncommitted at the time of writing |
| Final `dev` SHA | *stage B* |
| Vercel deployment (replay-chess-dev) | *stage B* |
| OCI socket / worker image tags (dev) | *stage B* |
| Test window | *stage B* (≥ 24 h after the last dev deploy) |
| Signed off by | *stage B* (owner) |

## 1. CI evidence

| Run | Link | Result |
|---|---|---|
| `ci.yml` on the final SHA (verify with the P10 bundle rows, integration incl. the P10 EXPLAIN entries, e2e-smoke incl. the `@p10` step, devices-p10) | *stage B* | not run in stage A (no CI) |
| `nightly.yml` (e2e-full, devices-full, state-coverage incl. the P10 step, flags-off) | *stage B* | not run in stage A |
| `post-deploy-dev.yml` for the final deployment (`@smoke`, incl. the six P10 `@smoke` specs) | *stage B* | — |
| Quarantine (`apps/web/e2e/quarantine.json`) | no P10 entry | — |

Stage A's local equivalent of ci.yml + nightly.yml is `build/phase10/RUN-REGRESSION.md` (`regress.sh` suites plus the
QA additions of its §8); the whole-suite results are in the REGRESSION step's hand-back.

## 2. Owner test script (§1.2)

Stage A walked rows 1–14 locally with Playwright on Desktop Chrome and an emulated Pixel 7 (INTEGRATE-FULL; screenshots
`build/phase10/review/owner-script/`, 178 files, outside the repo; copied into `docs/qa/phase-10/` in stage B with the
dev-site screenshots). The walk's own gap steps now live in the repo as `membership-switch.spec.ts` (rows 10–11).

| # | Check | Stage A (local) | Stage B (dev, ego-browser; real iPhone and Android for rows 5, 8, 9) |
|---|---|---|---|
| 1 | Own profile: tabs, Games search / filters / bulk review → graded, Export PGN, Stats, Milestones | pass / pass | |
| 2 | Profile edit, avatar upload, second tab follows | pass / flaky on the second tab (open issue §7.1) | |
| 3 | Another player: presence, block / unblock, challenge, report | pass / pass | |
| 4 | Private profile, guest pages, CDN on the second load | pass (local half; `x-vercel-cache` is stage B) | |
| 5 | Board theme follows in a second window and on the phone | pass / pass | |
| 6 | Sounds, volume, autoplay blocked | pass / pass | |
| 7 | Training: bank size, release hour, scope | pass (wording of "says 07:00" is an owner decision, §7.3) | |
| 8 | Push: enable, test push, click, denied, iOS install | pass / pass (push sink) | real devices |
| 9 | The reminder arrives at the chosen minute, no idle query | pass (real worker run, ~20 min) | Sentry query check |
| 10 | Trial and plan switch, cancel flows, pause | pass / pass | provider test mode |
| 11 | Past due → update payment → one refresh | pass / pass | |
| 12 | Download your data (8 entries, email link) | pass / pass | |
| 13 | Delete account (opponent keeps the games) | pass (local half; Clerk deletion is stage B) | Clerk dev dashboard, provider dashboard |
| 14 | Username change, 308 from the old handle, cooldown | pass / pass | |

## 3. Devices, browsers and zoom

| Device (model, OS version) | Browser (version) | Zoom levels | Result |
|---|---|---|---|
| Desktop Chrome (emulated, Playwright Chromium) | Chromium of Playwright 1.58 | 100 % | pass (stage A) |
| Pixel 7 (emulated) | Chromium of Playwright 1.58 | 100 % | pass (stage A) |
| `playwright.devices.config.ts` PR tier (`DEVICES_ONLY=p10`) | — | 80–150 % | run by INTEGRATE-4; whole tier in the REGRESSION step |
| Real iPhone (Safari, then installed PWA) | *stage B* | | |
| Real Android (Chrome) | *stage B* | | |

## 4. Design-state coverage (§12.11)

`pnpm exec tsx scripts/qa/state-coverage.ts --only-phase 10 --phase 10` (harness env, `--list`), 2026-12-02:
**Real 59 · demo 120 · demo without reason 0 · missing 0 · ignored 68** (INTEGRATE-4: Real 48). The QA package moved
`V4Profile.new_user` / `.not_linked`, `V4Membership.free` / `.expired` / `.trial_cancelled` / `.switching`,
`V4PlanSwitch.trial` / `.done` / `.downgrade` and `V4CancelSub.trial_offer` / `.trial_done` to real rows.

## 5. Performance

- k6 (`perf/README.md` "Phase 10"): local smokes of `account-reads`, `guest-profile` (`/p/{u}`), `prefs-write` and
  `notify-burst` pass (`perf/results/p10-*-local-1a4308ca.json`); `delete-heavy` needs throwaway users who just passed
  Clerk's step-up and is stage B. The dev runs at the plan's loads are *stage B*.
- Query plans: `docs/perf/p10-plans.md` (EXPLAIN ANALYZE of the §9.1 statements from their own builders, on the local
  2,000-game member). Observation: the profile's `strengths` statement counts the member's analysed games by joining
  every `game_players` row to `games` (11.6 ms cold on 2,000 games, inside the public body's 60 s data cache); a
  denormalised count is the follow-up if the dev capture confirms it.
- The CI EXPLAIN gate (`apps/web/scripts/explain-hot-queries.ts`) now plans 18 P10 statements and checks the 7 M10
  indexes: 99 statements ok on `p10reg`.
- Bundle budgets: the verify build's P10 rows (see the QA hand-back for the numbers of this tree).

## 6. Telemetry

Asserted through the sinks (§12.5 X6): `settings_changed` (keys only), `profile_edit_saved` (field names, the typed bio
forbidden), `profile_viewed`, `profile_tab_changed`, `profile_stats_viewed`, `profile_edit_opened`,
`membership_action_clicked`, `push_permission_result`, `notif_prompt_shown`, `notification_channel_changed`, server
`account_delete_completed` (once) and server `notification_sent` (from the worker). *Stage B*: the PostHog live view on
dev shows the same events with `app_env=dev`.

## 7. Defects found by the QA package and their regression tests

| Defect | Fix | Regression test |
|---|---|---|
| The worker never sent `notification_sent` / `notification_failed` / `data_export_ready` (plan §10.1 server events) | the dispatcher reports each settled medium with `lagSec` from the row's due time; the export build reports `{games, bytes}` | `delivery-events.test.ts`, `notify-dispatch.int.test.ts`, `export-build.int.test.ts`, `account-telemetry.spec.ts` |
| The profile area sent none of its §10.1 events; `profile_edit_saved` bypassed the e2e sink and named `countryCode` (not in the registry) | `features/profile/telemetry.ts` (`trackProfile`) wired into the profile, guest, report and edit screens; `changedFieldNames` maps `countryCode` → `country` | `account-telemetry.spec.ts`; `form.test.ts` (profile-edit-country-event) |
| A yearly → monthly switch closed the dialog before its done step (the new state offers no switch) | the dialog keeps the view it opened with | `membership-switch.spec.ts` (switch-downgrade-done-step) |
| `/profile/edit` failed hydration (React #418): Node and Chromium name some regions differently | the page passes the server-built country list | `account-real-states.spec.ts` (profile-edit-country-hydration) |
| `/` on the profile's Games tab opened the global palette instead of focusing the search | the tab's key listener runs on `document`, before the shell's | `account.keyboard.spec.ts` (games-tab-slash-search) |

Open (not fixed in stage A): 7.1 the second tab of row 2 sometimes keeps the old avatar (INTEGRATE-FULL open issue 1;
seen once more on desktop under a parallel run, green on re-run); 7.2 `x-vercel-cache` on `/@{u}` (stage B);
7.3 the release-hour wording (owner decision).

## 8. Error window (§12.9 item 9)

*Stage B*: `scripts/qa/error-window.ts --since <last deploy>` over ≥ 24 h; each new Sentry issue or Vercel runtime error
triaged here with its `x-request-id`.
