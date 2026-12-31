# Phase 12 sign-off record

Phase 12 (tournaments and admin), plan `docs/plan/phase-12-tournaments-and-admin.md` §12.8 and §15. This record has two
parts:

- **Stage A** (local build, 2026-12-03/04; three review rounds with their fixes FIX-1, FIX-2 and FIX-3 on 2026-12-17/18,
  and the final local regression on 2026-12-18): filled in below. Everything ran on this machine against the throwaway Docker
  Postgres `rc-p12-dev-pg` (databases `replay` for the stack and e2e, `p12i2` for the integration files, `p12perf` for
  the query plans), with `tournaments-v3` and `admin-v3` on, the e2e socket with `TOURNAMENT_ENGINE=on`, the fake engine
  except where noted, the upstream mock (Chess.com, Lichess and the payment provider's test checkout), the PostHog sink,
  the email and push dry-run transports, the S3 fake for R2, and the Clerk development instance's E2E users (members A-P,
  the read-only Q and R, pool users 01-04 as leased personas). **No CI ran** (owner's instruction of 2026-11-17: the
  Blacksmith quota for the month is used up); nothing was deployed, nothing was written to Neon, no Clerk user was
  created or deleted, no real email or push left the machine, no live payment API was called.
- **Stage B** (deploy to dev, the owner's walk on real devices, the 24 h error window, k6 on dev): the rows marked
  *stage B* are filled in by whoever runs it, with the same headings.

| | |
|---|---|
| Phase | 12 · Tournaments and admin |
| Stage A tree | branch `p12`, based on `15357cb7`, uncommitted at the time of writing |
| Final `dev` SHA | *stage B* |
| Vercel deployment (replay-chess-dev) | *stage B* |
| OCI socket / worker image tags (dev) | *stage B* |
| Test window | *stage B* (≥ 24 h after the last dev deploy) |
| Signed off by | *stage B* (owner) |

## 1. CI evidence

| Run | Link | Result |
|---|---|---|
| `ci.yml` on the final SHA (verify with the P12 bundle rows, integration incl. the P12 EXPLAIN entries and the M12 index check, e2e-smoke incl. the new `@p12` step, devices-p12) | *stage B* | not run in stage A (no CI) |
| `nightly.yml` (e2e-full, devices-full, state-coverage incl. the P12 step, lighthouse-tournaments, flags-off) | *stage B* | not run in stage A |
| `post-deploy-dev.yml` for the final deployment (`@smoke`, incl. `arena.spec.ts`, `join-invite.spec.ts`, `admin/access.spec.ts`, `admin/tournaments.spec.ts`) | *stage B* | — |
| Quarantine (`apps/web/e2e/quarantine.json`) | no P12 entry | — |

Stage A's local equivalent of ci.yml + nightly.yml is `build/phase12/RUN-REGRESSION.md` (`regress.sh` suites plus the QA
additions of its §7); the whole-suite results are in the REGRESSION step's hand-back.

## 2. Owner test script (§1.3)

Stage A walked rows 1-12 locally with Playwright on Desktop Chrome (1440 × 900) and an emulated Pixel 7 (INTEGRATE-FULL;
screenshots `build/phase12/review/owner-script/`, 82 files, outside the repo; copied into `docs/qa/phase-12/` in stage B
with the dev-site walk).

| # | Row | Stage A (local) | Stage B (dev site, ego-browser, real devices) |
|---|---|---|---|
| 1 | Admin dashboard (six tiles, activity, health); member gets "You need admin access" | pass (desktop and phone) | *stage B* |
| 2 | Positions: FEN check, save → public blurb, New Position, archive | pass (desktop) | *stage B* |
| 3 | Legends: bio, portrait (grayscale preview, R2), public page | pass (desktop, Paul Morphy: Tal is not public locally) | *stage B* |
| 4 | Create tournament (4 errors, created, Open Lobby) | pass (desktop and phone) | *stage B* |
| 5 | Invite and lobby (copied, invited by, JUST JOINED ≤ 2 s, T−5 toast, Start Now) | pass (desktop and phone) | *stage B* |
| 6 | Arena (lobby → arena, Find Match, match card, strip, game over card) | pass (desktop and phone) | *stage B* |
| 7 | Watcher (late entry line, top board ≤ 1 s, standings without reload) | pass (desktop and phone; lag 937-945 ms) | *stage B* |
| 8 | Results (End Now → results, podium, your result, review, milestone) | pass (desktop and phone) | *stage B* |
| 9 | Phones and zoom (list, live arena, segments, board on screen) | pass (emulated) | *stage B* (real iPhone and Android) |
| 10 | Edges (paywalled → checkout → joined; signed out → sign in; full; bad code) | pass (desktop and phone) | *stage B* |
| 11 | Cost (0 tournament requests while searching; ≤ 6 statements per game) | pass (local `pg_stat_statements`) | *stage B* (Vercel logs, Neon dev `pg_stat_statements`) |
| 12 | Socket restart during a live arena (search resumes, standings and clock intact) | pass (local SIGTERM + new process) | *stage B* (`deploy-oci.yml` redeploy) |
| 13 | Close out (pages closed, this record) | this record | *stage B* |

## 3. Devices, browsers and zoom

| Check | Stage A | Stage B |
|---|---|---|
| Device × zoom (`e2e/devices/layout/tournaments.spec.ts`, PR tier: desktop-1440@100, desktop-1280@125, iphone@100, ipad-portrait@100) | INTEGRATE-3 / E2 runs; the whole PR tier and the 40-project nightly tier are the REGRESSION step's | *stage B* (nightly devices-full) |
| Visual baselines (`e2e/devices/layout/p12.visual.spec.ts`, 7 screens × desktop-1440@100 and iphone@100 × light and dark = 28 images) | written in the official Playwright image (v1.58.2-noble) and compared again: see §10 | — |
| Chrome desktop at 80/110/125/150 %; real iPhone (Safari) and Android (Chrome); VoiceOver smoke on the arena | emulated sizes only | *stage B* (record device models and OS versions here) |

## 4. Design-state coverage (§12.3, CTe X8)

`scripts/qa/state-coverage.ts --only-phase 12 --phase 12` (listing of both configs, 2026-12-18): **Real 75 · demo 25 · demo
without a reason 0 · missing 0 · ignored 104** (stage A's first count, 2026-12-04, was Real 48 · demo 52; the review rounds
moved 27 states onto rows in Postgres). The 104 ignored are the `V4TournamentGame` / `V4TournamentGameOver` values that
are P2's game machine (the tournament boards draw P2's game screen; the same precedent as P3's `V3GameOverLegend`); the
tournament values (`tournament`, `over_tournament`) and the endings an arena game reached (`over_resign_win`,
`over_agreement`, `over_threefold`, `over_aborted`) are tagged with real rows. Demo-only states carry their reasons in
`docs/qa/design-states.overrides.json`. Stage B: the same command with `--from-json` over the nightly run's results and
`--require-run`.

## 5. Performance

| Check | Stage A | Stage B |
|---|---|---|
| Bundle budgets (`/tournaments` ≤ 200 + 25 kB, `/t/[slug]` ≤ 200 + 45 kB, join and results ≤ 200 + 20 kB) | rows in `apps/web/scripts/check-bundle-budgets.mjs`; measured by the REGRESSION step's verify build | CI `verify` |
| EXPLAIN gate (`apps/web/scripts/explain-hot-queries.ts`, 21 P12 statements, the M12 indexes) | rc 0 on `replay` and on `p12perf` | CI integration job |
| Query plans `perf/explain/phase-12.md` (200 arenas × 256 players) | captured on `p12perf`: no Seq Scan on `tournament_participants` or `games`; standings top 50 executes in 0.55 ms (< 1 ms) | re-capture on the dev branch's perf data |
| k6 `tournament.ts` (64 players; then `PROFILE=256`) and `tournament-join-race.ts` | written and compiled (`node esbuild.config.mjs`); not run (dev-only by the plan) | *stage B* (`perf/results/p12-*.json`, `perf/README.md` "Phase 12") |
| Lighthouse CI (mobile) on `/tournaments` and the seed's live arena: Performance ≥ 85, CLS ≤ 0.02 | `apps/web/lighthouserc.tournaments.cjs` + nightly job written; not run | *stage B* (nightly `lighthouse-tournaments`) |
| Row 11 cost | 0 API requests while searching; 3 tournament-mechanism statements per game locally | Neon dev `pg_stat_statements` delta |

## 6. Telemetry

Asserted through the PostHog sink with real rows (`arena.spec.ts`, `arena-fire.spec.ts`, `join-invite.spec.ts`,
`list.spec.ts`, `lobby.spec.ts`, `exclusivity.spec.ts`): `tournament_joined { via: "invite" }` ×4 and
`tournament_finished { rank, of }` ×4 (server, per player), `arena_find_match_clicked` (from the arena and from the game
over card), `arena_paired`, `arena_search_ended { reason: "moved" }`, `tournament_game_finished { points_awarded: 4,
fire: true }`, `tournaments_viewed`, `tournament_selected`, `tournament_cta_clicked`, `tournament_invite_opened`,
`tournament_left`; every event schema-valid and free of the tournament's name (the fixture's audit). Stage B: the PostHog
live view shows the §10.1 events with `app_env = dev`.

## 7. Defects found by the QA package and their regression tests

| Slug | Defect | Fix | Regression test (failing first) |
|---|---|---|---|
| `arena-telemetry-missing` | The tournament screens sent 3 of the 22 §10.1 client events (only `tournament_invite_copied` from the admin table and the game-over card's two). The list, join, lobby, arena and results sent nothing. | `features/tournaments/telemetry.ts` (`trackTournament`, `useTournamentView`) wired into the list, aside, join, lobby, arena, top board and results; the arena store keeps the search's `since` through the pairing for `arena_paired.wait_ms`; the invite field reports a copy only when it succeeded | `features/tournaments/telemetry.test.ts`, `arenaStore.test.ts` (since kept), the telemetry assertions of the specs in §6 |
| `standings-rank-index` | TOU-6 joined the tournament CTE, so the rank window sorted every participant instead of reading `tournament_participants_rank_idx` (the EXPLAIN gate failed) | `packages/domain/src/tournaments/standings.ts`: the tournament id as a scalar sub-select | `explain-hot-queries.ts` "P12 TOU-6 standings top 50" (`uses` the rank index) |
| `watch-races-cancel` | A lobby opened just as the arena was cancelled stayed on the dead lobby: the socket answered the watch `not_found` and nothing reacted | `useTournamentRoom.ts` refetches the snapshot on `not_found`; `TournamentRoomScreen.tsx` follows a cancelled or finished snapshot like the page's status router | `useTournamentRoom.test.ts` (2 cases); `lobby.spec.ts` "while the lobby is loading" |
| `resync-drops-new-arena` | A socket re-sync whose INT-9 read (served from the Data Cache) began before an admin's new arena reached the socket through WS-7 dropped that arena | `apps/web-socket/src/tournaments/TournamentRuntime.ts`: a full sync drops only arenas not touched since its read began | `test/tournaments/TournamentScheduler.test.ts` "a re-sync whose INT-9 read began before a WS-7 push…" |

The INTEGRATE-FULL defects (owner walk) are listed in its hand-back with their tests; they are not repeated here.

### 7.1 Defects found by the review rounds (FIX-1, FIX-2, FIX-3) and their regression tests

Each was reproduced first (a failing test, or a request against the local stack) and fixed at the cause; the full
verdict tables are in the build hand-backs `fix-1.md`, `fix-2.md` and `fix-3.md` (outside the repo). The test named is
the one that fails without the fix (FIX-3 proved it by removing each fix and re-running the test).

| Round | Defect | Regression test (failing first) |
|---|---|---|
| FIX-1 | legacy `/api/tournament/*` routes acted on v3 arena rows (invite-only listed and joinable without the code, cap and finalize bypassed) | `test/api/tournaments-legacy.int.test.ts`, `lib/services/tournament/legacy-guard.test.ts` |
| FIX-1 | the v3 APIs answered with `tournaments-v3` off | `test/api/tournaments-legacy.int.test.ts` (2 flag-off cases), the `route()` `envGate` unit test; later `e2e/specs/tournaments/flags-off.spec.ts` (FIX-2) |
| FIX-1 | the backstop stopped on one failing finalize; a 256-player non-ASCII FinalStandingsV1 exceeded its cap; `joinOrder` SMALLINT overflow (M12j) | `lib/cron/tasks/tournaments` and `packages/db` json unit tests; `internal-tournaments.int` |
| FIX-1 | admins suspending each other at once could both succeed (last-admin rule) | `test/api/admin.contract.int.test.ts` (suspension lock) |
| FIX-1 | admin forms lost edits on reload or in-app navigation | `features/admin/useLeaveGuard.test.ts`, `e2e/specs/admin/*.spec.ts` |
| FIX-2 | a deleted member stayed on finished results (frozen document and name snapshot) | `test/api/tournament-account-deletion.int.test.ts` (finished, cancelled, renamed) |
| FIX-2 | the legacy GET leaked the account name; `%` matched every row | `test/api/tournaments-legacy.int.test.ts` (person rule, escape) |
| FIX-2 | invite-only results were indexable | `e2e/specs/tournaments/join-invite.spec.ts` (robots, added by FIX-3) |
| FIX-2 | an outside `autojoin=1` link joined the member | `features/tournaments/autojoin.test.ts`; `join-invite.spec.ts` (negative case, added by FIX-3) |
| FIX-2 | the deletion left arenas' `participantCount` high; a host-less arena's creator could delete their account | `tournament-account-deletion.int` (lobby counter, host-less) |
| FIX-2 | a sent T−5 reminder was deleted on leave | `tournaments.contract.int` "leave: 204 in the lobby…" |
| FIX-2 | the review-text persona reset left the day's cap spent (P7) | `packages/db/test/p07-personas.int.test.ts` |
| FIX-3 | an arena finalized while an INT-10 batch was in flight left a played game unscored | `apps/web-socket/test/tournaments/TournamentScheduler.test.ts`, `test/api/internal-tournaments.int.test.ts` |
| FIX-3 | an account deletion overlapping the arena's finalize kept the name in the frozen results | `tournament-account-deletion.int` "deletion vs finalize" (2 cases) |
| FIX-3 | invite codes reached PostHog and Sentry (URL, referrer, breadcrumbs) | `lib/analytics/share-redaction.test.ts`, `lib/sentry/scrub` cases, `lib/auth/route-classes/p12.test.ts` (no Referer) |
| FIX-3 | B7 froze the account name instead of the shown name | `scripts/backfill/tournaments.int.test.ts` |
| FIX-3 | a public arena made invite-only kept its code; no way to revoke a link | `test/api/admin-tournaments.int.test.ts`, admin `tournaments.spec.ts` |
| FIX-3 | ADM-15 rename's purge, the 0-game podium rule and the host-less blocker had no test that could fail | `tournament-account-deletion.int` (route-level rename), `internal-tournaments.int` (0-game podium) |
| FIX-3 | a rate-limited Find Match stayed enabled | `features/tournaments/components/PairingCard.test.ts`, `e2e/specs/tournaments/keyboard.spec.ts` |
| FIX-3 | a live-joined player was sorted against stale lobby seeds | `features/tournaments/useTournamentRoom.test.ts` |
| FIX-3 | "The coach flagged 0 moments" with nothing reviewed | `packages/domain/src/tournaments/standings.test.ts`, `features/tournaments/copy.test.ts` |
| FIX-3 | the tournament game-over CTAs hidden on iPhone Safari; iPad portrait strip and label; admin on phones, dark admin, menu focus, top board at 150 % | `e2e/specs/tournaments/game-strip.spec.ts`, `e2e/specs/admin/{layout,tournaments}.spec.ts`, devices `e2e/devices/layout/tournaments.spec.ts` |

Substitutions for the §12.4 P10 e2e rows ("Deleted player" in finished standings; the podium milestone on the profile)
and for the §9.7 k6 duplicate check are recorded in `docs/decisions.md` D-P12-32 and D-P12-33.

## 8. Error window (§12.7 item 6)

*stage B*: `scripts/qa/error-window.ts --since <deploy time>` for at least 24 h after the last dev deploy; the Vercel logs
show no 5xx and no tournament request while searching.

## 9. Owner actions before sign-off

- Provision the dedicated admin login: `E2E_ADMIN_EMAIL` in `apps/web/.env.test` and the CI secrets, then
  `npx tsx e2e/scripts/provision-test-users.ts --admin` against the dev database (it refuses `APP_ENV=production`).
- How an owner account becomes admin: one reviewed `UPDATE users SET role = 'ADMIN' WHERE "referenceId" = '<ref>'` on
  the target database, then sign out and in.
- `TOURNAMENT_INVITE_SECRET` per environment; `NEXT_PUBLIC_MEDIA_URL` set for the dev builds; the PostHog flags
  `tournaments-v3` and `admin-v3`; M12 and the P12 role files on the Neon dev branch (see the INTEGRATE hand-backs).
- k6 users for stage B: `MEMBER_USER_EMAILS` (72 active members) and `ADMIN_USER_EMAILS` on the Clerk development
  instance.
- Owner questions (plan §14): O12-1 … O12-14 were built on the plan's recommended defaults (orchestrator, stage A; the
  plan's header records it). Still the owner's: **O12-15** (raise the arena cap to 256 after the §9.7 run on the dev
  box) and **O12-16** (which legend portraits are licensed). Also to accept: the deviations D-P12-15 … D-P12-29 in
  `docs/decisions.md` (migration M12j, the public-read flag boundary, the podium-needs-a-game rule) and D-P12-30 … D-P12-34
  (the rollback rule after B7, the flags-off legacy differences, the e2e and k6 substitutions, the socket int stub).

### §14.4 document edits (filed for the plan documents' owners)

Made in this branch: `docs/plan/allocation.md` (B4 exception, `admin-v3`, M12 list, the new socket events and room) and
`docs/plan/03-api-design.md` (pointers to TOU/ADM/INT). Filed, not edited here (each is a one- or two-line change in
another phase's plan; the code already follows the P12 side):
- `02-data-model.md` §5.9, §3.21: `joinOrder` (INTEGER since M12j), `joinSeq`, `startDelays`; the rank index on
  `joinOrder`; the per-game tournament columns in M12, not M2.
- `phase-02.md` §6.6.4, §6.7, §7.4.6, Caddyfile: one `gp` UPDATE per row at finish; `g` returns the player ids; the
  internal tournament routes in the Caddyfile.
- `phase-09.md` §2.2 and the finish clause: "Watch another game" is P2's; P9's rating columns in the same `gp` SET;
  `queue:join` ends arena searches (D12-16).
- `phase-10.md` §4.10, §8.9: the tournament rows lit by `tournaments-v3`; `TOURNAMENT_PODIUM` implemented by P12 (with
  the one-game rule, D-P12-22); the deletion's P12 statements (D-P12-23, D-P12-29).
- `phase-03.md`, `phase-05.md`, `phase-07.md`: the result-card slot tables (the tournament card reuses the coach and bank
  lines).
- `phase-13.md`: the migration set is M12, M12v and M12j, without the conditional `audit_logs`.

## 10. Stage A command log

See `build/phase12/handbacks/handback-QA.md` §3 (commands, data, results) and `build/phase12/RUN-REGRESSION.md` §7.
