# Neon quota runbook

Phase 13 plan D16, §9.1, §9.6, §14.1 R10, §14.4. What to do when the production database's compute, storage or egress
nears a limit, or when Neon suspends the compute. Production is Neon project `replay-chess` (service account), branch
`production`, on the **Launch** plan with a spend alert and a 7-day history window; dev and E2E live in their own Free
project (plan §6.7), so nothing in this runbook touches them. Ids are in the gitignored `CLAUDE.local.md`, not here.

Rules: never `prisma db push`; never `prisma migrate dev` against Neon; never `reset_from_parent` or a restore on
`production` without the typed line of [`restore-from-backup.md`](restore-from-backup.md) §5.

## 1. Where the numbers come from

| Source | What | When |
|---|---|---|
| `ops-weekly.yml` (Monday 06:00 UTC, issue labelled `ops-report`) | Neon production branch: compute CU-h, storage, egress against the plan, pro-rata; **warn at 50 %, red at 70 %** of the month at the pro-rata point | weekly |
| `opsFreshness` (daily cron, `OPS_FRESHNESS=on`) | `db_size_warn` > 500 MB, `db_size_high` > 700 MB (Sentry `ops.*` rule) | daily 04:00 UTC |
| Neon console → project → Monitoring / Usage | CU-h so far, autoscaling, storage, history size, egress | any time |
| Neon spend alert (Launch) | e-mail at the owner's amount | as it happens |

Expected baseline (plan §9.6): the compute wakes for the daily cron (04:00 UTC), the worker's `HOUSEKEEPING` + `BACKUP`
drain (21:00 UTC) and real traffic. Uptime monitors use `/api/health` without `deep`, which reads no database, so they
never wake Neon. The nightly backup reads the whole database once (≈ 1.5 GB egress a month at ≈ 50 MB).

## 2. Diagnose

1. Which number: CU-h (compute time), storage (data + 7-day history), or egress.
2. CU-h high: is the compute ever idle? Neon console → Monitoring → compute: a flat line at the autoscaling minimum means
   something keeps it awake. During hypercare (T … T+7 d) the compute is deliberately **always on at 0.25 CU, autoscaling
   to 1 CU** (plan §9.1); at T+7 d it goes back to scale-to-zero after 5 minutes. Check that switch first.
3. Wake sources: Vercel → `replay-chess` → Logs (requests per hour that reach the database), the worker's `/worker/ready`
   and queue (`preflight.ts --health`, or `/admin` → health as a signed-in admin: ADM-11 reads the queue with one
   statement per call, so a dashboard left open on it wakes the compute too), the socket's persistence (`ws.persist.*`), an external monitor pointed at
   `/api/health?deep=1` by mistake.
4. Expensive statements: `pg_stat_statements` top 20 by `total_exec_time` and by `calls` (Neon console → SQL Editor on
   `production`, read-only):

   ```sql
   SELECT left(query, 120) AS q, calls, round(total_exec_time) AS ms, round(mean_exec_time::numeric, 2) AS mean_ms
   FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;
   ```

   Compare with the dev baseline; a new statement in the top 5 is investigated (plan §9.2).
5. Storage high: table sizes (`SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) FROM pg_statio_user_tables
   ORDER BY pg_total_relation_size(relid) DESC LIMIT 15;`), the history window's share (Neon console → Usage), and any
   leftover branches (`rehearsal-*`, `drill-*`, `pre-restore-*`): every one of them counts.

## 3. Free mitigations first

| Cause | Mitigation |
|---|---|
| hypercare always-on still set after T+7 d | Neon console → `production` compute → scale to zero after 5 min |
| a leftover branch | delete it (type: `I am deleting the Neon branch <name> of project replay-chess, which is not production`) |
| a hot statement | a fix forward (index migration through `release-prod.yml`, never by hand) |
| worker backlog keeping the compute awake | lower the P4 analysis budgets (eager 20 → 10), turn `analysis-live-prewarm` off (`queue-backlog.md` §3) |
| storage growth from history | the history window stays at 7 days (it is what makes R4 possible); never shorten it without the owner |
| egress from backups | expected; one dump a day |

## 4. Paid options (owner decision, OD-24)

| Trigger | Option |
|---|---|
| CU-h > 70 % pro-rata on Launch | raise the autoscaling maximum, or accept the overage (≈ $0.106 per CU-h [V current price]) |
| storage beyond the plan's included amount | accept the per-GB price, after the branch clean-up |

## 5. The compute is suspended or refuses connections

On the Launch plan a quota does not suspend the project; a suspension or refusal there is an incident ([`incident.md`](incident.md)).

1. Neon status page; Neon console → project → the compute's state and the latest operations.
2. App side: `/api/health?deep=1` shows `db.ok: false`; the socket's `/ready` keeps serving live games from memory and
   its journal (`outboxOldestMs` grows); the worker retries.
3. Maintenance on if members are affected for more than 5 minutes ([`maintenance.md`](maintenance.md)).
4. If the project fell back to the Free plan (billing failure) and hit its CU-h limit: restore billing in the Neon
   console (owner); the compute resumes. Then check `/api/health?deep=1`, the socket outbox drains, and the worker queue.
5. Afterwards the daily cron and the 21:00 backup must both have run; if one was missed, run a backup now
   (`restore-from-backup.md` §3).
