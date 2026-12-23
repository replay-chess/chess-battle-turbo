# Restore from backup runbook

Phase 13 plan D9, §7.6, §8.6, §8.10 (rollback rung R4), §10.2, §15 item 8. How the nightly backup works, how to check it,
how to run the restore drill (quarterly, and once after the first production night), and how to restore production data
from a backup when something has gone badly wrong.

Every destructive step below is preceded by the line the owner types to confirm it. Never run a step from this runbook
against a database you have not named out loud first. Never `prisma db push`, never `prisma migrate dev` against
anything but a throwaway local database (CLAUDE.md).

## 1. What exists

| What | Where | Kept |
|---|---|---|
| Neon history (point-in-time restore) | the `production` branch of project `replay-chess` (Launch plan, 7-day history, D16) | 7 days |
| Nightly copy | R2 bucket `replay-backups`, `neon/production/daily/<YYYY-MM-DD>.dump.age` (21:00 UTC) | 14 days |
| Weekly copy | `neon/production/weekly/<YYYY>-W<ww>.dump.age` (Sundays, ISO week, a server-side copy of that day's object) | 28 days |
| Manual copies | `neon/<prefix>/daily/<YYYY-MM-DD>-manual-<HHMMSS>.dump.age` (`seed-recurring.ts --backup-now`) | 14 days |
| Dev copies (manual only) | bucket `replay-backups-dev`, prefix `neon/dev/` | 14 days |

- Each object is `pg_dump --format=custom --compress=6 --no-owner --no-privileges --schema=public` of the whole database,
  run by the analysis worker's `BACKUP` job as role `replay_backup` (read-only), encrypted with age to the public key in
  `BACKUP_AGE_RECIPIENT`. The private key is offline: the owner's password manager, entry "Replay backups age key". The
  worker cannot read its own backups.
- Object metadata: `sha256` (of the encrypted object), `plain-bytes`, `cipher-bytes`, `toc-entries`, `table-count`,
  `schema-head` (newest applied migration), `pg-dump-version`, `job-id`, `created-at`.
- Every run writes an `audit_logs` row (category `SYSTEM`, actor `WORKER`): `backup.completed` (meta `key`, `plainBytes`,
  `cipherBytes`, `sha256`, `tocEntries`, `schemaHead`, `durationMs`, `backupsTotalBytes`, `suspectShrink`, …) or
  `backup.failed` (meta `stage`, `attempt`, `retriesLeft`, `terminal`). The admin feed shows them as "Nightly backup OK
  · 18.2 MB · 41 s" / "Nightly backup failed · retry 2 of 3" (adapter `apps/web/lib/launch/p12/activity.ts`, once
  Phase 12's feed is merged).
- Bucket lock on `replay-backups` (owner setting): `daily/` 14 days, `weekly/` 28 days. Nothing can delete or overwrite a
  copy earlier, not even the worker's own token. R2 lifecycle rules delete after the same periods; the job's own
  retention is a backstop and never deletes anything when the newest dump is under 70 % of the previous one
  (`suspectShrink`).
- Extensions are not in the dump (`--schema=public`): a fresh database gets them from
  `packages/db/sql/production/extensions.sql` (only `pg_stat_statements` today, which a restore does not need).

## 2. Is last night's backup there?

1. Sentry: the cron monitor `worker-backup` shows an `ok` check-in after 21:00 UTC. A missed or `error` check-in pages.
2. Sentry messages from the daily cron (`opsFreshness`, 04:00 UTC, `OPS_FRESHNESS=on` in production):
   `ops.backup_stale` (newest `backup.completed` older than 26 h), `ops.backup_shrunk` (under 70 % of the previous
   size), `ops.backup_storage_high` (over 4 GB under the prefix), `ops.scheduler_gap` (no future `BACKUP` or
   `HOUSEKEEPING` row).
3. The database (read-only, any role that reads `audit_logs`):

   ```sql
   SELECT at, meta->>'key' AS key, (meta->>'plainBytes')::bigint AS bytes, meta->>'suspectShrink' AS shrunk
   FROM audit_logs WHERE category = 'SYSTEM' AND action IN ('backup.completed', 'backup.failed')
   ORDER BY at DESC LIMIT 5;
   SELECT kind, status, "runAt", attempts, "lastError" FROM jobs WHERE kind = 'BACKUP' ORDER BY id DESC LIMIT 3;
   ```

4. The bucket: Cloudflare dashboard → R2 → `replay-backups` → `neon/production/daily/`.

| Finding | Do |
|---|---|
| `BACKUP` row `QUEUED` with `attempts` 1-3 and `lastError` `internal: backup <stage>: …` | it retries every 15 minutes (4 attempts). Read the stage: `catalogue` / `dump` (database reachable? `BACKUP_DATABASE_URL` is the DIRECT host, role `replay_backup`), `toc` (a table without data: a new table without `replay_backup` grants? run `packages/db/scripts/roles/replay_backup.sql` again), `upload` / `copy` (R2 token, bucket name, `R2_BACKUP_ENDPOINT`) |
| `BACKUP` row `FAILED` | fix the cause, then run a manual backup (§3); tomorrow's row exists anyway (every attempt plans it) |
| no future `BACKUP` row | the worker plans none while `BACKUP_ENABLED` is not `true` in `WORKER_ENV_FILE`; otherwise run §3 (it seeds the next row too) |
| `suspectShrink: true` | nothing was deleted. Compare table counts with yesterday (a bulk delete? a broken migration?) before anything else; the older copies stay until the cause is understood |

## 3. Run a backup now

From the owner's launch shell (repo checkout, `PROD_DIRECT_URL` = the production DIRECT URL as the branch owner,
`INTERNAL_API_SECRET` = the web ring with the `webwk` key, `ANALYSIS_WORKER_URL=https://ws-chess.playchess.tech`,
`LAUNCH_ALLOWED_HOSTS` = the production direct host and `ws-chess.playchess.tech`):

```bash
pnpm --filter web exec tsx scripts/launch/seed-recurring.ts --backup-now                      # dry run: the rows
pnpm --filter web exec tsx scripts/launch/seed-recurring.ts --backup-now --apply --i-am-in-the-window
```

It inserts today's (or tomorrow's) 21:00 `HOUSEKEEPING` and `BACKUP` rows if missing, plus `backup:manual:<ts>` due now,
and sends one signed kick. The manual object appears under `daily/<date>-manual-<HHMMSS>.dump.age` within a minute or
two (about 50 MB of data). On dev (`BACKUP_ENABLED=false`) the same command writes to `replay-backups-dev/neon/dev/`.

## 4. The restore drill

Quarterly (the `ops-weekly.yml` issue on the first Monday of January, April, July and October) and once in hypercare
after the first production night (go/no-go item: `launch/reports/restore-drill-<date>.json`).

Prerequisites on the owner's laptop: the repo at the release tag, `pnpm install`, PostgreSQL 17 client tools
(`brew install postgresql@17`; `pg_restore --version` says 17), the age private key saved to `~/.age/replay-backups.key`
with `chmod 600` (and deleted again at the end), an encrypted working directory `~/replay-launch/` (the decrypted dump
holds PII; plan §11.4).

1. Download the object (Cloudflare dashboard → R2 → `replay-backups` → the newest `daily/` object → Download) to
   `~/replay-launch/`. Note its `sha256` and `created-at` metadata (or the `sha256` and `createdAt` of its
   `backup.completed` row). `created-at` is the dump's UTC time; the drill needs it (step 3, `--dumped-at`).
2. Create the drill branch. Neon console → project `replay-chess` → Branches → New branch: name `drill-<YYYY-MM-DD>`,
   parent `production`, "Current point in time"; then create a database `drill` on it (Neon console → the branch →
   Databases → New) and copy its DIRECT connection string (role: the branch owner) into `DRILL_DIRECT_URL` in the
   launch shell. The branch holds production PII: never share its URL, delete it today (step 6).

   Type before step 3:
   `I am restoring backup <YYYY-MM-DD> into the drill branch drill-<YYYY-MM-DD>, which is not production`

3. Run the drill (`PROD_DIRECT_URL` = production, read-only here apart from the one audit row;
   `LAUNCH_ALLOWED_HOSTS` = both hosts, comma-separated):

   ```bash
   scripts/ops/restore-drill.sh --in ~/replay-launch/<YYYY-MM-DD>.dump.age --identity ~/.age/replay-backups.key \
     --sha256 <hex> --dumped-at <created-at> --report-dir launch/reports --i-am-in-the-window   # dry run: decrypt + TOC
   scripts/ops/restore-drill.sh --in ~/replay-launch/<YYYY-MM-DD>.dump.age --identity ~/.age/replay-backups.key \
     --sha256 <hex> --dumped-at <created-at> --report-dir launch/reports --i-am-in-the-window --apply
   ```

   The dry run must print `taken <created-at>`. Without `--dumped-at` the script reads the time from the archive's
   TOC with `TZ=UTC` (the worker's pg_dump runs in UTC); when pg_restore still prints another zone it warns on the dry
   run and refuses `--apply` (exit 1): this laptop's zone is not UTC, and a time read in the wrong zone would quietly
   turn the "rows that existed at the dump" check into a list (verify-1 re-run CD-1).

   The script refuses a target whose database name does not start with `drill`, the source database itself, and any
   host not listed exactly in `LAUNCH_ALLOWED_HOSTS`; for a non-loopback target it asks for the confirmation line again
   ("I am restoring backup <date> into <host>/<db>, which is not production"). It decrypts into a private temp dir
   (removed on exit), checks the TOC, runs `pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error`
   into the drill database, then `apps/web/scripts/launch/verify-counts.ts --mode drill` against production (report
   `launch/reports/restore-drill-<date>.json`) and writes the `backup.restore_drill` audit row ("Restore drill passed ·
   52 tables match"). Exit 0 passed, 1 failed, 2 refused, 3 a P13 script is missing.
4. Read the report. Two different checks decide it:
   - Integrity (`dumpRows`): every restored table holds exactly the rows of the archive (the script counts them from
     `pg_restore --data-only`). Any `dump_rows:<table>` failure means the backup or the restore is broken.
   - The report's `dumpedAt` equals the `created-at` you passed (never `null`).
   - Against production, which kept running (and pruning) after the 21:00 UTC dump: catalogue tables (`openings`,
     `legends`, `chess_positions`) must be equal; every other table is checked one-sided on the rows that existed at
     the dump (by id, creation time or day, `growing.basis`): the drill may hold rows production deleted since (the
     14-day jobs prune runs at the same minute as the backup), but may not miss more than 1 %. Rolling tables
     (rate-limit windows and buckets, idempotency keys, webhook receipts, per-day counters) are listed only.
5. Commit `launch/reports/restore-drill-<date>.json` (counts only, no row values) with the hypercare notes.
6. Delete the drill branch.

   Type before deleting:
   `I am deleting the Neon branch drill-<YYYY-MM-DD> of project replay-chess, which is not production`

   Neon console → Branches → `drill-<YYYY-MM-DD>` → Delete. Then `rm -P ~/replay-launch/<YYYY-MM-DD>.dump.age`
   and `rm -P ~/.age/replay-backups.key`.

Locally (stage A, no Neon): `scripts/ops/restore-drill.int.test.ts` runs the same script against the throwaway
`rc-p13-dev-pg` (a `drill_…` database, real rows), with `LAUNCH_PSQL` as the `docker exec` wrapper for `pg_restore`.

## 5. Restoring production data (rollback rung R4)

Only for data corruption or loss that the application cannot repair (a bad migration, a destructive bug, a mistaken
manual statement). Everything written after the restore point is lost unless it is replayed: billing state comes back
from the payment provider through the reconcile (see "Provider specifics" below), games and reviews after the point do
not. Decide the restore point first, from the audit rows and Sentry.

Before anything: maintenance on (`docs/runbooks/maintenance.md`, `notice:set` then the maintenance switch), so nobody
writes into the database you are about to replace. Take a fresh snapshot of the current state too (a Neon branch
`pre-restore-<ts>` from `production` "Current point in time"): it is the way back if the restore itself is wrong.

**Option A: inside the 7-day history (preferred: minutes, exact to the second).**

Type before restoring:
`I am restoring the Neon branch production of project replay-chess to <ISO timestamp>, and everything written after it is lost`

Neon console → project `replay-chess` → Branches → `production` → Restore → "From history", the timestamp, with
"Create a backup branch" on. Then:

```bash
curl -sS 'https://www.playchess.tech/api/health?deep=1'      # db.ok true, schema.head = the release's newest migration
```

If `schema.head` is older than the release (the point predates a migration), run `prisma migrate deploy` (never
`migrate dev`, never `db push`) with `DIRECT_URL` = production, then `packages/db/scripts/roles/replay_app.p13.sql`
(the grants the newest migrations need; `scripts/db/apply-roles.ts --stage post-migrate`).

**Option B: older than the history, or the history is damaged: from an R2 copy.**

1. Run the drill of §4 for the chosen object into a new branch `restore-<YYYY-MM-DD>` (database `neondb`, same steps;
   the drill database name must start with `drill`, so name the database `drill` and keep it).
2. When the report is good, point the services at it. Type before switching:
   `I am switching production to the branch restore-<YYYY-MM-DD>, and everything written to production after <YYYY-MM-DD> 21:00 UTC is lost`
   - Neon console → `restore-<date>` → Set as default (or: rename `production` to `production-broken-<ts>` and
     `restore-<date>` to `production`), so the connection strings stay valid; if the endpoint host changed, update
     `DATABASE_URL`/`DIRECT_URL` in Vercel `replay-chess`, `DATABASE_URL` in `WS_ENV_FILE`, `WORKER_DATABASE_URL` and
     `BACKUP_DATABASE_URL` in `WORKER_ENV_FILE` (names only here; values from the password manager), then redeploy.
   - Re-run the roles: `pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --stage all --apply --i-am-in-the-window`
     (the dump carries no owners or privileges).
   - `prisma migrate deploy` if `schema.head` is behind the release.
3. Smoke: `/api/health?deep=1`, sign in as the owner, open a review, start a bot game.

After either option: maintenance off, a manual backup (§3) of the restored state, a `launch.rollback` audit note
(`apps/web/scripts/launch/audit-note.ts --action launch.rollback --apply --i-am-in-the-window`), and the incident notes.

### Provider specifics: Polar

Subscriptions changed after the restore point exist only at the payment provider. After a restore, run the reconcile
for every subscribed member (`apps/web/scripts/launch/reconcile-billing.ts`, through the provider-neutral billing
registry `billingProvider()` in `apps/web/lib/billing/providers`; in the launch shell with `APP_ENV=production`, the
production `POLAR_*` names and `--i-am-in-the-window`). The provider's webhooks for the lost hours are not redelivered
automatically: list them in the Polar dashboard (Webhooks → the production endpoint → Deliveries, the restore window)
and redeliver each (`docs/runbooks/billing.md`); every write is a compare-and-set on the provider's modification time,
so a redelivery the restored database already holds is a harmless `stale`.

## 6. Configuration (names only)

Worker (`WORKER_ENV_FILE` on the worker VM): `BACKUP_ENABLED=true` (production only; dev keeps it off),
`BACKUP_DATABASE_URL` (the DIRECT endpoint, role `replay_backup`; never the pooler), `BACKUP_AGE_RECIPIENT`,
`R2_BACKUP_BUCKET` (`replay-backups`), `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY` (an Object R/W token
scoped to that bucket), `R2_BACKUP_ENDPOINT` (`https://<account>.r2.cloudflarestorage.com`), `BACKUP_PREFIX`
(`neon/production`, the only value the worker accepts in production), optional `BACKUP_PG_DUMP_CMD` /
`BACKUP_PG_RESTORE_CMD` (default `pg_dump` / `pg_restore` 17 from the image). Web (Vercel `replay-chess`):
`OPS_FRESHNESS=on`. The worker refuses to boot with `BACKUP_ENABLED=true` and an incomplete set, with the production
prefix outside production, or with a non-R2 endpoint in production.
