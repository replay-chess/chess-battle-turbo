/**
 * Local HTTP fake for the ops scripts (phase-13 plan §10, interface check R5): a loopback-only server that records
 * every request and answers from routes the caller installs, plus stateful simulators of the three monitoring APIs the
 * P13 scripts talk to (Sentry, UptimeRobot v2, Better Stack Uptime v2). Nothing here ever reaches the internet.
 *
 * Used by the tests of `scripts/ops/{sentry-alerts,uptimerobot,betterstack}.ts` (owner P13-I) and imported, never
 * edited, by P13-H (`dns.ts`: Cloudflare) and P13-D3 (preflight live checks: Vercel, Neon, RDAP, OpenRouter usage), which
 * install their own routes with `fake.on(...)`.
 *
 *   In tests:     const fake = await startFakeApi();            // 127.0.0.1, port 0 (the OS picks one)
 *                 installSentryFake(fake); …; await fake.close();
 *   Harness runs: pnpm tsx scripts/ops/lib/fake-api.ts --port 6925 --vendors sentry,uptimerobot,betterstack
 *                 GET /__fake/requests lists the recorded requests, DELETE /__fake/requests clears them,
 *                 GET /__fake/state dumps the simulators' state.
 *
 * The server binds 127.0.0.1 only (refuses any other host). `guardFetchToLoopback()` wraps `globalThis.fetch` so a test
 * can assert that no request of the code under test left loopback.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── Core server ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

export interface RecordedRequest {
  seq: number;
  method: string;
  /** Path without the query string. */
  path: string;
  query: Record<string, string>;
  /** Lower-case header names. */
  headers: Record<string, string>;
  rawBody: string;
  /** JSON or form-urlencoded bodies parsed; anything else null. */
  body: unknown;
  /** The route that answered (its pattern), or null when no route matched (404). */
  matched: string | null;
  status: number;
}

export interface FakeRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  rawBody: string;
  /** The server's own origin (`http://127.0.0.1:<port>`), for absolute links such as pagination. */
  origin: string;
}

export interface FakeResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type FakeHandler = (req: FakeRequest) => FakeResponse | Promise<FakeResponse>;

export interface FakeApi {
  /** `http://127.0.0.1:<port>` */
  readonly url: string;
  readonly port: number;
  readonly requests: RecordedRequest[];
  /** Install a route. `pattern` matches the path: `:name` captures one segment, a trailing `*` the rest. Later wins. */
  on(method: string, pattern: string, handler: FakeHandler): void;
  /** Requests whose method is not GET/HEAD (and, for RPC-style APIs, whose path the caller says is a write). */
  writes(isWrite?: (r: RecordedRequest) => boolean): RecordedRequest[];
  clearRequests(): void;
  /** Named state blobs the simulators register (dumped by GET /__fake/state). */
  readonly state: Map<string, unknown>;
  close(): Promise<void>;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

interface Route {
  method: string;
  pattern: string;
  regex: RegExp;
  keys: string[];
  handler: FakeHandler;
}

function compile(pattern: string): { regex: RegExp; keys: string[] } {
  const keys: string[] = [];
  const src = pattern
    .split("/")
    .map((seg) => {
      if (seg === "*") {
        keys.push("rest");
        return "(.*)";
      }
      if (seg.startsWith(":")) {
        keys.push(seg.slice(1));
        return "([^/]+)";
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return { regex: new RegExp(`^${src}$`), keys };
}

function parseBody(raw: string, contentType: string): unknown {
  if (!raw) return null;
  if (contentType.includes("application/json")) {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (contentType.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  return null;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = body === undefined || body === null ? "" : typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json",
    ...headers,
  });
  res.end(text);
}

export async function startFakeApi(opts: { port?: number; host?: string } = {}): Promise<FakeApi> {
  const host = opts.host ?? "127.0.0.1";
  if (host !== "127.0.0.1") throw new Error(`fake-api binds 127.0.0.1 only (asked for ${host})`);
  const routes: Route[] = [];
  const requests: RecordedRequest[] = [];
  const state = new Map<string, unknown>();
  let seq = 0;
  let origin = "";

  const server: Server = createServer((req, res) => {
    void (async () => {
      const rawBody = await readBody(req);
      const u = new URL(req.url ?? "/", origin);
      const method = (req.method ?? "GET").toUpperCase();
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k.toLowerCase()] = v;
      const query = Object.fromEntries(u.searchParams);

      // Introspection endpoints (harness runs); not recorded.
      if (u.pathname === "/__fake/requests") {
        if (method === "DELETE") {
          requests.length = 0;
          return send(res, 204, null);
        }
        return send(res, 200, requests);
      }
      if (u.pathname === "/__fake/state") return send(res, 200, Object.fromEntries(state));

      const record: RecordedRequest = {
        seq: ++seq,
        method,
        path: u.pathname,
        query,
        headers,
        rawBody,
        body: parseBody(rawBody, headers["content-type"] ?? ""),
        matched: null,
        status: 404,
      };
      requests.push(record);

      for (let i = routes.length - 1; i >= 0; i--) {
        const r = routes[i]!;
        if (r.method !== "*" && r.method !== method) continue;
        const m = r.regex.exec(u.pathname);
        if (!m) continue;
        const params: Record<string, string> = {};
        r.keys.forEach((k, j) => (params[k] = decodeURIComponent(m[j + 1] ?? "")));
        try {
          const out = await r.handler({ method, path: u.pathname, params, query, headers, body: record.body, rawBody, origin });
          record.matched = r.pattern;
          record.status = out.status ?? 200;
          return send(res, record.status, out.body ?? null, out.headers);
        } catch (err) {
          record.matched = r.pattern;
          record.status = 500;
          return send(res, 500, { error: "fake handler threw", detail: err instanceof Error ? err.message : String(err) });
        }
      }
      return send(res, 404, { error: "no fake route", method, path: u.pathname });
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, host, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;

  return {
    url: origin,
    port,
    requests,
    state,
    on(method, pattern, handler) {
      const { regex, keys } = compile(pattern);
      routes.push({ method: method.toUpperCase(), pattern, regex, keys, handler });
    },
    writes(isWrite) {
      return requests.filter(isWrite ?? ((r) => r.method !== "GET" && r.method !== "HEAD"));
    },
    clearRequests() {
      requests.length = 0;
    },
    close() {
      return new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}

// ── Loopback guard for tests ────────────────────────────────────────────────────────────────────────────────────────

export interface FetchGuard {
  /** Every URL fetch was called with while the guard was installed. */
  readonly urls: string[];
  /** URLs refused because their host was not loopback. */
  readonly refused: string[];
  restore(): void;
}

/** Wraps globalThis.fetch: any request whose host is not loopback is refused (throws) and recorded. */
export function guardFetchToLoopback(): FetchGuard {
  const original = globalThis.fetch;
  const urls: string[] = [];
  const refused: string[] = [];
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    urls.push(href);
    const host = new URL(href).hostname;
    if (!isLoopbackHost(host)) {
      refused.push(href);
      throw new Error(`fetch to a non-loopback host refused in tests: ${host}`);
    }
    return original(input, init);
  }) as typeof fetch;
  return {
    urls,
    refused,
    restore() {
      globalThis.fetch = original;
    },
  };
}

// ── Helpers shared by the simulators ────────────────────────────────────────────────────────────────────────────────

function bearer(req: FakeRequest): string | null {
  const h = req.headers.authorization ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1]! : null;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

// ── Sentry simulator ────────────────────────────────────────────────────────────────────────────────────────────────

export interface SentryFakeState {
  org: string;
  projects: string[];
  members: { id: string; email: string; user: { id: string; email: string } }[];
  /** Issue alert rules per project slug. */
  rules: Record<string, Record<string, unknown>[]>;
  alertRules: Record<string, unknown>[];
  monitors: Record<string, unknown>[];
  pageSize: number;
  nextId: number;
}

/** Link header in Sentry's format: `<url>; rel="previous"; results="false"; cursor="…", <url>; rel="next"; …`. */
function sentryPage<T>(req: FakeRequest, all: T[], pageSize: number): FakeResponse {
  const offset = Number((req.query.cursor ?? "0:0:0").split(":")[1] ?? 0) || 0;
  const page = all.slice(offset, offset + pageSize);
  const hasNext = offset + pageSize < all.length;
  const base = `${req.origin}${req.path}`;
  const nextCursor = `0:${offset + pageSize}:0`;
  const prevCursor = `0:${Math.max(0, offset - pageSize)}:1`;
  const link =
    `<${base}?cursor=${prevCursor}>; rel="previous"; results="${offset > 0}"; cursor="${prevCursor}", ` +
    `<${base}?cursor=${nextCursor}>; rel="next"; results="${hasNext}"; cursor="${nextCursor}"`;
  return { status: 200, body: page, headers: { link } };
}

/**
 * Sentry REST API (the subset `sentry-alerts.ts` uses): org members, project issue-alert rules, org metric alert rules,
 * org cron monitors. Responses carry extra server-side fields (ids, dates, condition names) like the real API, so a
 * client that compares whole objects instead of the fields it owns would see false drift.
 */
export function installSentryFake(
  fake: FakeApi,
  init: { org?: string; projects?: string[]; ownerEmail?: string; pageSize?: number } = {},
): SentryFakeState {
  const st: SentryFakeState = {
    org: init.org ?? "replay-chess-uf",
    projects: init.projects ?? ["replay-chess-web", "replay-chess-websocket", "replay-chess-worker"],
    members: [
      { id: "m-1", email: init.ownerEmail ?? "owner@example.test", user: { id: "1001", email: init.ownerEmail ?? "owner@example.test" } },
      { id: "m-2", email: "someone-else@example.test", user: { id: "1002", email: "someone-else@example.test" } },
    ],
    rules: {},
    alertRules: [],
    monitors: [],
    pageSize: init.pageSize ?? 100,
    nextId: 1,
  };
  for (const p of st.projects) st.rules[p] = [];
  fake.state.set("sentry", st);

  const guard = (req: FakeRequest, org: string, project?: string): FakeResponse | null => {
    if (!bearer(req)) return { status: 401, body: { detail: "Authentication credentials were not provided." } };
    if (org !== st.org) return { status: 404, body: { detail: "The requested resource does not exist" } };
    if (project !== undefined && !st.projects.includes(project)) return { status: 404, body: { detail: "The requested resource does not exist" } };
    return null;
  };
  const enrichConditions = (list: unknown): unknown =>
    Array.isArray(list) ? list.map((c) => ({ ...asRecord(c), name: `condition ${String(asRecord(c).id ?? "")}` })) : list;

  fake.on("GET", "/api/0/organizations/:org/members/", (req) => guard(req, req.params.org!) ?? sentryPage(req, st.members, st.pageSize));

  // Issue alert rules
  fake.on("GET", "/api/0/projects/:org/:project/rules/", (req) => guard(req, req.params.org!, req.params.project!) ?? sentryPage(req, st.rules[req.params.project!]!, st.pageSize));
  fake.on("POST", "/api/0/projects/:org/:project/rules/", (req) => {
    const g = guard(req, req.params.org!, req.params.project!);
    if (g) return g;
    const b = asRecord(req.body);
    if (typeof b.name !== "string" || !Array.isArray(b.actions) || b.actions.length === 0) return { status: 400, body: { detail: "name and actions are required" } };
    const row = { ...clone(b), id: String(st.nextId++), conditions: enrichConditions(b.conditions), dateCreated: new Date(0).toISOString(), status: "active", projects: [req.params.project!] };
    st.rules[req.params.project!]!.push(row);
    return { status: 201, body: row };
  });
  fake.on("PUT", "/api/0/projects/:org/:project/rules/:id/", (req) => {
    const g = guard(req, req.params.org!, req.params.project!);
    if (g) return g;
    const list = st.rules[req.params.project!]!;
    const i = list.findIndex((r) => r.id === req.params.id);
    if (i < 0) return { status: 404, body: { detail: "not found" } };
    const b = asRecord(req.body);
    list[i] = { ...list[i], ...clone(b), id: req.params.id!, conditions: enrichConditions(b.conditions ?? list[i]!.conditions) };
    return { status: 200, body: list[i] };
  });
  fake.on("DELETE", "/api/0/projects/:org/:project/rules/:id/", (req) => {
    const g = guard(req, req.params.org!, req.params.project!);
    if (g) return g;
    const list = st.rules[req.params.project!]!;
    const i = list.findIndex((r) => r.id === req.params.id);
    if (i < 0) return { status: 404, body: { detail: "not found" } };
    list.splice(i, 1);
    return { status: 202, body: null };
  });

  // Metric alert rules
  fake.on("GET", "/api/0/organizations/:org/alert-rules/", (req) => guard(req, req.params.org!) ?? sentryPage(req, st.alertRules, st.pageSize));
  fake.on("POST", "/api/0/organizations/:org/alert-rules/", (req) => {
    const g = guard(req, req.params.org!);
    if (g) return g;
    const b = asRecord(req.body);
    const projects = Array.isArray(b.projects) ? (b.projects as string[]) : [];
    if (typeof b.name !== "string" || !projects.every((p) => st.projects.includes(p))) return { status: 400, body: { detail: "invalid alert rule" } };
    // The real API echoes thresholds as numbers and adds ids to triggers and actions.
    const triggers = (Array.isArray(b.triggers) ? b.triggers : []).map((t, ti) => ({
      ...asRecord(t),
      id: `${st.nextId}-${ti}`,
      actions: (Array.isArray(asRecord(t).actions) ? (asRecord(t).actions as unknown[]) : []).map((a, ai) => ({ ...asRecord(a), id: `${st.nextId}-${ti}-${ai}` })),
    }));
    const row = { ...clone(b), triggers, id: String(st.nextId++), dateCreated: new Date(0).toISOString(), status: 0 };
    st.alertRules.push(row);
    return { status: 201, body: row };
  });
  fake.on("PUT", "/api/0/organizations/:org/alert-rules/:id/", (req) => {
    const g = guard(req, req.params.org!);
    if (g) return g;
    const i = st.alertRules.findIndex((r) => r.id === req.params.id);
    if (i < 0) return { status: 404, body: { detail: "not found" } };
    st.alertRules[i] = { ...st.alertRules[i], ...clone(asRecord(req.body)), id: req.params.id! };
    return { status: 200, body: st.alertRules[i] };
  });
  fake.on("DELETE", "/api/0/organizations/:org/alert-rules/:id/", (req) => {
    const g = guard(req, req.params.org!);
    if (g) return g;
    const i = st.alertRules.findIndex((r) => r.id === req.params.id);
    if (i < 0) return { status: 404, body: { detail: "not found" } };
    st.alertRules.splice(i, 1);
    return { status: 204, body: null };
  });

  // Cron monitors (the response carries `project` as the project slug and `status`, like the real list).
  fake.on("GET", "/api/0/organizations/:org/monitors/", (req) => guard(req, req.params.org!) ?? sentryPage(req, st.monitors, st.pageSize));
  fake.on("POST", "/api/0/organizations/:org/monitors/", (req) => {
    const g = guard(req, req.params.org!);
    if (g) return g;
    const b = asRecord(req.body);
    if (typeof b.slug !== "string" || st.monitors.some((m) => m.slug === b.slug)) return { status: 400, body: { detail: "slug missing or taken" } };
    if (typeof b.project !== "string" || !st.projects.includes(b.project)) return { status: 400, body: { detail: "unknown project" } };
    const row = { ...clone(b), id: `mon-${st.nextId++}`, status: "active", dateCreated: new Date(0).toISOString() };
    st.monitors.push(row);
    return { status: 201, body: row };
  });
  fake.on("PUT", "/api/0/organizations/:org/monitors/:slug/", (req) => {
    const g = guard(req, req.params.org!);
    if (g) return g;
    const i = st.monitors.findIndex((m) => m.slug === req.params.slug);
    if (i < 0) return { status: 404, body: { detail: "not found" } };
    const b = asRecord(req.body);
    st.monitors[i] = { ...st.monitors[i], ...clone(b), config: { ...asRecord(st.monitors[i]!.config), ...asRecord(b.config) } };
    return { status: 200, body: st.monitors[i] };
  });
  fake.on("DELETE", "/api/0/organizations/:org/monitors/:slug/", (req) => {
    const g = guard(req, req.params.org!);
    if (g) return g;
    const i = st.monitors.findIndex((m) => m.slug === req.params.slug);
    if (i < 0) return { status: 404, body: { detail: "not found" } };
    st.monitors.splice(i, 1);
    return { status: 202, body: null };
  });
  return st;
}

// ── UptimeRobot v2 simulator (RPC style: every call is a form-encoded POST to /v2/<method>) ────────────────────────

export interface UptimeRobotFakeState {
  monitors: Record<string, unknown>[];
  psps: Record<string, unknown>[];
  alertContacts: { id: string; type: number; value: string; friendly_name: string; status: number }[];
  pageLimit: number;
  nextId: number;
}

export const UPTIMEROBOT_WRITE_METHODS = new Set(["newMonitor", "editMonitor", "deleteMonitor", "newPSP", "editPSP", "deletePSP"]);

export function installUptimeRobotFake(fake: FakeApi, init: { ownerEmail?: string; pageLimit?: number } = {}): UptimeRobotFakeState {
  const st: UptimeRobotFakeState = {
    monitors: [],
    psps: [],
    alertContacts: [
      { id: "0993765", type: 2, value: init.ownerEmail ?? "owner@example.test", friendly_name: "Owner", status: 2 },
      { id: "0993766", type: 2, value: "spare@example.test", friendly_name: "Spare", status: 2 },
    ],
    pageLimit: init.pageLimit ?? 50,
    nextId: 777000001,
  };
  fake.state.set("uptimerobot", st);
  const fail = (type: string, message: string): FakeResponse => ({ status: 200, body: { stat: "fail", error: { type, message } } });

  const monitorFields = (b: Record<string, unknown>, row: Record<string, unknown>) => {
    for (const k of ["friendly_name", "url", "type", "keyword_type", "keyword_case_type", "keyword_value", "interval", "timeout"]) {
      if (b[k] === undefined) continue;
      row[k] = ["type", "keyword_type", "keyword_case_type", "interval", "timeout"].includes(k) ? Number(b[k]) : String(b[k]);
    }
    if (typeof b.alert_contacts === "string") {
      row.alert_contacts = b.alert_contacts
        .split("-")
        .filter(Boolean)
        .map((s) => {
          const [id, threshold, recurrence] = s.split("_");
          const c = st.alertContacts.find((a) => a.id === id);
          return { id, value: c?.value ?? "", type: c?.type ?? 2, threshold: Number(threshold ?? 0), recurrence: Number(recurrence ?? 0) };
        });
    }
  };

  fake.on("POST", "/v2/:method", (req) => {
    const b = asRecord(req.body);
    if (typeof b.api_key !== "string" || b.api_key.length === 0) return fail("missing_parameter", "api_key parameter is missing.");
    switch (req.params.method) {
      case "getAccountDetails":
        return { body: { stat: "ok", account: { email: st.alertContacts[0]!.value, monitor_limit: 50, monitor_interval: 5, up_monitors: st.monitors.length } } };
      case "getAlertContacts":
        return { body: { stat: "ok", offset: 0, limit: 50, total: st.alertContacts.length, alert_contacts: st.alertContacts } };
      case "getMonitors": {
        const offset = Number(b.offset ?? 0);
        const limit = Math.min(Number(b.limit ?? 50), st.pageLimit);
        const withContacts = String(b.alert_contacts ?? "0") === "1";
        const rows = st.monitors.slice(offset, offset + limit).map((m) => {
          const r = clone(m);
          if (!withContacts) delete r.alert_contacts;
          return { ...r, status: 2, create_datetime: 0 };
        });
        return { body: { stat: "ok", pagination: { offset, limit, total: st.monitors.length }, monitors: rows } };
      }
      case "newMonitor": {
        if (!b.friendly_name || !b.url || !b.type) return fail("missing_parameter", "friendly_name, url and type are required.");
        if (Number(b.type) === 2 && (!b.keyword_type || !b.keyword_value)) return fail("missing_parameter", "keyword monitors need keyword_type and keyword_value.");
        if (st.monitors.some((m) => m.url === b.url && m.type === Number(b.type) && m.keyword_value === (b.keyword_value ?? undefined)))
          return fail("already_exists", "monitor already exists.");
        const row: Record<string, unknown> = { id: st.nextId++, interval: 300, alert_contacts: [] };
        monitorFields(b, row);
        st.monitors.push(row);
        return { body: { stat: "ok", monitor: { id: row.id, status: 1 } } };
      }
      case "editMonitor": {
        const row = st.monitors.find((m) => String(m.id) === String(b.id));
        if (!row) return fail("not_found", "monitor not found.");
        if (b.type !== undefined && Number(b.type) !== row.type) return fail("invalid_parameter", "type cannot be edited.");
        monitorFields(b, row);
        return { body: { stat: "ok", monitor: { id: row.id } } };
      }
      case "deleteMonitor": {
        const i = st.monitors.findIndex((m) => String(m.id) === String(b.id));
        if (i < 0) return fail("not_found", "monitor not found.");
        st.monitors.splice(i, 1);
        return { body: { stat: "ok", monitor: { id: Number(b.id) } } };
      }
      case "getPSPs":
        return { body: { stat: "ok", pagination: { offset: 0, limit: 50, total: st.psps.length }, psps: clone(st.psps) } };
      case "newPSP": {
        if (!b.friendly_name || !b.monitors) return fail("missing_parameter", "friendly_name and monitors are required.");
        const row: Record<string, unknown> = { id: st.nextId++, friendly_name: String(b.friendly_name), standard_url: `https://stats.uptimerobot.com/fake${st.nextId}` };
        row.monitors = String(b.monitors).split("-").map(Number);
        row.custom_url = typeof b.custom_domain === "string" ? b.custom_domain : "";
        st.psps.push(row);
        return { body: { stat: "ok", psp: { id: row.id } } };
      }
      case "editPSP": {
        const row = st.psps.find((p) => String(p.id) === String(b.id));
        if (!row) return fail("not_found", "psp not found.");
        if (b.friendly_name !== undefined) row.friendly_name = String(b.friendly_name);
        if (b.monitors !== undefined) row.monitors = String(b.monitors).split("-").map(Number);
        if (b.custom_domain !== undefined) row.custom_url = String(b.custom_domain);
        return { body: { stat: "ok", psp: { id: row.id } } };
      }
      case "deletePSP": {
        const i = st.psps.findIndex((p) => String(p.id) === String(b.id));
        if (i < 0) return fail("not_found", "psp not found.");
        st.psps.splice(i, 1);
        return { body: { stat: "ok", psp: { id: Number(b.id) } } };
      }
      default:
        return fail("invalid_method", `unknown method ${req.params.method}`);
    }
  });
  return st;
}

// ── Better Stack Uptime v2 simulator (JSON:API style) ──────────────────────────────────────────────────────────────

export interface BetterStackFakeState {
  monitors: { id: string; type: "monitor"; attributes: Record<string, unknown> }[];
  statusPages: { id: string; type: "status_page"; attributes: Record<string, unknown> }[];
  resources: Record<string, { id: string; type: "status_page_resource"; attributes: Record<string, unknown> }[]>;
  perPage: number;
  nextId: number;
}

export function installBetterStackFake(fake: FakeApi, init: { perPage?: number } = {}): BetterStackFakeState {
  const st: BetterStackFakeState = { monitors: [], statusPages: [], resources: {}, perPage: init.perPage ?? 50, nextId: 200001 };
  fake.state.set("betterstack", st);
  const unauth = (req: FakeRequest): FakeResponse | null => (bearer(req) ? null : { status: 401, body: { errors: "Invalid Team API token" } });
  const page = <T>(req: FakeRequest, all: T[]): FakeResponse => {
    const p = Math.max(1, Number(req.query.page ?? 1));
    const per = Math.min(Number(req.query.per_page ?? st.perPage), st.perPage);
    const rows = all.slice((p - 1) * per, p * per);
    const next = p * per < all.length ? `${req.origin}${req.path}?page=${p + 1}&per_page=${per}` : null;
    return { body: { data: rows, pagination: { first: `${req.origin}${req.path}?page=1`, last: null, prev: null, next } } };
  };
  const MONITOR_DEFAULTS = { status: "up", paused: false, regions: ["us", "eu", "as", "au"], http_method: "get", request_timeout: 30 };

  fake.on("GET", "/api/v2/monitors", (req) => unauth(req) ?? page(req, st.monitors));
  fake.on("POST", "/api/v2/monitors", (req) => {
    const u = unauth(req);
    if (u) return u;
    const b = asRecord(req.body);
    if (typeof b.url !== "string" || typeof b.monitor_type !== "string") return { status: 422, body: { errors: { url: ["is required"] } } };
    if (b.monitor_type === "keyword" && typeof b.required_keyword !== "string") return { status: 422, body: { errors: { required_keyword: ["is required"] } } };
    const row = { id: String(st.nextId++), type: "monitor" as const, attributes: { ...MONITOR_DEFAULTS, ...clone(b) } };
    st.monitors.push(row);
    return { status: 201, body: { data: row } };
  });
  fake.on("PATCH", "/api/v2/monitors/:id", (req) => {
    const u = unauth(req);
    if (u) return u;
    const row = st.monitors.find((m) => m.id === req.params.id);
    if (!row) return { status: 404, body: { errors: "Resource not found" } };
    row.attributes = { ...row.attributes, ...clone(asRecord(req.body)) };
    return { body: { data: row } };
  });
  fake.on("DELETE", "/api/v2/monitors/:id", (req) => {
    const u = unauth(req);
    if (u) return u;
    const i = st.monitors.findIndex((m) => m.id === req.params.id);
    if (i < 0) return { status: 404, body: { errors: "Resource not found" } };
    st.monitors.splice(i, 1);
    return { status: 204, body: null };
  });

  fake.on("GET", "/api/v2/status-pages", (req) => unauth(req) ?? page(req, st.statusPages));
  fake.on("POST", "/api/v2/status-pages", (req) => {
    const u = unauth(req);
    if (u) return u;
    const b = asRecord(req.body);
    if (typeof b.company_name !== "string" || typeof b.subdomain !== "string") return { status: 422, body: { errors: { subdomain: ["is required"] } } };
    const row = { id: String(st.nextId++), type: "status_page" as const, attributes: { timezone: "UTC", ...clone(b) } };
    st.statusPages.push(row);
    st.resources[row.id] = [];
    return { status: 201, body: { data: row } };
  });
  fake.on("PATCH", "/api/v2/status-pages/:id", (req) => {
    const u = unauth(req);
    if (u) return u;
    const row = st.statusPages.find((p) => p.id === req.params.id);
    if (!row) return { status: 404, body: { errors: "Resource not found" } };
    row.attributes = { ...row.attributes, ...clone(asRecord(req.body)) };
    return { body: { data: row } };
  });
  fake.on("GET", "/api/v2/status-pages/:id/resources", (req) => {
    const u = unauth(req);
    if (u) return u;
    const list = st.resources[req.params.id!];
    return list ? page(req, list) : { status: 404, body: { errors: "Resource not found" } };
  });
  fake.on("POST", "/api/v2/status-pages/:id/resources", (req) => {
    const u = unauth(req);
    if (u) return u;
    const list = st.resources[req.params.id!];
    if (!list) return { status: 404, body: { errors: "Resource not found" } };
    const b = asRecord(req.body);
    if (!st.monitors.some((m) => m.id === String(b.resource_id))) return { status: 422, body: { errors: { resource_id: ["not found"] } } };
    const row = { id: String(st.nextId++), type: "status_page_resource" as const, attributes: { ...clone(b), resource_id: Number(b.resource_id) } };
    list.push(row);
    return { status: 201, body: { data: row } };
  });
  fake.on("DELETE", "/api/v2/status-pages/:id/resources/:rid", (req) => {
    const u = unauth(req);
    if (u) return u;
    const list = st.resources[req.params.id!];
    const i = list ? list.findIndex((r) => r.id === req.params.rid) : -1;
    if (!list || i < 0) return { status: 404, body: { errors: "Resource not found" } };
    list.splice(i, 1);
    return { status: 204, body: null };
  });
  return st;
}

// ── CLI (harness runs) ──────────────────────────────────────────────────────────────────────────────────────────────

async function cli(argv: string[]): Promise<void> {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const port = Number(arg("--port") ?? 6925);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`--port must be 1024-65535 (got ${String(arg("--port"))})`);
  const vendors = (arg("--vendors") ?? "sentry,uptimerobot,betterstack").split(",").filter(Boolean);
  const fake = await startFakeApi({ port });
  for (const v of vendors) {
    if (v === "sentry") installSentryFake(fake);
    else if (v === "uptimerobot") installUptimeRobotFake(fake);
    else if (v === "betterstack") installBetterStackFake(fake);
    else throw new Error(`unknown vendor ${v} (sentry, uptimerobot, betterstack)`);
  }
  process.stdout.write(`fake-api listening on ${fake.url} (vendors: ${vendors.join(", ") || "none"})\n`);
  const stop = () => void fake.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  cli(process.argv.slice(2)).catch((err: unknown) => {
    process.stderr.write(`fake-api: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  });
}
