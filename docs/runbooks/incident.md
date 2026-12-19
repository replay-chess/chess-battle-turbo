# Incident runbook

Phase 13 plan §8.10, §8.11, §10, §11.7. What to do when something is broken in production. It points to the specific
runbooks for the fix; this file is the first ten minutes, the decision and the follow-up.

Rules: never `prisma db push`; never `prisma migrate dev` against anything but a throwaway local database; every
destructive step is preceded by the line the owner types (the runbook it lives in gives the line); names of variables
only, never values; nothing is pasted into a public issue that could identify a member (use `referenceId`s, never
emails or names).

## 1. The first ten minutes

1. **Acknowledge** the alert (Sentry e-mail, UptimeRobot / Better Stack, `prod-smoke` issue, a member's e-mail to
   `hello@`). Note the time (UTC) in a scratch file outside the repository.
2. **Measure** before changing anything:

   ```bash
   curl -sS https://www.playchess.tech/api/health                       # web: ok, env, buildId (no database read)
   curl -sS 'https://www.playchess.tech/api/health?deep=1'              # + db.ok and schema.head (one database read)
   curl -sS https://ws-chess.playchess.tech/ready                       # socket: ready, draining, restored, outboxOldestMs
   curl -sS -o /dev/null -w '%{http_code}\n' https://ws-chess.playchess.tech/worker/ready    # worker: 200
   pnpm --filter web exec tsx scripts/launch/preflight.ts --health --socket-origin https://ws-chess.playchess.tech --i-am-in-the-window
   ```

   The last line (adapter AD-2; with `PROD_DIRECT_URL` and `LAUNCH_ALLOWED_HOSTS` in the shell) prints socket, worker
   and queue in one line. Signed in as an admin, `/admin` → health (Phase 12's ADM-11 `GET /api/admin/health`: socket
   status, live games, tournaments active, analysis queue) shows the same without a launch shell; it does not read the
   worker's `/worker/ready` (the curl above does).
   Then: Sentry → Issues (`environment:production`, last hour), Vercel → `replay-chess` → Logs / Observability, Neon
   console → Monitoring, the payment provider's webhook deliveries.
3. **Classify** (below) and decide: a fix forward within 15 minutes, or a rung of the rollback ladder
   ([`rollback.md`](rollback.md) "Launch rollback ladder"). When in doubt, roll back first and investigate after.
4. **Tell users** when members are affected for more than 5 minutes: status page incident (UptimeRobot / Better Stack
   dashboard), and for planned recovery work the in-app notice ([`maintenance.md`](maintenance.md)):
   `pnpm --filter web notice:set --target production --mode active --minutes 30 --message "<text>" --via ssh`.

| Severity | Examples | Response |
|---|---|---|
| S1 | site or sign-in down; checkout or webhooks failing; data corruption; a secret exposed | now, until resolved; rollback ladder allowed without further discussion |
| S2 | one area down (coach, import, play, review backlog); 5xx > 1 % for 15 min; backup failed | same day |
| S3 | a single member's problem; a noisy alert | next working day |

## 2. Common incidents

| Symptom | First checks | Fix / runbook |
|---|---|---|
| Web 5xx spike, a bad deploy | Sentry new issues on the latest release; Vercel deployment logs | R2: Vercel Instant Rollback (`rollback.md`); fix forward afterwards |
| Pages stuck on an old build, offline page wrong | Sentry, a member's report; DevTools → Application → Service workers | R2b: the kill-switch build (`rollback.md` "Service worker") |
| Sign-in broken | Clerk status page; Clerk dashboard → the production instance → Logs; `CLERK_*` names in Vercel | Clerk incident: status page note and wait; a config change: revert it in the Clerk dashboard. Before the point of no return a > 10 min outage is an R1 trigger |
| Checkout or webhooks failing | Sentry `transaction:/api/webhook/*`; the provider's webhook deliveries; `webhook_events` rows | Fix forward; redeliver from the provider's dashboard; then `backfill-all.ts --only reconcile-billing` (dry run, then `--apply` with its typed line, `launch.md` step 16). Provider specifics: `launch.md` §13 |
| Socket down / games not connecting | `/ready`; Sentry `ws.persist.fail`, `ws.loop_lag_ms`; the box (`ssh -i ~/.ssh/oci_deploy deploy@<socket host>`) | [`socket-restart.md`](socket-restart.md); a bad image: R3 |
| Worker down, reviews not finishing | `/worker/ready`; Sentry worker project; `queue_stale` | [`worker-down.md`](worker-down.md), [`queue-backlog.md`](queue-backlog.md); a bad image: R3 |
| `ops.backup_stale`, `ops.backup_shrunk`, `ops.backup_storage_high`, `ops.scheduler_gap` | the `worker-backup` cron monitor; `audit_logs` `backup.*` rows | [`restore-from-backup.md`](restore-from-backup.md) §2–§3 (run a backup now: `seed-recurring.ts --apply --backup-now`) |
| `ops.queue_stale` | oldest QUEUED job at priority ≥ GAME_ENDED > 10 min | [`queue-backlog.md`](queue-backlog.md) |
| `ops.db_size_warn` / `db_size_high`, Neon compute or storage near a limit, database suspended | Neon console → Usage; `ops-weekly.yml` report | [`neon-quota.md`](neon-quota.md) |
| Data wrong or lost | the audit rows around the time; Sentry; the last migration | Stop writers (maintenance on), then R4 ([`restore-from-backup.md`](restore-from-backup.md) §5) with its typed lines |
| Coach spend spike | Sentry "Coach" rule (daily spend > 80 % of the breaker); OpenRouter key usage | the member-scaled breaker stops new questions by itself; lower `COACH_DAILY_BUDGET_FLOOR_USD` / `COACH_BUDGET_PER_MEMBER_USD` in Vercel and the worker env, or the OpenRouter key's credit limit; the review text kill switch `REVIEW_LLM_TEXT=off` on the worker |
| E-mail not arriving | Resend dashboard → Logs; P10's daily email budget (≤ 70 bulk, 20 reserved for transactional) | wait for the budget's next day; check SPF/DKIM on `send.playchess.tech` (`pnpm tsx scripts/ops/dns.ts get send`) |
| DNS wrong | `dig @jacqueline.ns.cloudflare.com <name>`; `pnpm tsx scripts/ops/dns.ts get` (exit 1 = a Vercel or Clerk record is proxied) | `dns.ts set` (dry run, then `--apply` with `OPS_APPLY=1` and the typed line `apply 1 dns change to playchess.tech`) |
| Abusive traffic, scraping, a DDoS | Vercel → Firewall → traffic; Sentry error volume | Vercel Firewall: **Attack Challenge Mode** on for the `replay-chess` project (Firewall → Bot Management → Attack Challenge Mode; it challenges every visitor, so turn it off as soon as the attack ends); a custom rule (deny or rate-limit a path, an IP range, an ASN). P11's three firewall rules and the `next.` host rule stay as they are |
| Old app tabs still calling old APIs | Vercel request logs: status **410** with header `x-rc-reload` (there is no Sentry metric for it) | nothing to do; the tombstones make old tabs reload; they are removed at T+30 d |
| A secret exposed (in a commit, a log, a screenshot, a chat) | which name, where, since when | [`rotate-secrets.md`](rotate-secrets.md) "On exposure", at once; then `gitleaks git --log-opts=--all --redact` |

## 3. Kill switches (fastest levers, no deploy of new code)

| Lever | Where | Effect |
|---|---|---|
| maintenance notice | `notice:set` / `notice:clear` (`maintenance.md`) | app routes show `V3Maintenance`; marketing stays up; new pairings refused in an `online` / `all` window |
| `SW_KILL_SWITCH=1` | Vercel env + redeploy | removes every service worker and cache (`rollback.md`) |
| `MIDDLEWARE_MEMBER_GATE=off` | Vercel env + redeploy | the claims gate in middleware off; the page-level checks still hold |
| `REVIEW_LLM_TEXT=off`, `WEAKNESS_JOBS_ENABLED=false`, `BANK_EXTRACT_ENABLED=false`, `BACKUP_ENABLED=false` | `WORKER_ENV_FILE`, then `deploy-oci.yml` `targets: worker` | stops that kind of worker job |
| `auth_custom_flows` | Edge Config `replay-ops.flags` | back to Clerk's prebuilt pages (`rollback.md` "Auth") |
| PostHog rollout flags | PostHog (the registry default `production: true` still applies during a PostHog outage) | hides one surface |

## 4. Afterwards

1. Status page "resolved"; `notice:clear` if a notice was set.
2. An incident note (UTC timeline, impact in numbers, cause, fix, what alerted and what should have) in the owner's notes;
   a PostHog annotation for the incident window so dashboards explain themselves.
3. A failing automated test for the cause, named `regression: <slug>`, before the fix is released.
4. If an alert was missing or noisy: the rule in `scripts/ops/sentry-alerts.ts` / `uptimerobot.ts`, then `--apply`
   ([`monitoring.md`](monitoring.md)).
5. If a rollback rung was used: the audit row
   `pnpm --filter web exec tsx scripts/launch/audit-note.ts --action launch.rollback --meta level=<r0..r4> --apply --i-am-in-the-window`.
