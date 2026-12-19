/**
 * Sentry alert rules and cron monitors for Replay Chess (phase-13 plan §10.2, D11, Q7; build plan P13-I).
 * One list defines every rule once; it is instantiated for `dev` and `production` (the Sentry `environment` tag the
 * apps send: NEXT_PUBLIC_APP_ENV / APP_ENV), so the two environments cannot drift apart.
 *
 *   pnpm tsx scripts/ops/sentry-alerts.ts --print                  offline listing, no token
 *   SENTRY_ALERTS_TOKEN=… SENTRY_ALERT_EMAIL=… pnpm tsx scripts/ops/sentry-alerts.ts [--check] [--env production]
 *   OPS_APPLY=1 SENTRY_ALERTS_TOKEN=… SENTRY_ALERT_EMAIL=… pnpm tsx scripts/ops/sentry-alerts.ts --apply [--prune]
 *
 * Env (names only; values never printed):
 *   SENTRY_ALERTS_TOKEN   org auth token with alerts:read/write, project:read, org:read (not the build's SENTRY_AUTH_TOKEN)
 *   SENTRY_ALERT_EMAIL    the owner's Sentry login; every rule emails that member (plan §10.2 "owner email")
 *   SENTRY_ORG            default replay-chess-uf
 *   SENTRY_PROJECT_WEB / SENTRY_PROJECT_WS / SENTRY_PROJECT_WORKER
 *                         default replay-chess-web / replay-chess-websocket / replay-chess-worker
 *   SENTRY_API_BASE       default https://sentry.io (allow-list: sentry.io, us.sentry.io, de.sentry.io; or loopback)
 *   SENTRY_CRON_MONITOR_LIMIT  Q7: how many custom cron monitors the plan allows (unset = all); kept in priority order,
 *                         `worker-backup` first
 *   COACH_SPEND_ALERT_USD daily OpenRouter spend that alerts; default 80 % of COACH_DAILY_BUDGET_FLOOR_USD (default $5)
 *
 * Mode rules, host guard and exit codes: `lib/monitoring-cli.ts`. Managed rules carry the name prefix `RC <env> · `;
 * managed cron monitors are the slugs below. Anything else in the org is never touched.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ApiCallError,
  EXIT,
  RefusedError,
  type CliOptions,
  type GuardedFetch,
  type Io,
  type Row,
  diffSubset,
  envsOf,
  guardedFetch,
  parseCli,
  printRows,
  processIo,
  readJson,
  requireApply,
  requireToken,
  resolveApiBase,
  runCli,
  summarise,
} from "./lib/monitoring-cli";

export const SENTRY_VENDOR = {
  name: "sentry",
  baseEnv: "SENTRY_API_BASE",
  defaultBase: "https://sentry.io",
  allowedHosts: ["sentry.io", "us.sentry.io", "de.sentry.io"],
} as const;
export const SENTRY_TOKEN_ENV = "SENTRY_ALERTS_TOKEN";

type ProjectKey = "web" | "websocket" | "worker";
type Env = "dev" | "production";

// ── The definitions (plan §10.2, names corrected to what the code emits) ───────────────────────────────────────────

/**
 * Sentry metric alerts on the SDK's application metrics (`Sentry.metrics.count/distribution/gauge`). [V] The dataset and
 * aggregate syntax for application metrics are the one place to adjust if the first `--check` against the real org
 * (owner, T−7 d) reports permanent `aggregate`/`dataset` drift because Sentry normalises them differently.
 */
export const APP_METRICS_DATASET = "events_analytics_platform";
export function metricAggregate(fn: "sum" | "p95" | "max" | "min", name: string, type: "counter" | "distribution" | "gauge", unit: "none" | "millisecond" | "second"): string {
  return `${fn}(value,${name},${type},${unit})`;
}

/** Issue-alert building blocks (Sentry rule registry ids). */
const COND = {
  firstSeen: { id: "sentry.rules.conditions.first_seen_event.FirstSeenEventCondition" },
  regression: { id: "sentry.rules.conditions.regression_event.RegressionEventCondition" },
  reappeared: { id: "sentry.rules.conditions.reappeared_event.ReappearedEventCondition" },
  /** "The issue is seen more than 0 times in 1 minute": every matching event (throttled by the rule's frequency). */
  anyEvent: { id: "sentry.rules.conditions.event_frequency.EventFrequencyCondition", value: 0, interval: "1m" },
} as const;
const tagFilter = (key: string, match: "eq" | "sw" | "co", value: string) => ({ id: "sentry.rules.filters.tagged_event.TaggedEventFilter", key, match, value });
const attrFilter = (attribute: string, match: "eq" | "sw" | "co", value: string) => ({ id: "sentry.rules.filters.event_attribute.EventAttributeFilter", attribute, match, value });

export interface IssueRuleDef {
  kind: "issue";
  id: string;
  title: string;
  projects: ProjectKey[];
  envs: Env[];
  actionMatch: "all" | "any";
  filterMatch: "all" | "any";
  /** Minutes between two alerts of the same issue. */
  frequency: number;
  conditions: Record<string, unknown>[];
  filters: Record<string, unknown>[];
  why: string;
}

export interface MetricRuleDef {
  kind: "metric";
  id: string;
  title: string;
  project: ProjectKey;
  envs: Env[];
  dataset: string;
  aggregate: string;
  query: string;
  /** Minutes. */
  timeWindow: number;
  threshold: number;
  why: string;
}

export interface CronMonitorDef {
  slug: string;
  name: string;
  project: ProjectKey;
  schedule: string;
  checkinMargin: number;
  maxRuntime: number;
  /** 1 = kept first when the plan allows only a few monitors (Q7). */
  priority: number;
  why: string;
}

const BOTH: Env[] = ["dev", "production"];

export function issueRules(): IssueRuleDef[] {
  return [
    {
      kind: "issue",
      id: "new-issue",
      title: "New issue",
      projects: ["web", "websocket", "worker"],
      envs: BOTH,
      actionMatch: "all",
      filterMatch: "all",
      frequency: 30,
      conditions: [COND.firstSeen],
      filters: [],
      why: "first seen in the environment (also catches missed cron check-ins, which open issues)",
    },
    {
      kind: "issue",
      id: "webhook-errors",
      title: "Webhook errors",
      projects: ["web"],
      envs: BOTH,
      actionMatch: "all",
      filterMatch: "all",
      frequency: 30,
      conditions: [COND.anyEvent],
      filters: [tagFilter("transaction", "sw", "/api/webhook")],
      why: "any error with transaction /api/webhook/*",
    },
    {
      kind: "issue",
      id: "ops-freshness",
      title: "Ops freshness",
      projects: ["web"],
      envs: BOTH,
      actionMatch: "any",
      filterMatch: "all",
      frequency: 1440,
      conditions: [COND.firstSeen, COND.regression, COND.reappeared],
      filters: [attrFilter("message", "sw", "ops.")],
      why: "opsFreshness messages fingerprinted ops.* (backup_stale, backup_shrunk, backup_storage_high, queue_stale, scheduler_gap, db_size_*): pages once",
    },
    {
      kind: "issue",
      id: "backup-failed",
      title: "Backup job failed",
      projects: ["worker"],
      envs: BOTH,
      actionMatch: "all",
      filterMatch: "all",
      frequency: 60,
      conditions: [COND.anyEvent],
      filters: [tagFilter("kind", "eq", "BACKUP")],
      why: "any BACKUP job exception (runner tags kind); the final miss also shows on the worker-backup cron monitor",
    },
    {
      kind: "issue",
      id: "coach-openrouter",
      title: "Coach OpenRouter spend and key",
      projects: ["web"],
      envs: BOTH,
      actionMatch: "all",
      filterMatch: "any",
      frequency: 60,
      conditions: [COND.anyEvent],
      filters: [attrFilter("message", "sw", "coach.openrouter_"), attrFilter("message", "eq", "coach.breaker_tripped")],
      why: "OpenRouter key out of credits or rejected (coach.openrouter_credits / _auth), or the daily breaker tripped",
    },
  ];
}

export function metricRules(opts: { coachSpendAlertUsd: number }): MetricRuleDef[] {
  const m = metricAggregate;
  return [
    { kind: "metric", id: "error-spike", title: "Error spike", project: "web", envs: BOTH, dataset: "events", aggregate: "count()", query: "event.type:error", timeWindow: 10, threshold: 50, why: "> 50 error events in 10 min" },
    { kind: "metric", id: "api-5xx", title: "API 5xx rate", project: "web", envs: BOTH, dataset: "transactions", aggregate: "failure_rate()", query: "transaction:/api/*", timeWindow: 15, threshold: 0.01, why: "failed share of /api/* transactions > 1 % over 15 min (failure_rate counts every non-ok status, so it errs towards alerting)" },
    { kind: "metric", id: "r1-latency", title: "R1 latency", project: "web", envs: BOTH, dataset: APP_METRICS_DATASET, aggregate: m("p95", "api.duration_ms", "distribution", "millisecond"), query: "class:R1", timeWindow: 15, threshold: 200, why: "api.duration_ms{class:R1} p95 > 200 ms for 15 min" },
    // Plan §10.2 "Legacy traffic (info)" on `legacy.api_call` is deliberately absent: the middleware tombstones emit no
    // Sentry metric (P13-G, apps/web/lib/launch/legacy-tombstones.ts: the SDK would break the 2 KB middleware budget), so
    // the rule would never fire. Old-tab traffic is read from the Vercel request logs (410 + `x-rc-reload`), runbook.
    { kind: "metric", id: "coach-first-sentence", title: "Coach first sentence p95", project: "web", envs: BOTH, dataset: APP_METRICS_DATASET, aggregate: m("p95", "coach.first_sentence_ms", "distribution", "millisecond"), query: "", timeWindow: 60, threshold: 4000, why: "first sentence p95 > 4 s for 1 h" },
    { kind: "metric", id: "coach-spend", title: "Coach daily OpenRouter spend", project: "web", envs: BOTH, dataset: APP_METRICS_DATASET, aggregate: m("sum", "coach.cost_micro_usd", "distribution", "none"), query: "", timeWindow: 1440, threshold: Math.round(opts.coachSpendAlertUsd * 1_000_000), why: "OpenRouter spend of the last 24 h > 80 % of the day's breaker budget (COACH_SPEND_ALERT_USD)" },
    { kind: "metric", id: "ws-persist-fail", title: "Socket persist failures", project: "websocket", envs: BOTH, dataset: APP_METRICS_DATASET, aggregate: m("sum", "ws.persist.fail", "counter", "none"), query: "!code:[P1017,57P01,08006]", timeWindow: 5, threshold: 0, why: "ws.persist.fail > 0 for 5 min; ws.persist.reconnect is a separate metric and the transient Neon-suspend codes are excluded" },
    { kind: "metric", id: "ws-outbox-age", title: "Socket outbox age", project: "websocket", envs: BOTH, dataset: APP_METRICS_DATASET, aggregate: m("max", "ws.outbox.oldest_ms", "gauge", "millisecond"), query: "", timeWindow: 5, threshold: 60_000, why: "ws.outbox.oldest_ms > 60 s" },
    { kind: "metric", id: "ws-loop-lag", title: "Socket loop lag p99", project: "websocket", envs: BOTH, dataset: APP_METRICS_DATASET, aggregate: m("min", "ws.loop_lag_ms.p99", "gauge", "millisecond"), query: "", timeWindow: 5, threshold: 100, why: "ws.loop_lag_ms p99 > 100 ms for 5 min (every 60 s sample of the window above)" },
    { kind: "metric", id: "worker-queue-age", title: "Worker queue age (priority 80+)", project: "worker", envs: BOTH, dataset: APP_METRICS_DATASET, aggregate: m("max", "worker.queue.oldest_s", "gauge", "second"), query: 'band:"80+"', timeWindow: 10, threshold: 600, why: "oldest waiting job at priority >= 80 older than 600 s" },
    { kind: "metric", id: "worker-review-ready", title: "Review ready p95 (game ended)", project: "worker", envs: BOTH, dataset: APP_METRICS_DATASET, aggregate: m("p95", "worker.review_ready_ms", "distribution", "millisecond"), query: 'band:"80+"', timeWindow: 1440, threshold: 30_000, why: "worker.review_ready_ms{band:80+} p95 > 30 s daily (the band tag is bandOf(priority): 80+ = GAME_ENDED and above)" },
    { kind: "metric", id: "worker-analysis-failures", title: "Analysis failure rate", project: "worker", envs: BOTH, dataset: "transactions", aggregate: "failure_rate()", query: "transaction:job.analyze", timeWindow: 60, threshold: 0.05, why: "analysis jobs failing > 5 % per hour (ARCH §2.5)" },
  ];
}

export function cronMonitors(): CronMonitorDef[] {
  return [
    { slug: "worker-backup", name: "Worker backup", project: "worker", schedule: "0 21 * * *", checkinMargin: 60, maxRuntime: 60, priority: 1, why: "P13 BACKUP check-ins (D11); kept first under Q7" },
    { slug: "housekeeping", name: "Worker housekeeping", project: "worker", schedule: "0 21 * * *", checkinMargin: 60, maxRuntime: 30, priority: 2, why: "P3 HOUSEKEEPING check-ins" },
    { slug: "p10-planner", name: "P10 planner (in housekeeping)", project: "worker", schedule: "0 21 * * *", checkinMargin: 60, maxRuntime: 30, priority: 3, why: "P10 slices planned inside HOUSEKEEPING" },
    { slug: "membership-reconcile", name: "Membership reconcile (daily cron)", project: "web", schedule: "0 4 * * *", checkinMargin: 60, maxRuntime: 15, priority: 4, why: "P10 daily-cron task check-ins" },
    { slug: "trial-reminder-backstop", name: "Trial reminder backstop (daily cron)", project: "web", schedule: "0 4 * * *", checkinMargin: 60, maxRuntime: 15, priority: 5, why: "P10 daily-cron task check-ins" },
  ];
}

/** Vercel's automatic monitor for the daily cron (`automaticVercelMonitors: true` in next.config.js): observed only. */
export function isVercelDailyCronMonitor(m: { slug?: unknown; name?: unknown }): boolean {
  const s = `${String(m.slug ?? "")} ${String(m.name ?? "")}`.toLowerCase();
  return s.includes("api-cron-daily") || s.includes("api/cron/daily");
}

// ── Configuration ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface SentryConfig {
  org: string;
  projects: Record<ProjectKey, string>;
  coachSpendAlertUsd: number;
  cronLimit: number | null;
}

export function sentryConfig(env: NodeJS.ProcessEnv): SentryConfig {
  const floor = Number(env.COACH_DAILY_BUDGET_FLOOR_USD ?? 5);
  const spend = env.COACH_SPEND_ALERT_USD !== undefined ? Number(env.COACH_SPEND_ALERT_USD) : 0.8 * floor;
  if (!Number.isFinite(spend) || spend <= 0) throw new RefusedError("COACH_SPEND_ALERT_USD / COACH_DAILY_BUDGET_FLOOR_USD must be positive numbers");
  let cronLimit: number | null = null;
  if (env.SENTRY_CRON_MONITOR_LIMIT !== undefined && env.SENTRY_CRON_MONITOR_LIMIT !== "") {
    cronLimit = Number(env.SENTRY_CRON_MONITOR_LIMIT);
    if (!Number.isInteger(cronLimit) || cronLimit < 0) throw new RefusedError("SENTRY_CRON_MONITOR_LIMIT must be a whole number");
  }
  const slug = (v: string | undefined, d: string) => {
    const s = v?.trim() || d;
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(s)) throw new RefusedError(`invalid Sentry slug ${s}`);
    return s;
  };
  return {
    org: slug(env.SENTRY_ORG, "replay-chess-uf"),
    projects: {
      web: slug(env.SENTRY_PROJECT_WEB, "replay-chess-web"),
      websocket: slug(env.SENTRY_PROJECT_WS, "replay-chess-websocket"),
      worker: slug(env.SENTRY_PROJECT_WORKER, "replay-chess-worker"),
    },
    coachSpendAlertUsd: Math.round(spend * 100) / 100,
    cronLimit,
  };
}

// ── Desired payloads ────────────────────────────────────────────────────────────────────────────────────────────────

export const MANAGED_PREFIX = "RC ";
export const ruleName = (env: Env, title: string) => `${MANAGED_PREFIX}${env} · ${title}`;

interface DesiredIssueRule {
  key: string;
  project: string;
  env: Env;
  body: Record<string, unknown>;
}
interface DesiredMetricRule {
  key: string;
  env: Env;
  body: Record<string, unknown>;
}
interface DesiredMonitor {
  slug: string;
  body: Record<string, unknown>;
  skipped: boolean;
}

export function desiredSentry(cfg: SentryConfig, envs: Env[], ownerUserId: string) {
  const issues: DesiredIssueRule[] = [];
  for (const r of issueRules())
    for (const env of r.envs.filter((e) => envs.includes(e)))
      for (const p of r.projects) {
        const name = ruleName(env, r.title);
        issues.push({
          key: `${cfg.projects[p]}/${name}`,
          project: cfg.projects[p],
          env,
          body: {
            name,
            environment: env,
            actionMatch: r.actionMatch,
            filterMatch: r.filterMatch,
            frequency: r.frequency,
            conditions: r.conditions,
            filters: r.filters,
            actions: [{ id: "sentry.mail.actions.NotifyEmailAction", targetType: "Member", targetIdentifier: ownerUserId, fallthroughType: "ActiveMembers" }],
          },
        });
      }
  const metrics: DesiredMetricRule[] = [];
  for (const r of metricRules({ coachSpendAlertUsd: cfg.coachSpendAlertUsd }))
    for (const env of r.envs.filter((e) => envs.includes(e))) {
      const name = ruleName(env, r.title);
      metrics.push({
        key: name,
        env,
        body: {
          name,
          environment: env,
          projects: [cfg.projects[r.project]],
          dataset: r.dataset,
          aggregate: r.aggregate,
          query: r.query,
          timeWindow: r.timeWindow,
          thresholdType: 0,
          resolveThreshold: null,
          triggers: [{ label: "critical", alertThreshold: r.threshold, actions: [{ type: "email", targetType: "user", targetIdentifier: ownerUserId }] }],
        },
      });
    }
  const sorted = [...cronMonitors()].sort((a, b) => a.priority - b.priority);
  const monitors: DesiredMonitor[] = sorted.map((c, i) => ({
    slug: c.slug,
    skipped: cfg.cronLimit !== null && i >= cfg.cronLimit,
    body: {
      name: c.name,
      slug: c.slug,
      type: "cron_job",
      project: cfg.projects[c.project],
      config: { schedule_type: "crontab", schedule: c.schedule, checkin_margin: c.checkinMargin, max_runtime: c.maxRuntime, timezone: "UTC", failure_issue_threshold: 1, recovery_threshold: 1 },
    },
  }));
  return { issues, metrics, monitors };
}

// ── API client ──────────────────────────────────────────────────────────────────────────────────────────────────────

function nextLink(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    if (/rel="next"/.test(part) && /results="true"/.test(part)) {
      const m = /<([^>]+)>/.exec(part);
      if (m) return m[1]!;
    }
  }
  return null;
}

class SentryApi {
  constructor(
    private readonly f: GuardedFetch,
    private readonly base: string,
    private readonly token: string,
  ) {}

  private headers(json = false): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, accept: "application/json", ...(json ? { "content-type": "application/json" } : {}) };
  }

  async list(pathname: string, what: string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    let url: string | null = `${this.base}${pathname}`;
    for (let pages = 0; url && pages < 50; pages++) {
      const res: Response = await this.f(url, { headers: this.headers() });
      const link = res.headers.get("link");
      const body = await readJson(res, what);
      if (!Array.isArray(body)) throw new ApiCallError(`${what}: expected a list`);
      out.push(...(body as Record<string, unknown>[]));
      url = nextLink(link);
    }
    return out;
  }

  async send(method: "POST" | "PUT" | "DELETE", pathname: string, what: string, body?: unknown): Promise<unknown> {
    const res = await this.f(`${this.base}${pathname}`, { method, headers: this.headers(body !== undefined), body: body === undefined ? undefined : JSON.stringify(body) });
    return readJson(res, what);
  }
}

async function ownerUserId(api: SentryApi, org: string, email: string): Promise<string> {
  const members = await api.list(`/api/0/organizations/${org}/members/`, "list members");
  const want = email.trim().toLowerCase();
  const hit = members.find((m) => {
    const user = (m.user ?? {}) as Record<string, unknown>;
    return String(m.email ?? "").toLowerCase() === want || String(user.email ?? "").toLowerCase() === want;
  });
  const id = hit ? ((hit.user ?? {}) as Record<string, unknown>).id : undefined;
  if (id === undefined || id === null) throw new RefusedError("SENTRY_ALERT_EMAIL is not a member of the org (or the member has no user yet)");
  return String(id);
}

const monitorProject = (m: Record<string, unknown>): unknown => (m.project && typeof m.project === "object" ? (m.project as Record<string, unknown>).slug : m.project);

// ── Check / apply ───────────────────────────────────────────────────────────────────────────────────────────────────

interface Actual {
  rules: Map<string, Record<string, unknown>[]>;
  alertRules: Record<string, unknown>[];
  monitors: Record<string, unknown>[];
}

async function readActual(api: SentryApi, cfg: SentryConfig): Promise<Actual> {
  const rules = new Map<string, Record<string, unknown>[]>();
  for (const p of new Set(Object.values(cfg.projects))) rules.set(p, await api.list(`/api/0/projects/${cfg.org}/${p}/rules/`, `list rules of ${p}`));
  const alertRules = await api.list(`/api/0/organizations/${cfg.org}/alert-rules/`, "list metric alerts");
  const monitors = await api.list(`/api/0/organizations/${cfg.org}/monitors/`, "list cron monitors");
  return { rules, alertRules, monitors };
}

interface Plan {
  rows: Row[];
  ops: { row: Row; method: "POST" | "PUT" | "DELETE"; path: string; body?: unknown }[];
}

function plan(cfg: SentryConfig, envs: Env[], desired: ReturnType<typeof desiredSentry>, actual: Actual): Plan {
  const rows: Row[] = [];
  const ops: Plan["ops"] = [];
  const row = (kind: string, name: string, env: string, status: Row["status"], detail: string): Row => ({ vendor: "sentry", kind, name, env, status, detail });
  const managedEnvName = (name: unknown) => typeof name === "string" && envs.some((e) => name.startsWith(`${MANAGED_PREFIX}${e} · `));

  // Issue rules (per project).
  for (const [project, list] of actual.rules) {
    const want = desired.issues.filter((d) => d.project === project);
    for (const d of want) {
      const hit = list.find((a) => a.name === d.body.name);
      if (!hit) {
        const r = row("issue-rule", `${project}: ${String(d.body.name)}`, d.env, "missing", "not in Sentry");
        rows.push(r);
        ops.push({ row: r, method: "POST", path: `/api/0/projects/${cfg.org}/${project}/rules/`, body: d.body });
        continue;
      }
      const diff = diffSubset(d.body, hit);
      const r = row("issue-rule", `${project}: ${String(d.body.name)}`, d.env, diff.length ? "drift" : "ok", diff.length ? `differs: ${diff.join(", ")}` : "");
      rows.push(r);
      if (diff.length) ops.push({ row: r, method: "PUT", path: `/api/0/projects/${cfg.org}/${project}/rules/${String(hit.id)}/`, body: d.body });
    }
    for (const a of list) {
      if (!managedEnvName(a.name) || want.some((d) => d.body.name === a.name)) continue;
      const r = row("issue-rule", `${project}: ${String(a.name)}`, String(a.environment ?? ""), "extra", "managed name, not in the list");
      rows.push(r);
      ops.push({ row: r, method: "DELETE", path: `/api/0/projects/${cfg.org}/${project}/rules/${String(a.id)}/` });
    }
  }

  // Metric alerts (org level).
  for (const d of desired.metrics) {
    const hit = actual.alertRules.find((a) => a.name === d.key);
    if (!hit) {
      const r = row("metric-alert", d.key, d.env, "missing", "not in Sentry");
      rows.push(r);
      ops.push({ row: r, method: "POST", path: `/api/0/organizations/${cfg.org}/alert-rules/`, body: d.body });
      continue;
    }
    const diff = diffSubset(d.body, hit);
    const r = row("metric-alert", d.key, d.env, diff.length ? "drift" : "ok", diff.length ? `differs: ${diff.join(", ")}` : "");
    rows.push(r);
    if (diff.length) ops.push({ row: r, method: "PUT", path: `/api/0/organizations/${cfg.org}/alert-rules/${String(hit.id)}/`, body: d.body });
  }
  for (const a of actual.alertRules) {
    if (!managedEnvName(a.name) || desired.metrics.some((d) => d.key === a.name)) continue;
    const r = row("metric-alert", String(a.name), String(a.environment ?? ""), "extra", "managed name, not in the list");
    rows.push(r);
    ops.push({ row: r, method: "DELETE", path: `/api/0/organizations/${cfg.org}/alert-rules/${String(a.id)}/` });
  }

  // Cron monitors (org level; one monitor serves every environment).
  for (const d of desired.monitors) {
    const hit = actual.monitors.find((a) => a.slug === d.slug);
    if (d.skipped) {
      rows.push(row("cron-monitor", d.slug, "all", "skipped", hit ? "beyond SENTRY_CRON_MONITOR_LIMIT (exists; left alone)" : "beyond SENTRY_CRON_MONITOR_LIMIT (Q7)"));
      continue;
    }
    if (!hit) {
      const r = row("cron-monitor", d.slug, "all", "missing", "not in Sentry");
      rows.push(r);
      ops.push({ row: r, method: "POST", path: `/api/0/organizations/${cfg.org}/monitors/`, body: d.body });
      continue;
    }
    const { project, ...rest } = d.body;
    const diff = [...diffSubset(rest, hit), ...(monitorProject(hit) === project ? [] : ["project"])];
    const r = row("cron-monitor", d.slug, "all", diff.length ? "drift" : "ok", diff.length ? `differs: ${diff.join(", ")}` : "");
    rows.push(r);
    if (diff.length) ops.push({ row: r, method: "PUT", path: `/api/0/organizations/${cfg.org}/monitors/${d.slug}/`, body: d.body });
  }
  const vercel = actual.monitors.find(isVercelDailyCronMonitor);
  rows.push(
    vercel
      ? row("cron-monitor", `vercel: ${String(vercel.slug)}`, "all", "ok", "automatic Vercel monitor for /api/cron/daily (observed)")
      : row("cron-monitor", "vercel: /api/cron/daily", "all", "info", "not seen yet: created by Sentry on the first deployed run (automaticVercelMonitors)"),
  );
  return { rows, ops };
}

function printDesired(io: Io, cli: CliOptions, cfg: SentryConfig): number {
  const envs = envsOf(cli.env);
  const d = desiredSentry(cfg, envs, "<member of SENTRY_ALERT_EMAIL>");
  const rows: Row[] = [
    ...d.issues.map((i) => ({ vendor: "sentry", kind: "issue-rule", name: `${i.project}: ${String(i.body.name)}`, env: i.env, status: "planned" as const, detail: issueRules().find((r) => ruleName(i.env, r.title) === i.body.name)?.why ?? "" })),
    ...d.metrics.map((m) => ({ vendor: "sentry", kind: "metric-alert", name: m.key, env: m.env, status: "planned" as const, detail: `${String(m.body.aggregate)} ${String(m.body.query)} > ${String((m.body.triggers as { alertThreshold: number }[])[0]!.alertThreshold)} / ${String(m.body.timeWindow)} min` })),
    ...d.monitors.map((m) => ({ vendor: "sentry", kind: "cron-monitor", name: m.slug, env: "all", status: (m.skipped ? "skipped" : "planned") as Row["status"], detail: `${String((m.body.config as { schedule: string }).schedule)} UTC, margin ${String((m.body.config as { checkin_margin: number }).checkin_margin)} min` })),
  ];
  printRows(io, rows, { json: cli.json, title: `Sentry (org ${cfg.org}) — desired definitions, offline` });
  return EXIT.ok;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, io: Io = processIo): Promise<number> {
  return runCli(io, async () => {
    const cli = parseCli(argv);
    const cfg = sentryConfig(env);
    if (cli.mode === "print") return printDesired(io, cli, cfg);
    if (cli.mode === "apply") requireApply("sentry", env, SENTRY_TOKEN_ENV);
    const token = requireToken("sentry", env, SENTRY_TOKEN_ENV);
    const email = env.SENTRY_ALERT_EMAIL;
    if (!email) throw new RefusedError("SENTRY_ALERT_EMAIL is not set (the owner's Sentry login: every rule emails that member)");
    const target = resolveApiBase(SENTRY_VENDOR, env);
    const readApi = new SentryApi(guardedFetch({ target, readOnly: true }), target.base, token);
    const envs = envsOf(cli.env);
    const userId = await ownerUserId(readApi, cfg.org, email);
    const desired = desiredSentry(cfg, envs, userId);
    const first = plan(cfg, envs, desired, await readActual(readApi, cfg));

    if (cli.mode === "check") {
      printRows(io, first.rows, { json: cli.json, title: `Sentry check (org ${cfg.org}, env ${cli.env})` });
      return summarise(first.rows).drift > 0 ? EXIT.drift : EXIT.ok;
    }

    const writeApi = new SentryApi(guardedFetch({ target, readOnly: false }), target.base, token);
    const done: Row[] = [];
    for (const op of first.ops) {
      if (op.method === "DELETE" && !cli.prune) continue;
      await writeApi.send(op.method, op.path, `${op.method} ${op.row.kind} ${op.row.name}`, op.body);
      done.push({ ...op.row, status: op.method === "POST" ? "created" : op.method === "PUT" ? "updated" : "deleted" });
    }
    const after = plan(cfg, envs, desired, await readActual(readApi, cfg));
    const doneKeys = new Set(done.map((r) => `${r.kind}|${r.name}`));
    const rows = [...done, ...after.rows.filter((r) => !doneKeys.has(`${r.kind}|${r.name}`) || r.status !== "ok")];
    printRows(io, rows, { json: cli.json, title: `Sentry apply (org ${cfg.org}, env ${cli.env})` });
    // Same verdict as a --check right after: extras left without --prune still count as drift.
    return summarise(after.rows).drift > 0 ? EXIT.drift : EXIT.ok;
  });
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  void main(process.argv.slice(2)).then((code) => process.exit(code));
}
