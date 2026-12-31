# Queue backlog runbook

Phase 13 plan §7.5 (`opsFreshness`), §7.7, §14.4 (Stage C), P3's queue (`jobs` table, `JOB_PRIORITY`). What to do when
jobs wait too long while the worker itself is up (if `/worker/ready` is not 200, start with
`docs/runbooks/worker-down.md`).

## What "backlog" means

The worker claims `QUEUED` jobs in priority order (`packages/contracts/src/internal/jobs.ts` `JOB_PRIORITY`), users
interleaved inside a band:

| Priority | Who waits |
|---|---|
| 100 | a member pressed a button (manual import sync) |
| 80 | a game just ended (`GAME_ENDED`): the review a member is about to open |
| 60 / 50 / 20 / 15 | imports: initial sync, newest games, purge, daily sync |
| 10 | backlog (`BACKLOG`): older imported games analysed in the background, spread over days by design |
| 0 | housekeeping, backups |

A large `BACKLOG` (priority 10) queue is normal after imports; it is a problem only if it never shrinks. What matters is
priority ≥ 80: `opsFreshness` raises Sentry `ops.queue_stale` when the oldest such job has waited more than 10 minutes.

## 1. Measure (read-only)

Connect with a read-only session to production (never the owner role for writes here) and run everything inside a
read-only transaction:

```sql
BEGIN READ ONLY;

-- Waiting now, per band: how many, and how long the oldest has waited.
SELECT priority, count(*) AS queued, round(extract(epoch FROM now() - min("runAt")) / 60) AS oldest_min
FROM jobs WHERE status = 'QUEUED' AND "runAt" <= now()
GROUP BY priority ORDER BY priority DESC;

-- Per kind.
SELECT kind, status, count(*) FROM jobs WHERE status IN ('QUEUED', 'RUNNING') GROUP BY kind, status ORDER BY 1, 2;

-- Running now, with heartbeat age (a slot with no heartbeat for 3 min is reaped by the worker itself).
SELECT id, kind, priority, "lockedBy", round(extract(epoch FROM now() - "heartbeatAt")) AS heartbeat_age_s, attempts
FROM jobs WHERE status = 'RUNNING' ORDER BY "startedAt";

-- What failed in the last 24 h, by error code (never PII: "<code>: <short message>").
SELECT kind, split_part("lastError", ':', 1) AS code, count(*)
FROM jobs WHERE status = 'FAILED' AND "finishedAt" > now() - interval '24 hours'
GROUP BY 1, 2 ORDER BY 3 DESC;

-- Throughput: finished in the last 30 minutes, per kind.
SELECT kind, count(*) AS done FROM jobs
WHERE status = 'DONE' AND "finishedAt" > now() - interval '30 minutes' GROUP BY kind ORDER BY 2 DESC;

-- The recurring rows exist (a dead planner shows up as a missing next row).
SELECT kind, min("runAt") AS next FROM jobs
WHERE status = 'QUEUED' AND kind IN ('HOUSEKEEPING', 'BACKUP') AND "runAt" > now() GROUP BY kind;

ROLLBACK;
```

Load on the worker VM (`ssh deploy@<OCI_WORKER_HOST>`, `cd /opt/replay-chess`): `docker stats --no-stream` (the
container is capped at 1.9 CPUs and 8 GB) and `docker compose logs --since 30m analysis-worker` for errors.

## 2. Diagnose

| Picture | Cause | Action |
|---|---|---|
| Priority ≥ 80 waiting, nothing `RUNNING` | the worker does not claim: down, or never woken | `docs/runbooks/worker-down.md`; a restart drains the queue at boot |
| Priority ≥ 80 waiting behind `RUNNING` imports or backlog analyses | both engine slots busy with long jobs; a game-end job waits for the next free slot | usually clears in minutes; if it repeats daily, see 3 |
| `RUNNING` rows with a heartbeat older than 3 min | a worker died mid-job (OOM, VM reboot) | the reaper takes them at the next claim or boot; restart the worker if nothing claims |
| The same kind failing over and over | a bug or an outside party down (Chess.com/Lichess for imports, OpenRouter for review text) | the error code; the matching kill switch (`docs/runbooks/worker-down.md` "Kill switches") |
| Only priority 10 growing | an import burst (a new member with thousands of games) | expected; it drains over `IMPORT_BACKLOG_SPREAD_DAYS` |
| No future `HOUSEKEEPING` / `BACKUP` row | the daily planner did not run (Sentry `ops.scheduler_gap`) | restart the worker (its boot runs the daily plan); `apps/web/scripts/launch/seed-recurring.ts` inserts the rows (idempotent) |

## 3. Free mitigations first (plan §14.4)

In this order, each through `WORKER_ENV_FILE` and a redeploy with `targets: worker` (`docs/runbooks/socket-restart.md`
"Planned restart or deploy"):

1. `IMPORT_PAUSED=on` for the evening peak (imports wait, nothing fails), then back to `off`.
2. Lower the P4 budgets: `IMPORT_ANALYSE_EAGER` (e.g. 50 → 20), `IMPORT_ANALYSE_EAGER_TRIAL` (20 → 10), so fewer
   imported games jump ahead of the backlog.
3. Turn the PostHog flag `analysis-live-prewarm` off (production).
4. `REVIEW_LLM_TEXT=off` if review text jobs (I/O lane) are what piles up and OpenRouter is slow.

Stage C (paid capacity: +1 OCPU / 6 GB A1 for the worker VM on pay-as-you-go, about $14 a month) is an **owner
decision (OD-24)**, taken only when a trigger of plan §14.4 holds (backlog older than 24 h on 3 consecutive days, or
`queue_stale` more than twice a week). Nothing on Oracle may cost money without it; `scripts/ops/oci-create-worker.sh`
refuses anything outside the free allowance.

## 4. Clearing jobs (destructive: owner only)

Only for a runaway set of jobs that can never succeed (e.g. thousands of backlog analyses for a deleted account that a
bug enqueued). Cancelling is reversible in principle (the rows stay) but the work is not redone unless re-enqueued.
Take a fresh backup first (`docs/runbooks/restore-from-backup.md`), narrow the `WHERE` to exactly the rows in question,
and count them with the same `WHERE` before:

> **Confirmation line (type it before running):** `I confirm cancelling the queued jobs selected by this exact WHERE clause on production`

```sql
BEGIN;
UPDATE jobs SET status = 'CANCELLED', "lastError" = 'ops: cancelled by owner (queue-backlog runbook)'
WHERE status = 'QUEUED' AND kind = '<KIND>' AND priority = <P> AND "userId" = <id>;   -- the narrowed selection
-- the row count printed must equal the count taken before; otherwise ROLLBACK
COMMIT;
```

Never `DELETE FROM jobs`, never touch `RUNNING` rows by hand (the worker's checkpoint and reaper own them), and never
cancel `HOUSEKEEPING` or `BACKUP` rows (the planner would not notice until the next day).

## Afterwards

- The oldest priority ≥ 80 job is minutes old again; `ops.queue_stale` resolves in Sentry.
- Undo temporary switches (`IMPORT_PAUSED`, lowered budgets) once the queue is back to normal, and note what happened
  for the weekly ops review (the Stage C triggers are counted there).
