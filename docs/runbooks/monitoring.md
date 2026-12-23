# Monitoring runbook

Phase 13 plan §10 (telemetry), D11 (monitoring stack), §7.4/§7.5 (cron, `opsFreshness`), §9.6 (SLOs), §14.2 Q7/Q9/Q10
(WP-I). What watches production and dev, how the alert rules, cron monitors, uptime monitors, status page and the
"Launch hypercare" dashboard are created from the repository, and what to do when one fires.

The stack (D11): **Sentry** (errors, traces, application metrics, alert rules, cron monitors), **UptimeRobot** free
(5-minute HTTP monitors and the public status page `status.playchess.tech`; **Better Stack** is the fallback), the
**SQL freshness checks** of the daily cron (`opsFreshness`, plan §7.5) for the backup and the queue, and **PostHog** for
funnels. Every alert goes to the owner's e-mail. No third heartbeat vendor.

## The scripts

| Script | Manages | Token env (names only) | Other env |
|---|---|---|---|
| `scripts/ops/sentry-alerts.ts` | issue alert rules, metric alerts, cron monitors (§10.2) | `SENTRY_ALERTS_TOKEN` (org token: `alerts:read`, `alerts:write`, `project:read`, `org:read`; **not** the build's `SENTRY_AUTH_TOKEN`) | `SENTRY_ALERT_EMAIL`, `SENTRY_ORG`, `SENTRY_PROJECT_WEB`, `SENTRY_PROJECT_WS`, `SENTRY_PROJECT_WORKER`, `SENTRY_CRON_MONITOR_LIMIT`, `COACH_SPEND_ALERT_USD`, `COACH_DAILY_BUDGET_FLOOR_USD`, `SENTRY_API_BASE` |
| `scripts/ops/uptimerobot.ts` | uptime monitors + status page (§10.3) | `UPTIMEROBOT_API_KEY` (Main API key) | `UPTIME_ALERT_EMAIL`, `UPTIMEROBOT_API_BASE` |
| `scripts/ops/betterstack.ts` | the same monitors + status page on Better Stack (D11 fallback) | `BETTERSTACK_API_TOKEN` (Uptime team token) | `BETTERSTACK_API_BASE` |
| `scripts/ops/posthog-dashboard.ts` | prints the PostHog payloads of `ops/posthog/launch-hypercare.json` (offline, never calls PostHog) | none | none |

The uptime monitor list lives once, in `scripts/ops/lib/uptime-monitors.ts`; switching vendors keeps the same checks.

**Modes** (identical in the three API scripts):

| Mode | What it does | Needs |
|---|---|---|
| `--print` | offline listing of the desired definitions | nothing |
| `--check` (default) | read-only: lists what exists, compares, prints one table (`VENDOR KIND ENV NAME STATUS DETAIL`) | the token (and the alert e-mail) |
| `--apply` | creates what is missing, updates what drifted, then checks again | `OPS_APPLY=1`, the token, an allow-listed API host |
| `--apply --prune` | also deletes **extra managed** items (see below) | the same |
| `--env dev\|production\|all` | which environment's definitions (default `all`; the status page belongs to `production`) | |
| `--json` | rows as JSON instead of the table | |

Exit codes: **0** in sync, **1** drift (`missing`, `drift` or `extra` rows; after `--apply` the same verdict as a
`--check` right after), **2** refused (usage, missing `OPS_APPLY=1`/token/e-mail, host not allow-listed: nothing is
sent), **3** API error (the HTTP status is printed, never a token).

**Host guard:** the API base is the vendor's default (`https://sentry.io`, `https://api.uptimerobot.com`,
`https://uptime.betterstack.com`) unless `<VENDOR>_API_BASE` overrides it; it must be https on the allow-list
(`sentry.io`, `us.sentry.io`, `de.sentry.io` / `api.uptimerobot.com` / `uptime.betterstack.com`) or loopback (the local
fake). Every request goes through a guard that refuses URLs outside that base, and `--check` cannot send a write (for
UptimeRobot's RPC API only `getMonitors`, `getAlertContacts`, `getPSPs`, `getAccountDetails` pass).

**What is managed:** Sentry rules whose name starts with `RC dev · ` or `RC production · `; the five cron monitor slugs
below; uptime monitors named `Replay Chess · …` (production) or `Replay Chess dev · …`; the status page
`Replay Chess status`. Anything else in the accounts is never read into a decision, changed or deleted. An `extra` row
is a managed name that is no longer in the list (a renamed or retired rule).

Run them from the repository root with the token in the environment of that one command (never in a file in the repo,
never echoed):

```sh
pnpm tsx scripts/ops/sentry-alerts.ts --print
SENTRY_ALERTS_TOKEN=… SENTRY_ALERT_EMAIL=… pnpm tsx scripts/ops/sentry-alerts.ts --check
OPS_APPLY=1 SENTRY_ALERTS_TOKEN=… SENTRY_ALERT_EMAIL=… pnpm tsx scripts/ops/sentry-alerts.ts --apply --env dev
```

## Sentry (§10.2)

Projects in org `replay-chess-uf`: `replay-chess-web`, `replay-chess-websocket`, `replay-chess-worker`. The
`environment` tag is `NEXT_PUBLIC_APP_ENV` / `APP_ENV` (`dev`, `production`). One list in `sentry-alerts.ts` is
instantiated for both environments, so dev and production cannot drift apart (the test asserts the two copies differ
only in name and environment).

**Issue alert rules** (per project, both environments):

| Rule | Project | Fires on |
|---|---|---|
| New issue | web, websocket, worker | first seen in the environment (also the issues Sentry opens for a missed or failed cron check-in) |
| Webhook errors | web | any event with `transaction` starting `/api/webhook` |
| Ops freshness | web | message starting `ops.` (`backup_stale`, `backup_shrunk`, `backup_storage_high`, `queue_stale`, `scheduler_gap`, `db_size_*` from `opsFreshness`); first seen, regression or reappearance, so it pages once |
| Backup job failed | worker | any exception tagged `kind:BACKUP` (the job runner tags every job failure with its kind) |
| Coach OpenRouter spend and key | web | `coach.openrouter_credits` (the OpenRouter key ran out of credits), `coach.openrouter_auth` (key rejected), `coach.breaker_tripped` (the daily spend breaker) |

**Metric alerts** (org level; names corrected from the plan to what the code emits):

| Rule | Project | Condition | Plan name |
|---|---|---|---|
| Error spike | web | `count()` of errors > 50 in 10 min | |
| API 5xx rate | web | `failure_rate()` of `/api/*` transactions > 1 % over 15 min | `api.status` 5xx share |
| R1 latency | web | `api.duration_ms{class:R1}` p95 > 200 ms over 15 min | `api.duration{class:R1}` |
| Coach first sentence p95 | web | `coach.first_sentence_ms` p95 > 4 s over 1 h | "first-token" |
| Coach daily OpenRouter spend | web | `coach.cost_micro_usd` summed over 24 h > `COACH_SPEND_ALERT_USD` | "> 80 % of the day's budget" (Anthropic in the plan; OpenRouter by owner decision) |
| Socket persist failures | websocket | `ws.persist.fail` > 0 over 5 min, codes `P1017`, `57P01`, `08006` excluded (`ws.persist.reconnect` is its own metric) | |
| Socket outbox age | websocket | `ws.outbox.oldest_ms` max > 60 s over 5 min | |
| Socket loop lag p99 | websocket | gauge `ws.loop_lag_ms.p99` min > 100 ms over 5 min (every sample) | `ws.loop_lag_ms` p99 |
| Worker queue age (priority 80+) | worker | gauge `worker.queue.oldest_s{band:"80+"}` max > 600 s over 10 min | `worker.queue.oldest_age_ms{priority≥80}` |
| Review ready p95 (game ended) | worker | `worker.review_ready_ms{band:"80+"}` p95 > 30 s over 24 h (the tag is `bandOf(priority)`: `80+` = `GAME_ENDED` and above) | `{band:GAME_ENDED}` |
| Analysis failure rate | worker | `failure_rate()` of `job.analyze` transactions > 5 % over 1 h | ARCH §2.5 |

The plan's "Legacy traffic (info)" rule on `legacy.api_call` is not created: the middleware 410 tombstones emit no Sentry
metric (the SDK would break the middleware's 2 KB budget, `apps/web/lib/launch/legacy-tombstones.ts`), so the rule could
never fire. Old-tab traffic is read from the Vercel request logs instead (410 + `x-rc-reload`).

`COACH_SPEND_ALERT_USD` defaults to 80 % of `COACH_DAILY_BUDGET_FLOOR_USD` (default $5, so $4). The breaker's real
budget is member-scaled (P7 D6); when the member count grows, set `COACH_SPEND_ALERT_USD` to 80 % of the current daily
budget and re-run `--apply` (the breaker budget is `coach_spend_days.budgetMicroUsd`). The exact 100 % event is the
`coach.breaker_tripped` issue rule.

**Cron monitors** (one monitor per slug serves both environments; Sentry keeps per-environment check-in history):

| Slug | Project | Schedule (UTC) | Margin | Max runtime | Check-ins from |
|---|---|---|---|---|---|
| `worker-backup` | worker | `0 21 * * *` | 60 min | 60 min | the `BACKUP` handler (P13) |
| `housekeeping` | worker | `0 21 * * *` | 60 min | 30 min | `HOUSEKEEPING` (P3) |
| `p10-planner` | worker | `0 21 * * *` | 60 min | 30 min | the P10 slices inside `HOUSEKEEPING` |
| `membership-reconcile` | web | `0 4 * * *` | 60 min | 15 min | the daily cron task (P10) |
| `trial-reminder-backstop` | web | `0 4 * * *` | 60 min | 15 min | the daily cron task (P10) |

**Q7 (free-plan cron monitor limit):** set `SENTRY_CRON_MONITOR_LIMIT` to what the plan allows; the list is kept in the
order above, so `worker-backup` comes first and `housekeeping` second. The others show as `skipped` (not drift).
`scheduler_gap` and `queue_stale` cover housekeeping within a day, and the `/worker/ready` uptime monitor covers a dead
worker within 5 minutes. Vercel's automatic monitor for `/api/cron/daily` (`automaticVercelMonitors: true` in
`apps/web/next.config.js`) is created by Sentry on the first deployed run; `--check` shows it as `ok` once it exists
and as `info` before, never as drift.

**[V] items to confirm on the first `--check` against the real org (T−10 d):** Sentry's dataset and aggregate syntax
for application metrics (`APP_METRICS_DATASET` and `metricAggregate()` in `sentry-alerts.ts`, the one place to change)
and the issue-rule condition ids. If Sentry normalises one of them differently, `--check` shows a permanent `drift` on
`aggregate`, `dataset` or `conditions`: fix the definition, not the rule in the UI.

### CSP reports (P13-D31)

The launch build sends `Content-Security-Policy-Report-Only` (`apps/web/config/build/csp.mjs`) with `report-uri` and
`report-to` set to `CSP_REPORT_URI`: the Sentry `replay-chess-web` project's security-report endpoint (Sentry →
project settings → Security Headers → the "Report URI"; it carries the project's public key only). Without the name
the build sends no report-only header at all (the env manifest requires it in production; preflight P8 lists it).
Reports arrive as Sentry issues of type "CSP" on that project.

- During hypercare (T … T+7 d), once a day: Sentry → the web project → Issues, filter `event.type:csp`. A report whose
  `blocked-uri` is the app's own origin, `/_next`, Clerk, the socket, the media host or a host in
  `next.config.js images.remotePatterns` means the policy misses a source the app really loads: add it to `csp.mjs`
  (and its test) in a release before enforcing. Reports from browser extensions (`chrome-extension:`, `moz-extension:`,
  `safari-web-extension:`) and injected ad scripts are noise: ignore them.
- T+7 d: the enforce decision (`launch.md` §10). With no report from the app itself in the last 3 days, set
  `CSP_ENFORCE=on` and redeploy; keep `CSP_REPORT_URI`, so violations still report once enforced.

## Uptime and the status page (§10.3)

| Monitor | URL | Check | Interval | On the status page |
|---|---|---|---|---|
| Replay Chess · Website | `https://www.playchess.tech/api/health` | keyword `"ok":true` | 5 min | Website |
| Replay Chess · Landing | `https://www.playchess.tech/` | HTTP 2xx | 5 min | |
| Replay Chess · Game server | `https://ws-chess.playchess.tech/ready` | keyword `"ready":true` | 5 min | Game server |
| Replay Chess · Coaching engine | `https://ws-chess.playchess.tech/worker/ready` (Caddy → the worker VM's `/ready`, no DB call) | HTTP 2xx | 5 min | Coaching engine |
| Replay Chess · Media | `https://media.playchess.tech/health.txt` | HTTP 2xx | 15 min | Media |
| Replay Chess dev · Website | `https://replay-chess-dev-replaychess007-1069.vercel.app/api/health` | keyword `"ok":true` | 15 min | |
| Replay Chess dev · Game server | `https://ws-dev.80-225-200-210.sslip.io/ready` | keyword `"ready":true` | 15 min | |

None of them wakes Neon (`/api/health` without `deep`). Every monitor notifies the alert contact `UPTIME_ALERT_EMAIL`
(UptimeRobot: it must already exist and be verified in the account; the script refuses otherwise). The status page
`Replay Chess status` shows the four production services on the custom domain `status.playchess.tech` (DNS: CNAME
`status` → `stats.uptimerobot.com`, DNS only, made by `scripts/ops/dns.ts` at T−10 d).

**[V] UptimeRobot v2 details to confirm on the first `--check`:** `keyword_type 2` means "alert when the keyword is
missing", and `newPSP` takes the custom domain as `custom_domain`.

**Fallback (Q9, Q10):** if UptimeRobot's free plan does not allow the custom status domain or commercial use, use
`betterstack.ts` with the same list (status page subdomain `replay-chess-status`, custom domain
`status.playchess.tech`; Better Stack gives the CNAME target to put in DNS), and delete the UptimeRobot monitors in its
UI. Sentry Uptime plus Upptime on GitHub Pages is the second fallback (OD-9); it is not scripted.

**Maintenance window on the status page (T−3 d):** schedule it in the vendor's UI for the planned window (plan §8.3,
target 60 min, budget 90) on the four production monitors, so the window does not page and the page shows it.

## PostHog "Launch hypercare" dashboard (§10.1)

`ops/posthog/launch-hypercare.json` defines 13 insights: sign-ins split by `legacy_user`; onboarding completion;
onboarding checkout (`checkout_started` with `source = onboarding`) to `trial_started`; trials and subscriptions;
402 paywalls by reason (`paywall_shown`, `coach_paywall_shown`); review ready p95 (`analysis_ready.ms_from_game_end`,
consenting users only; the SLO is Sentry's `worker.review_ready_ms`); coach cost (`coach_answer_completed.costMicroUsd`,
the OpenRouter cost); socket reconnects (`reconnect`); `system_legacy_migrated`; and the ARCH §3.4.3 funnels
(acquisition, trial conversion, activation). Every insight is filtered to `app_env = production`, excludes persons with
`is_internal` or `is_synthetic`, and has "filter out internal and test users" on. `scripts/ops/launch-hypercare.test.ts`
checks every event and property against the analytics registry.

To create it (owner, T−3 d, PostHog production project, signed in as the replaychess007 service account (its address is in `CLAUDE.local.md`)):

1. Project settings → "Filter out internal and test users": add person property `is_internal` is not `true` and
   `is_synthetic` is not `true` (the owner accounts and the smoke account carry them).
2. `pnpm tsx scripts/ops/posthog-dashboard.ts > /tmp/hypercare.json` prints the dashboard and one insight body per
   tile (`query` = `InsightVizNode` with a `TrendsQuery` or `FunnelsQuery`). Create the dashboard, then each insight on it
   through the PostHog UI or the PostHog MCP (its insight-create tool with that body, then add it to the dashboard).
   `--summary` prints one line per insight to tick off.
3. Annotations come from `annotate.ts` (window step 1, the rollback runbook), `open.ts` and `release-prod.yml`: "Launch freeze", "Launch opened",
   "Rollback R1", "Release <sha>".

## Calendar

| When | Who | What |
|---|---|---|
| T−21 d | owner | create `SENTRY_ALERTS_TOKEN`, `UPTIMEROBOT_API_KEY` (or `BETTERSTACK_API_TOKEN`); answer Q7, Q9, Q10 |
| T−10 d | owner | `--check` each script against the real accounts (confirm the [V] items), then `--apply --env dev`, then `--apply --env production`; `status` CNAME via `dns.ts` |
| T−10 d | owner | proof: a forced test error in each Sentry project e-mails the owner (`sentry-cli send-event` with the project's DSN and `--env production`, or the rule's "Send test notification"); a missed `worker-backup` check-in alerts (on dev: leave `BACKUP_ENABLED` unset for one night after one successful dev backup, the monitor opens a missed check-in issue) |
| T−7 d, T−1 d, T−15 min | preflight | P11 runs the three `--check` modes; all exit 0 |
| T−3 d | owner | PostHog dashboard and internal-users filter; status-page maintenance window |
| T … T+14 d | owner | hypercare: the dashboard daily, every alert answered (below); until T+7 d also the CSP reports (above) |
| T+7 d | owner | CSP enforce decision: `CSP_ENFORCE=on` when the week shows no report from the app itself (above, `launch.md` §10) |
| weekly | owner | after the `ops-weekly.yml` report: re-run the three `--check`s and set `COACH_SPEND_ALERT_USD` to 80 % of the member-scaled budget, then `--apply` |

## When an alert fires

| Alert | First look | Then |
|---|---|---|
| New issue / Error spike / API 5xx | Sentry issue, release `web@<sha>` | a fresh release: `rollback.md` R1 (promote the previous deployment) |
| Webhook errors | the payment provider's webhook log, `webhook_events` | the reconcile task catches up; check the provider's retry schedule |
| Ops freshness `backup_stale` / `backup_shrunk` | `audit_logs` `backup.completed`, the worker log, the `worker-backup` monitor | run a manual backup (`apps/web/scripts/launch/seed-recurring.ts --backup-now`); never delete old copies by hand |
| `queue_stale`, Worker queue age, Review ready p95 | `/worker/ready`, the worker container, `jobs` by status | restart the worker container; check the engine |
| `scheduler_gap` | future `BACKUP` / `HOUSEKEEPING` rows in `jobs` | restart the worker (the planner re-creates them) |
| Socket persist / outbox / loop lag | socket logs, Neon status, `ws.persist.*` | `maintenance.md` if the database is down |
| Coach OpenRouter / spend / first sentence | OpenRouter key credit and status | raise the key's credit limit or let the breaker hold (the coach falls back to the template) |
| Legacy traffic (weekly look, no alert) | Vercel request logs: status 410 with the `x-rc-reload` header, by path | nothing; the tombstones go at T+30 d or under 5 a day for 7 days |
| Uptime down | the vendor's incident, then the service | `rollback.md` |

## Retiring or renaming a rule

Change the list in the script, run `--check` (the old name shows as `extra`), then:

> **Confirmation line (type it before running):** `I confirm deleting the extra managed rules and monitors listed by --check`

```sh
OPS_APPLY=1 SENTRY_ALERTS_TOKEN=… SENTRY_ALERT_EMAIL=… pnpm tsx scripts/ops/sentry-alerts.ts --apply --prune
```

`--prune` deletes only `extra` rows (managed names no longer in the list); nothing unmanaged is ever deleted.

## Local testing (no live system)

`pnpm test:ops` runs `scripts/ops/{sentry-alerts,uptimerobot,betterstack,launch-hypercare}.test.ts` against
`scripts/ops/lib/fake-api.ts`, a loopback-only HTTP fake with stateful Sentry, UptimeRobot v2 and Better Stack
simulators: create once, second run no-op, drift detected by `--check` and repaired, extras pruned only with
`--prune`, refusals without `OPS_APPLY=1` or on a foreign host, and a fetch guard that fails the test if any request
leaves loopback. For a harness run the fake can listen on port 6925:

```sh
pnpm tsx scripts/ops/lib/fake-api.ts --port 6925 --vendors sentry,uptimerobot,betterstack
SENTRY_API_BASE=http://127.0.0.1:6925 SENTRY_ALERTS_TOKEN=x SENTRY_ALERT_EMAIL=owner@example.test pnpm tsx scripts/ops/sentry-alerts.ts --check
```

`GET /__fake/requests` lists what the fake received, `DELETE /__fake/requests` clears it, `GET /__fake/state` dumps the
simulated accounts. Other ops scripts (`dns.ts`, the preflight's live checks) install their own routes on the same fake.
