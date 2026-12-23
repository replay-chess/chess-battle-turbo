# launch/

Configuration and read-only SQL for the production launch of Replay Chess (phase-13 plan
`docs/plan/phase-13-production-launch.md`, §2.4, §6.2–§6.5, §7.12). Nothing in this folder holds row data, a dump, a
probe output, a connection string or a secret, and nothing ever should.

## What is here

| Path | What it is | Read by |
|---|---|---|
| `variant.json` | `{ "variant": "full" \| "early" \| "launch-a" }`: the launch variant (plan D20, §2.4). `full` since the Phase 13 merge onto dev (Phase 12 merged; AD-3). `early` / `launch-a` remain the owner's fallbacks (OD-21). | everything below |
| `variants/{full,early,launch-a}.json` | Per variant: `migrations` (the folders production receives in the window, after the 17 it already has), `backfills` (step ids of the launch backfill registry, plan §6.5 order), `flags` (at 100 % at T+55, §7.10), `smokeTags` (the `@prod-smoke` tag set), `urlClasses` (allowed URL-parity classes per inventory group, §8.7), `lockTimeoutWaivers` + `reasons` (preflight rule 4). | `apps/web/scripts/launch/lib/variant.ts` → preflight, backfill-all, url-parity, the prod smoke specs, the flag registry's production override |
| `sql/old-db-probe.sql` | Read-only probe of the old production database (version, migration history against the 17 baseline folders, per-table counts and sizes, the drift catalogue, the data shape the window and the backfills depend on). | the owner, at T−21 d / T−14 d / each rehearsal |
| `sql/target-check.sql` | Read-only check of the new production branch right before the restore: exactly the 17 baseline migrations and every table empty; ends in a `target_ok` verdict. | the window runbook |
| `sql/transit-fixups.sql`, `ASSUMPTIONS.md`, `reports/` | The drift transit path, the assumptions about the real old schema the owner verifies, committed rehearsal reports (aggregate numbers only). | P13-D2 / P13-K |

Check the variant files at any time (read-only, names only):

```sh
pnpm --filter web exec tsx scripts/launch/lib/variant.ts --check        # the selected variant must pass
pnpm --filter web exec tsx scripts/launch/lib/variant.ts --check --all  # every variant
```

The selected variant must list every migration folder of the tree after the 17 baseline folders, and every listed folder
must exist; the only exception is a known later-phase folder (Phase 12's two) while the selected variant is not `full`.

## Running the SQL

Both files are run through the guarded runner, never by pasting a URL on a command line:

```sh
# The URL comes from an environment variable NAME; it is never printed. A Neon host must be listed in
# LAUNCH_ALLOWED_HOSTS and needs --i-am-in-the-window (stage B, the owner's launch shell only).
pnpm tsx scripts/db/apply-roles.ts --url-env OLD_DIRECT_URL  --read launch/sql/old-db-probe.sql --out ~/replay-launch/probe-<ts>.txt
pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --read launch/sql/target-check.sql
```

The runner forces a read-only session; a unit test (`scripts/db/launch-sql.test.ts`) refuses any statement other than
`SELECT` / `WITH` and a fixed set of session `SET`s, and any write or DDL keyword anywhere in either file.

## Where data lives (never here)

- Dumps (`old-full-*.dump`, `old-data-*.dump`, their `.age` copies), probe outputs, verify reports with row values and
  any file with a connection string live **outside the repository**, in the owner's `~/replay-launch/` (stage B) or the
  phase working directory (stage A, synthetic data only). `.gitignore` refuses `launch/**/*.dump*` and
  `launch/**/*.sql.gz`.
- The archived old database goes to R2 `replay-backups/legacy/`, encrypted with `age`, sha256 recorded in the runbook.
- Stage A (this build) never connects to the old project or to any Neon branch: every script and test here runs against
  throwaway local Docker Postgres databases and synthetic rows.
