/**
 * UptimeRobot monitors and the public status page `status.playchess.tech` (phase-13 plan §10.3, D11; build plan P13-I).
 * The monitor list lives in `lib/uptime-monitors.ts` and is shared with `betterstack.ts` (the D11 fallback).
 *
 *   pnpm tsx scripts/ops/uptimerobot.ts --print                                   offline listing, no key
 *   UPTIMEROBOT_API_KEY=… UPTIME_ALERT_EMAIL=… pnpm tsx scripts/ops/uptimerobot.ts [--check] [--env production]
 *   OPS_APPLY=1 UPTIMEROBOT_API_KEY=… UPTIME_ALERT_EMAIL=… pnpm tsx scripts/ops/uptimerobot.ts --apply [--prune]
 *
 * Env (names only): UPTIMEROBOT_API_KEY (the account's Main API key; read-only keys cannot --apply), UPTIME_ALERT_EMAIL
 * (the alert contact every monitor notifies; must already exist and be verified in UptimeRobot), UPTIMEROBOT_API_BASE
 * (default https://api.uptimerobot.com; allow-list api.uptimerobot.com, or loopback).
 *
 * API v2 (every call is a form-encoded POST to /v2/<method>; reads are getMonitors, getAlertContacts, getPSPs and
 * getAccountDetails, the only calls --check sends). [V] keyword_type 2 = "alert when the keyword does not exist", and
 * newPSP's `custom_domain` parameter: the owner confirms both on the first --check against the real account (T−10 d).
 * The status page is created only for production monitors; with `--env dev` it is left alone.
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
import { MANAGED_MONITOR_PREFIX, STATUS_PAGE, monitorName, uptimeMonitors, type UptimeMonitorDef } from "./lib/uptime-monitors";

export const UPTIMEROBOT_VENDOR = {
  name: "uptimerobot",
  baseEnv: "UPTIMEROBOT_API_BASE",
  defaultBase: "https://api.uptimerobot.com",
  allowedHosts: ["api.uptimerobot.com"],
} as const;
export const UPTIMEROBOT_TOKEN_ENV = "UPTIMEROBOT_API_KEY";
const READ_METHODS = new Set(["getMonitors", "getAlertContacts", "getPSPs", "getAccountDetails"]);

/** UptimeRobot monitor types and keyword options (API v2). */
export const UR = { typeHttp: 1, typeKeyword: 2, keywordAlertWhenMissing: 2, keywordCaseSensitive: 0 } as const;

export function desiredMonitorFields(m: UptimeMonitorDef): Record<string, unknown> {
  const base = { friendly_name: monitorName(m), url: m.url, interval: m.intervalSec };
  return m.check.kind === "keyword"
    ? { ...base, type: UR.typeKeyword, keyword_type: UR.keywordAlertWhenMissing, keyword_case_type: UR.keywordCaseSensitive, keyword_value: m.check.keyword }
    : { ...base, type: UR.typeHttp };
}

class UptimeRobotApi {
  constructor(
    private readonly f: GuardedFetch,
    private readonly base: string,
    private readonly key: string,
  ) {}

  async call(method: string, params: Record<string, string | number> = {}): Promise<Record<string, unknown>> {
    const form = new URLSearchParams({ api_key: this.key, format: "json" });
    for (const [k, v] of Object.entries(params)) form.set(k, String(v));
    const res = await this.f(`${this.base}/v2/${method}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "cache-control": "no-cache" },
      body: form.toString(),
    });
    const body = (await readJson(res, method)) as Record<string, unknown> | null;
    if (!body || body.stat !== "ok") {
      const e = (body?.error ?? {}) as Record<string, unknown>;
      throw new ApiCallError(`${method}: ${String(e.type ?? "fail")} ${String(e.message ?? "")}`.trim());
    }
    return body;
  }

  async monitors(): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (let offset = 0, pages = 0; pages < 50; pages++) {
      const body = await this.call("getMonitors", { offset, limit: 50, alert_contacts: 1 });
      const rows = Array.isArray(body.monitors) ? (body.monitors as Record<string, unknown>[]) : [];
      out.push(...rows);
      const p = (body.pagination ?? {}) as Record<string, unknown>;
      offset += rows.length;
      if (rows.length === 0 || offset >= Number(p.total ?? 0)) break;
    }
    return out;
  }
}

interface Op {
  row: Row;
  method: string;
  params: Record<string, string | number>;
}

function contactParam(contactId: string): string {
  return `${contactId}_0_0`;
}

function planMonitors(defs: UptimeMonitorDef[], envs: string[], actual: Record<string, unknown>[], contactId: string): { rows: Row[]; ops: Op[] } {
  const rows: Row[] = [];
  const ops: Op[] = [];
  const row = (kind: string, name: string, env: string, status: Row["status"], detail: string): Row => ({ vendor: "uptimerobot", kind, name, env, status, detail });
  for (const d of defs) {
    const want = desiredMonitorFields(d);
    const name = String(want.friendly_name);
    const hit = actual.find((a) => a.friendly_name === name);
    const createParams = { ...(want as Record<string, string | number>), alert_contacts: contactParam(contactId) };
    if (!hit) {
      const r = row("monitor", name, d.env, "missing", `${d.url}`);
      rows.push(r);
      ops.push({ row: r, method: "newMonitor", params: createParams });
      continue;
    }
    const diff = diffSubset(want, hit);
    const contacts = Array.isArray(hit.alert_contacts) ? (hit.alert_contacts as Record<string, unknown>[]) : [];
    if (!contacts.some((c) => String(c.id) === contactId)) diff.push("alert_contacts");
    const r = row("monitor", name, d.env, diff.length ? "drift" : "ok", diff.length ? `differs: ${diff.join(", ")}` : d.url);
    rows.push(r);
    if (!diff.length) continue;
    if (diff.includes("type")) {
      // The type of a monitor cannot be edited: delete and create again.
      ops.push({ row: r, method: "deleteMonitor", params: { id: String(hit.id) } });
      ops.push({ row: r, method: "newMonitor", params: createParams });
    } else {
      const { type: _type, ...editable } = want;
      void _type;
      ops.push({ row: r, method: "editMonitor", params: { id: String(hit.id), ...(editable as Record<string, string | number>), alert_contacts: contactParam(contactId) } });
    }
  }
  const prefixes = envs.map((e) => (e === "production" ? "Replay Chess · " : "Replay Chess dev · "));
  for (const a of actual) {
    const n = String(a.friendly_name ?? "");
    if (!n.startsWith(MANAGED_MONITOR_PREFIX) || !prefixes.some((p) => n.startsWith(p)) || defs.some((d) => monitorName(d) === n)) continue;
    const r = row("monitor", n, n.startsWith("Replay Chess dev") ? "dev" : "production", "extra", "managed name, not in the list");
    rows.push(r);
    ops.push({ row: r, method: "deleteMonitor", params: { id: String(a.id) } });
  }
  return { rows, ops };
}

function planStatusPage(defs: UptimeMonitorDef[], monitors: Record<string, unknown>[], psps: Record<string, unknown>[]): { rows: Row[]; ops: Op[] } {
  const onPage = defs.filter((d) => d.statusPage && d.env === "production");
  const ids = onPage.map((d) => monitors.find((m) => m.friendly_name === monitorName(d))?.id).filter((x) => x !== undefined).map(String);
  const name = STATUS_PAGE.name;
  const row = (status: Row["status"], detail: string): Row => ({ vendor: "uptimerobot", kind: "status-page", name, env: "production", status, detail });
  const hit = psps.find((p) => p.friendly_name === name);
  const params = { friendly_name: name, monitors: ids.join("-"), custom_domain: STATUS_PAGE.customDomain };
  if (ids.length < onPage.length) {
    // Monitors are still missing (check mode before an apply): the page cannot be compared yet.
    return { rows: [row(hit ? "drift" : "missing", `waiting for ${onPage.length - ids.length} monitor(s)`)], ops: [] };
  }
  if (!hit) {
    const r = row("missing", `${STATUS_PAGE.customDomain}: ${onPage.map((d) => d.publicName).join(", ")}`);
    return { rows: [r], ops: [{ row: r, method: "newPSP", params: { type: 1, ...params } }] };
  }
  const have = (Array.isArray(hit.monitors) ? (hit.monitors as unknown[]) : []).map(String).sort();
  const diff: string[] = [];
  if (have.join("-") !== [...ids].sort().join("-")) diff.push("monitors");
  if (String(hit.custom_url ?? "") !== STATUS_PAGE.customDomain) diff.push("custom_domain");
  const r = row(diff.length ? "drift" : "ok", diff.length ? `differs: ${diff.join(", ")}` : STATUS_PAGE.customDomain);
  return { rows: [r], ops: diff.length ? [{ row: r, method: "editPSP", params: { id: String(hit.id), ...params } }] : [] };
}

async function resolveContact(api: UptimeRobotApi, email: string): Promise<string> {
  const body = await api.call("getAlertContacts");
  const list = Array.isArray(body.alert_contacts) ? (body.alert_contacts as Record<string, unknown>[]) : [];
  const hit = list.find((c) => Number(c.type) === 2 && String(c.value ?? "").toLowerCase() === email.trim().toLowerCase());
  if (!hit) throw new RefusedError("UPTIME_ALERT_EMAIL is not an e-mail alert contact of the account (add and verify it in UptimeRobot first)");
  return String(hit.id);
}

function printDesired(io: Io, cli: CliOptions): number {
  const envs = envsOf(cli.env);
  const defs = uptimeMonitors().filter((d) => envs.includes(d.env));
  const rows: Row[] = defs.map((d) => ({
    vendor: "uptimerobot",
    kind: "monitor",
    name: monitorName(d),
    env: d.env,
    status: "planned",
    detail: `${d.url} ${d.check.kind === "keyword" ? `keyword ${d.check.keyword}` : "HTTP 2xx"} every ${d.intervalSec / 60} min`,
  }));
  if (envs.includes("production"))
    rows.push({ vendor: "uptimerobot", kind: "status-page", name: STATUS_PAGE.name, env: "production", status: "planned", detail: `${STATUS_PAGE.customDomain}: ${defs.filter((d) => d.statusPage).map((d) => d.publicName).join(", ")}` });
  printRows(io, rows, { json: cli.json, title: "UptimeRobot — desired definitions, offline" });
  return EXIT.ok;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, io: Io = processIo): Promise<number> {
  return runCli(io, async () => {
    const cli = parseCli(argv);
    if (cli.mode === "print") return printDesired(io, cli);
    if (cli.mode === "apply") requireApply("uptimerobot", env, UPTIMEROBOT_TOKEN_ENV);
    const key = requireToken("uptimerobot", env, UPTIMEROBOT_TOKEN_ENV);
    const email = env.UPTIME_ALERT_EMAIL;
    if (!email) throw new RefusedError("UPTIME_ALERT_EMAIL is not set (the alert contact every monitor notifies)");
    const target = resolveApiBase(UPTIMEROBOT_VENDOR, env);
    const isRead = (_m: string, u: URL) => READ_METHODS.has(u.pathname.split("/").pop() ?? "");
    const readApi = new UptimeRobotApi(guardedFetch({ target, readOnly: true, isRead }), target.base, key);
    const envs = envsOf(cli.env);
    const defs = uptimeMonitors().filter((d) => envs.includes(d.env));
    const withPage = envs.includes("production");
    const contactId = await resolveContact(readApi, email);

    const check = async () => {
      const monitors = await readApi.monitors();
      const m = planMonitors(defs, envs, monitors, contactId);
      const p = withPage ? planStatusPage(defs, monitors, ((await readApi.call("getPSPs")).psps ?? []) as Record<string, unknown>[]) : { rows: [], ops: [] };
      return { monitors: m, page: p, rows: [...m.rows, ...p.rows] };
    };
    const first = await check();
    if (cli.mode === "check") {
      printRows(io, first.rows, { json: cli.json, title: `UptimeRobot check (env ${cli.env})` });
      return summarise(first.rows).drift > 0 ? EXIT.drift : EXIT.ok;
    }

    const writeApi = new UptimeRobotApi(guardedFetch({ target, readOnly: false, isRead }), target.base, key);
    const done: Row[] = [];
    const run = async (ops: Op[]) => {
      for (const op of ops) {
        if (op.row.status === "extra" && !cli.prune) continue;
        await writeApi.call(op.method, op.params);
        const status: Row["status"] = op.method.startsWith("new") ? (op.row.status === "drift" ? "updated" : "created") : op.method.startsWith("edit") ? "updated" : op.row.status === "extra" ? "deleted" : "updated";
        if (!done.some((d) => d.kind === op.row.kind && d.name === op.row.name)) done.push({ ...op.row, status });
      }
    };
    // Monitors first: the status page needs their ids.
    await run(first.monitors.ops);
    const mid = await check();
    await run(mid.page.ops);
    const after = await check();
    const doneKeys = new Set(done.map((r) => `${r.kind}|${r.name}`));
    printRows(io, [...done, ...after.rows.filter((r) => !doneKeys.has(`${r.kind}|${r.name}`) || r.status !== "ok")], {
      json: cli.json,
      title: `UptimeRobot apply (env ${cli.env})`,
    });
    return summarise(after.rows).drift > 0 ? EXIT.drift : EXIT.ok;
  });
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  void main(process.argv.slice(2)).then((code) => process.exit(code));
}
