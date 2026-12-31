# Rollback runbook

Phase 11 plan §14.3. Each section says what to do, how long it takes to reach users, and how to check it worked.
WP-C adds §"Auth"; the maintenance switch has its own runbook (`maintenance.md`, WP-F).

## Service worker

The v3 worker (`NEXT_PUBLIC_PWA_V3=on`) caches the offline shell, the member's own pages (`rc-pages:u:<ref>`), public
marketing pages (`rc-public`) and static files. If a worker build misbehaves (pages stuck on an old build, a cache
serving something it should not, installs failing), take it off every device with the **kill-switch build**:

1. **Deploy the kill build.** Set `SW_KILL_SWITCH=1` in the Vercel project's environment for the affected environment
   and redeploy the current commit (no code change). That build compiles `worker-kill/index.ts` instead of
   `worker/index.ts` and registers no route and no precache (`config/pwa/p11.mjs`).
2. **What browsers do.** `/sw.js` and the worker's imported scripts (`worker-*.js`, `fallback-*.js`, `workbox-*.js`)
   are served with `Cache-Control: public, max-age=0, must-revalidate`, so each browser fetches the new `/sw.js` on its
   next navigation. The kill worker installs, takes over at once (`skipWaiting`), deletes **every** Cache Storage cache,
   unregisters itself and reloads the tabs the old worker controlled (once). A page that registers it afresh is not
   controlled by it and is never reloaded by it, so there is no reload loop; it simply installs and removes itself.
   Time to effect: the next navigation of each client.
3. **Check it worked** (any browser that had the app open): DevTools → Application → Service workers shows none for
   the origin, and Cache Storage is empty. Automated: `e2e/specs/system/sw-kill.spec.ts` (`--project=sw-on`; with
   `SW_KILL_ARTIFACTS=<dir>` holding the kill build's `sw.js` and `worker-*.js` it serves the real build output).
4. **Fix forward.** Fix the worker, remove `SW_KILL_SWITCH` (or set it to anything but `1`) and deploy. The pages
   register `/sw.js` again on their next load and install the fixed worker; the precache downloads once (≈ 0.3 MB).
5. **Turning the v3 worker off entirely** is a different lever: `NEXT_PUBLIC_PWA_V3=off` and redeploy builds today's
   worker (static assets only, no offline page). Today's worker skips waiting by itself, so it replaces the v3 worker
   on each browser's next navigation, but it does not delete the v3 caches (`rc-pages:u:*`, `rc-public`, the
   precache): they sit unused until the member signs out (sign-out deletes the runtime caches) or the browser evicts
   them. When they must go at once, deploy the kill build first (steps 1–3), then the switch-off build.

Notes:

- The kill build must stay deployed long enough for returning users to visit once (a week covers most members).
  Keeping it longer only costs one tiny install per page load.
- IndexedDB `rc-offline` (offline snapshots) and `rc-outbox` (unsent training attempts) are not Cache Storage: the
  kill worker leaves them, so no graded attempt is lost. Sign-out still clears them per member.
- Never put `SW_KILL_SWITCH` on a build that should keep offline support: it removes the offline page and every cache.

## Launch rollback ladder (R0–R4)

Phase 13 plan D12, §8.10, §8.12. Appended by P13; the sections above are P11's and unchanged. The window steps referred
to are `launch.md` §7. Every destructive step is preceded by the line the owner types; the commands are the launch shell's
(`launch.md` §1), run from the repository root. Never `prisma db push`; never `prisma migrate dev` against anything but a
throwaway local database.

**Point of no return (OD-11):** the first real charge on the new stack that is not the refunded test charge of window
step 18, or T+72 h, whichever comes first. Before it, R1 (back to the old stack) is possible and was rehearsed to take
≤ 15 minutes; after it, only R2, R2b, R3 and R4 remain (forward fixes and in-stack rollbacks).

| Level | Trigger (any one) | Time | Data consequence |
|---|---|---|---|
| R0 abort | before window step 14: a failed check that cannot be fixed inside the 90-minute budget | ≤ 2 min (local drill 3.0 s) | none |
| R1 back to the old stack | after step 14, before the point of no return: sign-in broken > 10 min; checkout broken > 30 min; 5xx > 5 % for 10 min that R2 cannot fix; a data-integrity error; socket down > 15 min | ≤ 15 min | writes on the new stack after T+55 are lost to the old site |
| R2 web rollback | any time: a bad web deploy | ≤ 1 min | none |
| R2b emergency service worker | any time: a broken service worker keeps serving a bad shell | ≤ 10 min + each browser's next visit | none (caches only) |
| R3 OCI rollback | any time: a bad socket or worker image | ≤ 4 min | none |
| R4 data restore | any time, owner confirms: data corruption | 30–60 min (local drill 36.7 s) | everything after the restore point is replayed from the payment provider (billing) or lost (games) |

### R0 abort (before window step 14)

1. Old Vercel project → Firewall: disable **freeze-api** and **freeze-pages**. Type first:
   `I am unfreezing the old site: disabling the firewall rules freeze-api and freeze-pages on the old Vercel project`
2. Status page: "postponed". `notice:clear` is not needed (production never served the domain).
3. Record it: `pnpm --filter web exec tsx scripts/launch/audit-note.ts --action launch.window_aborted --apply --i-am-in-the-window`
   (only once `audit_logs` exists on production, i.e. after window step 7; otherwise in the window notes).
4. Leave `production` as it is (it is not public). Before the next attempt, empty it from the `prelaunch-empty` snapshot.
   Type first:
   `I am restoring the Neon branch production of project replay-chess from the snapshot prelaunch-empty, and everything restored into it is discarded`

   Neon console → `production` → Snapshots → `prelaunch-empty` → Restore. Then
   `pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --read launch/sql/target-check.sql --i-am-in-the-window`
   must end in `target_ok | t` again.

The old database was never written to after the freeze, so nothing is lost.

### R1 back to the old stack (after step 14, before the point of no return)

Type first:
`I am rolling back to the old stack: the domains go back to the old Vercel project and ws-chess back to 44.222.7.147`

1. Maintenance on the new app: `pnpm --filter web notice:set --target production --mode active --minutes 60 --message "<text>" --via ssh`.
2. Old Vercel account: add `www.playchess.tech` and `playchess.tech` back to the old project and verify with its `_vercel`
   token (drilled as D-web-move).
3. DNS and the old socket:
   `OPS_APPLY=1 pnpm tsx scripts/ops/dns.ts set ws-chess A 44.222.7.147 --ttl 60 --apply` (typed:
   `apply 1 dns change to playchess.tech`), then start the old socket process on the AWS box again (stopped at step 17).
4. Old Vercel project → Firewall: disable the two freeze rules.
5. Clerk: nothing to re-point (Path T: same instance); delete the new webhook endpoint
   `https://www.playchess.tech/api/webhook/clerk` only if the old site has its own.
6. Payment provider: no change of path; redeliver the events since T+40 to the old site (`launch.md` §13 for the current
   provider).
7. Status page note; PostHog annotation "Rollback R1" (`pnpm --filter web launch:annotate --text "Rollback R1" --apply`); audit row
   `pnpm --filter web exec tsx scripts/launch/audit-note.ts --action launch.rollback --meta level=r1 --apply --i-am-in-the-window`.

Lost to the old site: sign-ups made on the new stack (they can sign in again; the old `user/sync` creates their row),
games played there, subscriptions bought there (re-applied from the provider by step 6). The new `production` branch is
kept for analysis.

### R2 web rollback (any time)

Vercel `replay-chess` → Deployments → the previous production deployment → **Instant Rollback** (Pro: any earlier one).
Every production deployment is at or after the launch SHA (D22), so every one of them knows every enum value. No typed
line: it changes no data. Check `curl -sS https://www.playchess.tech/api/health` (`buildId` = the chosen SHA).

### R2b emergency service worker (any time)

The kill-switch build of the section "Service worker" above (`SW_KILL_SWITCH=1`, drilled as D-sw), then the fixed normal
build.

### R3 OCI rollback (any time)

`deploy-oci.yml` → `workflow_dispatch` with `environment: production`, `image_tag: <previous tag>`, `targets` = the broken
box(es), `start: true`. Journals keep live games: the journal format version makes an older image skip newer files and
restore from the database (drilled as D-oci). Never during a live arena: roll forward or cancel the arena
(`node scripts/ops/oci-live-tournaments.mjs https://www.playchess.tech` exits 3 while one is live). Details:
`socket-restart.md` "Rollback", `worker-down.md` §5.

### R4 data restore (any time, owner confirms)

`restore-from-backup.md` §5: Neon instant restore of `production` to a timestamp inside the 7-day history (preferred), or
the `postlaunch-ready` snapshot (launch day only), or the latest R2 dump into a new branch. Maintenance on first; a
`pre-restore-<ts>` branch of the current state first. Each option has its typed line in that runbook. Afterwards:

```bash
pnpm --filter web exec tsx scripts/launch/verify-counts.ts --stage upgraded --label r4-<ts> --no-audit --i-am-in-the-window   # when restoring launch-day data
pnpm tsx scripts/db/check-grants.ts --url-env PROD_DIRECT_URL --i-am-in-the-window
pnpm --filter web exec tsx scripts/launch/seed-recurring.ts --apply --i-am-in-the-window      # the recurring rows may be gone
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --only reconcile-billing --apply --i-am-in-the-window
```

The local rollback drill (`launch/reports/rollback-drill-local.json`, synthetic data) ran exactly this sequence: 25
`game_players` and 5 `linked_accounts` rows deleted on purpose, `verify-counts --stage upgraded` failed (exit 1) on the two
checks it should, the `postlaunch-ready` copy restored, verify, `check-grants`, worker redeploy and `seed-recurring`:
36.7 s in total.

### Phase 12 flags after B7 (one-way; D-P12-30)

`tournaments-v3` and `admin-v3` are in the `full` production rollout. They are not a rollback lever for tournaments:

- From window step 9's backfill B7 every legacy tournament has a slug and arena rows, and the legacy pages treat a slugged
  row as read-only (`409 arena_managed`). Turning `tournaments-v3` off in PostHog afterwards does **not** restore the
  legacy tournament pages for those rows; and with the launch switch on, the full variant's rollout tombstones the legacy
  `/api/tournament/*` routes (410 `gone`) in production whatever the flag says (`lib/launch/legacy-tombstones.ts`).
- A bad arena: cancel it in the admin console (ADM-8e, `POST /api/admin/tournaments/<slug>/cancel`), or finalize it; a
  socket problem: `TOURNAMENT_ENGINE=off` in `WS_ENV_FILE` and an R3 redeploy (arenas stop pairing; the pages stay up).
- `admin-v3` off only hides the admin console (every `/api/admin/**` route also checks the database role).
- R1 is unaffected: B7 wrote only the new `production` branch; the old database still holds the legacy tournaments as
  they were at the freeze.
- R2 (web rollback) and R4 (data restore) keep the M12 columns: every production deployment is at or after the launch SHA
  and reads them; a restore to a point before step 9 means re-running B7 (`backfill-all.ts --only tournaments`).

### After any rung

An incident note (`incident.md`), the PostHog annotation "Rollback R<n>", and a regression test for the cause before the
fix is released.
