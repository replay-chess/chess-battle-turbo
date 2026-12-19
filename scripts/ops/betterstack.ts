/**
 * Better Stack Uptime monitors and status page: the D11 fallback for `uptimerobot.ts` (phase-13 plan §10.3, D11, Q9/Q10;
 * build plan P13-I). Same monitor list (`lib/uptime-monitors.ts`), same modes.
 *
 *   pnpm tsx scripts/ops/betterstack.ts --print
 *   BETTERSTACK_API_TOKEN=… pnpm tsx scripts/ops/betterstack.ts [--check] [--env production]
 *   OPS_APPLY=1 BETTERSTACK_API_TOKEN=… pnpm tsx scripts/ops/betterstack.ts --apply [--prune]
 *
 * Env (names only): BETTERSTACK_API_TOKEN (Uptime team API token), BETTERSTACK_API_BASE (default
 * https://uptime.betterstack.com; allow-list uptime.betterstack.com, or loopback). Monitors notify the team by e-mail
 * (`email: true`); who is on the team is set in Better Stack. [V] Attribute names follow Uptime API v2; the owner confirms
 * them on the first --check against the real account if the fallback is chosen.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXIT,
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
  ApiCallError,
} from "./lib/monitoring-cli";
import { MANAGED_MONITOR_PREFIX, STATUS_PAGE, monitorName, uptimeMonitors, type UptimeMonitorDef } from "./lib/uptime-monitors";

export const BETTERSTACK_VENDOR = {
  name: "betterstack",
  baseEnv: "BETTERSTACK_API_BASE",
  defaultBase: "https://uptime.betterstack.com",
  allowedHosts: ["uptime.betterstack.com"],
} as const;
export const BETTERSTACK_TOKEN_ENV = "BETTERSTACK_API_TOKEN";

export function desiredAttributes(m: UptimeMonitorDef): Record<string, unknown> {
  const base = { pronounceable_name: monitorName(m), url: m.url, check_frequency: m.intervalSec, email: true };
  return m.check.kind === "keyword" ? { ...base, monitor_type: "keyword", required_keyword: m.check.keyword } : { ...base, monitor_type: "status" };
}

type Item = { id: string; attributes: Record<string, unknown> };

class BetterStackApi {
  constructor(
    private readonly f: GuardedFetch,
    private readonly base: string,
    private readonly token: string,
  ) {}

  private headers(json: boolean): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, accept: "application/json", ...(json ? { "content-type": "application/json" } : {}) };
  }

  async list(pathname: string, what: string): Promise<Item[]> {
    const out: Item[] = [];
    let url: string | null = `${this.base}${pathname}?per_page=50`;
    for (let pages = 0; url && pages < 50; pages++) {
      const body = (await readJson(await this.f(url, { headers: this.headers(false) }), what)) as Record<string, unknown> | null;
      if (!body || !Array.isArray(body.data)) throw new ApiCallError(`${what}: expected { data: [] }`);
      out.push(...(body.data as Item[]));
      const next = ((body.pagination ?? {}) as Record<string, unknown>).next;
      url = typeof next === "string" && next ? next : null;
    }
    return out;
  }

  async send(method: "POST" | "PATCH" | "DELETE", pathname: string, what: string, body?: unknown): Promise<Item | null> {
    const res = await this.f(`${this.base}${pathname}`, { method, headers: this.headers(body !== undefined), body: body === undefined ? undefined : JSON.stringify(body) });
    const out = (await readJson(res, what)) as Record<string, unknown> | null;
    return (out?.data as Item | undefined) ?? null;
  }
}

interface Op {
  row: Row;
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
}

function planMonitors(defs: UptimeMonitorDef[], envs: string[], actual: Item[]): { rows: Row[]; ops: Op[] } {
  const rows: Row[] = [];
  const ops: Op[] = [];
  const row = (name: string, env: string, status: Row["status"], detail: string): Row => ({ vendor: "betterstack", kind: "monitor", name, env, status, detail });
  for (const d of defs) {
    const want = desiredAttributes(d);
    const name = String(want.pronounceable_name);
    const hit = actual.find((a) => a.attributes.pronounceable_name === name);
    if (!hit) {
      const r = row(name, d.env, "missing", d.url);
      rows.push(r);
      ops.push({ row: r, method: "POST", path: "/api/v2/monitors", body: want });
      continue;
    }
    const diff = diffSubset(want, hit.attributes);
    const r = row(name, d.env, diff.length ? "drift" : "ok", diff.length ? `differs: ${diff.join(", ")}` : d.url);
    rows.push(r);
    if (diff.length) ops.push({ row: r, method: "PATCH", path: `/api/v2/monitors/${hit.id}`, body: want });
  }
  const prefixes = envs.map((e) => (e === "production" ? "Replay Chess · " : "Replay Chess dev · "));
  for (const a of actual) {
    const n = String(a.attributes.pronounceable_name ?? "");
    if (!n.startsWith(MANAGED_MONITOR_PREFIX) || !prefixes.some((p) => n.startsWith(p)) || defs.some((d) => monitorName(d) === n)) continue;
    const r = row(n, n.startsWith("Replay Chess dev") ? "dev" : "production", "extra", "managed name, not in the list");
    rows.push(r);
    ops.push({ row: r, method: "DELETE", path: `/api/v2/monitors/${a.id}` });
  }
  return { rows, ops };
}

const PAGE_ATTRS = {
  company_name: STATUS_PAGE.companyName,
  company_url: STATUS_PAGE.companyUrl,
  subdomain: STATUS_PAGE.subdomain,
  custom_domain: STATUS_PAGE.customDomain,
  timezone: "UTC",
};

async function planStatusPage(api: BetterStackApi, defs: UptimeMonitorDef[], monitors: Item[]): Promise<{ rows: Row[]; ops: Op[]; pageId: string | null }> {
  const pages = await api.list("/api/v2/status-pages", "list status pages");
  const name = STATUS_PAGE.name;
  const row = (kind: string, n: string, status: Row["status"], detail: string): Row => ({ vendor: "betterstack", kind, name: n, env: "production", status, detail });
  const hit = pages.find((p) => p.attributes.subdomain === STATUS_PAGE.subdomain || p.attributes.custom_domain === STATUS_PAGE.customDomain);
  const rows: Row[] = [];
  const ops: Op[] = [];
  if (!hit) {
    const r = row("status-page", name, "missing", STATUS_PAGE.customDomain);
    return { rows: [r], ops: [{ row: r, method: "POST", path: "/api/v2/status-pages", body: PAGE_ATTRS }], pageId: null };
  }
  const diff = diffSubset(PAGE_ATTRS, hit.attributes);
  const r = row("status-page", name, diff.length ? "drift" : "ok", diff.length ? `differs: ${diff.join(", ")}` : STATUS_PAGE.customDomain);
  rows.push(r);
  if (diff.length) ops.push({ row: r, method: "PATCH", path: `/api/v2/status-pages/${hit.id}`, body: PAGE_ATTRS });

  const resources = await api.list(`/api/v2/status-pages/${hit.id}/resources`, "list status page resources");
  for (const d of defs.filter((x) => x.statusPage && x.env === "production")) {
    const mon = monitors.find((m) => m.attributes.pronounceable_name === monitorName(d));
    if (!mon) {
      rows.push(row("page-resource", d.publicName, "missing", "waiting for its monitor"));
      continue;
    }
    const on = resources.find((x) => String(x.attributes.resource_id) === mon.id && x.attributes.resource_type === "Monitor");
    if (on && on.attributes.public_name === d.publicName) {
      rows.push(row("page-resource", d.publicName, "ok", ""));
      continue;
    }
    const rr = row("page-resource", d.publicName, on ? "drift" : "missing", on ? "differs: public_name" : "not on the page");
    rows.push(rr);
    if (on) ops.push({ row: rr, method: "DELETE", path: `/api/v2/status-pages/${hit.id}/resources/${on.id}` });
    ops.push({ row: rr, method: "POST", path: `/api/v2/status-pages/${hit.id}/resources`, body: { resource_id: Number(mon.id), resource_type: "Monitor", public_name: d.publicName } });
  }
  return { rows, ops, pageId: hit.id };
}

function printDesired(io: Io, cli: CliOptions): number {
  const envs = envsOf(cli.env);
  const defs = uptimeMonitors().filter((d) => envs.includes(d.env));
  const rows: Row[] = defs.map((d) => {
    const a = desiredAttributes(d);
    return { vendor: "betterstack", kind: "monitor", name: monitorName(d), env: d.env, status: "planned", detail: `${d.url} ${String(a.monitor_type)}${a.required_keyword ? ` ${String(a.required_keyword)}` : ""} every ${d.intervalSec / 60} min` };
  });
  if (envs.includes("production"))
    rows.push({ vendor: "betterstack", kind: "status-page", name: STATUS_PAGE.name, env: "production", status: "planned", detail: `${STATUS_PAGE.customDomain}: ${defs.filter((d) => d.statusPage).map((d) => d.publicName).join(", ")}` });
  printRows(io, rows, { json: cli.json, title: "Better Stack — desired definitions, offline" });
  return EXIT.ok;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, io: Io = processIo): Promise<number> {
  return runCli(io, async () => {
    const cli = parseCli(argv);
    if (cli.mode === "print") return printDesired(io, cli);
    if (cli.mode === "apply") requireApply("betterstack", env, BETTERSTACK_TOKEN_ENV);
    const token = requireToken("betterstack", env, BETTERSTACK_TOKEN_ENV);
    const target = resolveApiBase(BETTERSTACK_VENDOR, env);
    const readApi = new BetterStackApi(guardedFetch({ target, readOnly: true }), target.base, token);
    const envs = envsOf(cli.env);
    const defs = uptimeMonitors().filter((d) => envs.includes(d.env));
    const withPage = envs.includes("production");

    const check = async () => {
      const monitors = await readApi.list("/api/v2/monitors", "list monitors");
      const m = planMonitors(defs, envs, monitors);
      const p = withPage ? await planStatusPage(readApi, defs, monitors) : { rows: [], ops: [], pageId: null };
      return { monitors: m, page: p, rows: [...m.rows, ...p.rows] };
    };
    const first = await check();
    if (cli.mode === "check") {
      printRows(io, first.rows, { json: cli.json, title: `Better Stack check (env ${cli.env})` });
      return summarise(first.rows).drift > 0 ? EXIT.drift : EXIT.ok;
    }

    const writeApi = new BetterStackApi(guardedFetch({ target, readOnly: false }), target.base, token);
    const done: Row[] = [];
    const run = async (ops: Op[]) => {
      for (const op of ops) {
        if (op.row.status === "extra" && !cli.prune) continue;
        await writeApi.send(op.method, op.path, `${op.method} ${op.row.kind} ${op.row.name}`, op.body);
        const status: Row["status"] = op.row.status === "extra" ? "deleted" : op.row.status === "missing" ? "created" : "updated";
        if (!done.some((d) => d.kind === op.row.kind && d.name === op.row.name)) done.push({ ...op.row, status });
      }
    };
    // Monitors, then the page, then the page's resources (each step needs the ids the previous one made).
    await run(first.monitors.ops);
    for (let step = 0; step < 2 && withPage; step++) {
      const mid = await check();
      if (mid.page.ops.length === 0) break;
      await run(mid.page.ops);
    }
    const after = await check();
    const doneKeys = new Set(done.map((r) => `${r.kind}|${r.name}`));
    printRows(io, [...done, ...after.rows.filter((r) => !doneKeys.has(`${r.kind}|${r.name}`) || r.status !== "ok")], {
      json: cli.json,
      title: `Better Stack apply (env ${cli.env})`,
    });
    return summarise(after.rows).drift > 0 ? EXIT.drift : EXIT.ok;
  });
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  void main(process.argv.slice(2)).then((code) => process.exit(code));
}
