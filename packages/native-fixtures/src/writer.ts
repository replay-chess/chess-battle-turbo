// Builds one scenario: checks every answer with the server's own schema at build time and writes the files and the
// index the apps read (README sections 1 to 3).
import { successStatusOf, type EndpointDef } from "@repo/contracts/http/endpoint";
import { HTTP_ENDPOINTS, type EndpointId } from "@repo/contracts/http/registry";
import { CoachStreamEvent } from "@repo/contracts/http/coach";
import { ERROR_STATUS, type ErrorCode } from "@repo/contracts/http/codes";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { COMMANDS } from "@repo/contracts/socket/commands";
import { SERVER_EVENTS } from "@repo/contracts/socket/registry";
import { z } from "zod";
import { DEFAULT_ERROR_MESSAGES } from "../../../apps/web/lib/api/api-error";
import { EMAIL, ME } from "./people";
import type { Script } from "./socket";
import { must, NOW_ISO, NOW_MS, TZ } from "./util";

export type Json = unknown;
export type EchoOp =
  | { op: "merge"; from: string; into: string }
  | { op: "each"; from: string; into: string; copy: string[] };
export type Scalar = string | number | boolean;
export type Route = { method: string; path: string; query?: Record<string, string>; body?: Record<string, Scalar>; file: string; then?: string[]; echo?: EchoOp[]; kind?: "sse" };
export type SocketEntry = { name: string; file: string; title: string };
export type Session = { signedIn: boolean; userRef: string | null; username: string | null; email: string | null; planSkipped: boolean };
export type SseEvent = { afterMs: number; id: string; event: string; data: Json };
export type SseBody = { events: SseEvent[]; end: "close" | "cut" };

type Where = { params?: Record<string, string>; query?: Record<string, string>; body?: Record<string, Scalar> };
type Answer = { status: number; headers?: Record<string, string>; body: Json };
type OkOptions = Where & { meta?: Json; then?: Json[]; echo?: EchoOp[]; status?: number; headers?: Record<string, string> };
type ErrorOptions = Where & { message?: string; reason?: string; details?: Record<string, Json>; fields?: Record<string, string>; retryAfterSec?: number };

export const SIGNED_IN: Session = { signedIn: true, userRef: ME.ref, username: ME.username, email: EMAIL, planSkipped: false };
export const SIGNED_OUT: Session = { signedIn: false, userRef: null, username: null, email: null, planSkipped: false };

const fillPath = (path: string, params: Record<string, string> = {}): string => path.replace(/\{(\w+)\}/g, (all, name: string) => params[name] ?? all);

function formatIssues(error: z.ZodError): string {
  return error.issues.slice(0, 6).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
}

export const ENDPOINTS: readonly EndpointDef[] = HTTP_ENDPOINTS as readonly EndpointDef[];

export function endpoint(id: string): EndpointDef {
  const def = ENDPOINTS.find((e) => e.id === id);
  if (!def) throw new Error(`no endpoint "${id}" in the registry`);
  return def;
}

/** The success schema of an endpoint's whole body. */
export function bodySchemaOf(def: EndpointDef): z.ZodType | null {
  if (!def.response) return null;
  if (def.responseFormat === "legacy" || def.responseFormat === "text") return def.response as z.ZodType;
  return z.object({ data: def.response as z.ZodType, meta: z.unknown().optional() });
}

/** The parts of a payload the schema does not know (zod drops them without a word). */
export function unknownKeys(given: Json, parsed: Json, at = ""): string[] {
  if (Array.isArray(given)) return given.flatMap((g, i) => unknownKeys(g, (parsed as Json[] | undefined)?.[i], `${at}[${i}]`));
  if (typeof given !== "object" || given === null) return [];
  const known = (parsed ?? {}) as Record<string, Json>;
  return Object.entries(given).flatMap(([k, v]) => (k in known ? unknownKeys(v, known[k], `${at}.${k}`) : [`${at}.${k}`]));
}

const SAMPLE: Record<string, Json> = { $now: NOW_MS, $c: NOW_MS, $clientMoveId: "m1" };
/** An ack with its `$` fields filled, as the app gets it. */
const filled = (v: Json): Json =>
  typeof v === "string" && v.startsWith("$")
    ? must(SAMPLE[v], `no sample for ${v}`)
    : Array.isArray(v)
      ? v.map(filled)
      : typeof v === "object" && v !== null
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filled(x)]))
        : v;

/** What is wrong with a socket script: every event, ack and expected command against the socket contracts. */
export function socketProblems(script: Script): string[] {
  const out: string[] = [];
  const commands = COMMANDS as unknown as Record<string, { payload: z.ZodType; ack: z.ZodType } | undefined>;
  const events = SERVER_EVENTS as unknown as Record<string, { schema: z.ZodType; to: readonly string[] } | undefined>;
  const test = (where: string, schema: z.ZodType | undefined, value: Json, allowed: readonly string[] = []) => {
    if (!schema) return void out.push(`${where}: not in the socket contracts`);
    const parsed = schema.safeParse(value);
    if (!parsed.success) return void out.push(`${where}: ${formatIssues(parsed.error)}`);
    const extra = unknownKeys(value, parsed.data).filter((k) => !allowed.includes(k));
    if (extra.length) out.push(`${where}: unknown ${extra.slice(0, 4).join(", ")}`);
  };
  test("hello", events["session:hello"]?.schema, script.hello);
  for (const [name, ack] of Object.entries(script.always)) test(`always ${name}`, commands[name]?.ack, filled(ack));
  let waiting: string | null = null;
  let useq = script.hello.useq;
  script.steps.forEach((step, i) => {
    const where = `step ${i} ${step.do === "wait" ? step.command : step.do === "emit" ? step.event : `ack of ${waiting}`}`;
    if (step.do === "wait") {
      const command = commands[step.command];
      if (!command) return void out.push(`${where}: not in the socket contracts`);
      waiting = step.command;
      // The script names only the fields it needs, so test those and nothing about the missing ones.
      const parsed = command.payload.safeParse(step.payload);
      const wrong = parsed.success ? [] : parsed.error.issues.filter((issue) => issue.path.length === 0 || String(issue.path[0]) in step.payload);
      if (wrong.length) out.push(`${where}: ${wrong.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`);
      if (parsed.success && unknownKeys(step.payload, parsed.data).length) out.push(`${where}: unknown ${unknownKeys(step.payload, parsed.data).join(", ")}`);
    } else if (step.do === "ack") {
      if (!waiting) return void out.push(`${where}: nothing to answer`);
      test(where, commands[waiting]?.ack, filled(step.payload));
      waiting = null;
    } else {
      const event = events[step.event];
      test(where, event?.schema, step.payload, [".useq"]);
      if (event?.to.includes("user") && (step.payload as { useq?: number }).useq !== ++useq) out.push(`${where}: useq is not the next one`);
    }
  });
  if (waiting) out.push(`the script never answers ${waiting}`);
  return out;
}

export class Scenario {
  readonly routes: Route[] = [];
  readonly sockets: SocketEntry[] = [];
  readonly files = new Map<string, Json>();
  /** Answers that do not match the server's schema. The build and the tests stop on any. */
  readonly problems: string[] = [];

  constructor(
    readonly name: string,
    readonly title: string,
    readonly parent: string | null,
    readonly session: Session = SIGNED_IN,
  ) {}

  private put(file: string, content: Json): string {
    const clash = Array.from(this.files.keys()).find((f) => f.toLowerCase() === file.toLowerCase());
    if (clash) throw new Error(`${this.name}: ${file} is written twice`);
    this.files.set(file, content);
    return file;
  }

  private fileName(method: string, path: string, where: Where, nth = 0): string {
    const q = Object.entries({ ...where.query, ...where.body }).map(([k, v]) => `__${k}=${v === "*" ? "any" : String(v).replace(/[^A-Za-z0-9.,-]/g, "-")}`).join("");
    return `${method}_${path.replace(/^\//, "").replaceAll("/", "_")}${q}${nth ? `.${nth + 1}` : ""}.json`;
  }

  private static conditions = (where: Where): Partial<Route> => ({ ...(where.query ? { query: where.query } : {}), ...(where.body ? { body: where.body } : {}) });

  private add(method: string, path: string, where: Where, answers: Answer[], extra: Partial<Route> = {}): void {
    const names = answers.map((a, i) => this.put(this.fileName(method, path, where, i), a));
    this.routes.push({ method, path, ...Scenario.conditions(where), file: names[0] as string, ...(names.length > 1 ? { then: names.slice(1) } : {}), ...extra });
  }

  /** A success answer. `data` goes into the envelope; `then` holds the answers of later calls. */
  ok(id: EndpointId, data: Json, o: OkOptions = {}): this {
    const def = endpoint(id);
    const format = def.responseFormat ?? "envelope";
    const status = o.status ?? successStatusOf(def);
    const schema = bodySchemaOf(def);
    const path = fillPath(def.path, o.params);
    const bodies = [data, ...(o.then ?? [])].map((d) => {
      if (status === 204) return null;
      const body = format === "envelope" ? { data: d, ...(o.meta === undefined ? {} : { meta: o.meta }) } : d;
      const parsed = schema?.safeParse(body);
      const extra = parsed?.success ? unknownKeys(body, parsed.data) : [];
      if (parsed && !parsed.success) this.problems.push(`${this.name}: ${id} ${path}: ${formatIssues(parsed.error)}`);
      else if (extra.length) this.problems.push(`${this.name}: ${id} ${path}: the contract has no ${extra.slice(0, 4).join(", ")}`);
      return body;
    });
    this.add(def.method, path, o, bodies.map((body) => ({ status, ...(o.headers ? { headers: o.headers } : {}), body })), o.echo ? { echo: o.echo } : {});
    return this;
  }

  /** The answer for an error, in the server's envelope and with the server's words. */
  private failure(where: string, code: ErrorCode, o: ErrorOptions): Answer {
    const details = o.reason || o.details ? { ...(o.reason ? { reason: o.reason } : {}), ...o.details } : undefined;
    const body = {
      error: {
        code,
        message: o.message ?? DEFAULT_ERROR_MESSAGES[code],
        ...(o.fields ? { fields: o.fields } : {}),
        ...(details ? { details } : {}),
        ...(o.retryAfterSec === undefined ? {} : { retryAfterSec: o.retryAfterSec }),
        requestId: "fixture",
      },
    };
    const parsed = ErrorEnvelope.safeParse(body);
    if (!parsed.success) this.problems.push(`${this.name}: ${where} error ${code}: ${formatIssues(parsed.error)}`);
    return { status: ERROR_STATUS[code], ...(o.retryAfterSec === undefined ? {} : { headers: { "retry-after": String(o.retryAfterSec) } }), body };
  }

  /** An error answer of one endpoint; `then` holds the errors of later calls. */
  error(id: EndpointId, code: ErrorCode, o: ErrorOptions & { then?: ({ code: ErrorCode } & ErrorOptions)[] } = {}): this {
    const def = endpoint(id);
    this.add(def.method, fillPath(def.path, o.params), o, [this.failure(id, code, o), ...(o.then ?? []).map((t) => this.failure(id, t.code, t))]);
    return this;
  }

  /** One error file that many endpoints share. */
  failAll(ids: readonly EndpointId[], name: string, code: ErrorCode, o: ErrorOptions = {}): this {
    return this.same(ids, name, this.failure(name, code, o));
  }

  /** Error files that many endpoints share; a repeated call gets the next one. */
  failInTurn(ids: readonly EndpointId[], errors: readonly ({ name: string; code: ErrorCode } & ErrorOptions)[]): this {
    const [file, ...then] = errors.map(({ name, code, ...o }) => this.put(`${name}.json`, this.failure(name, code, o)));
    for (const id of ids) {
      const def = endpoint(id);
      this.routes.push({ method: def.method, path: def.path, file: must(file), ...(then.length ? { then } : {}) });
    }
    return this;
  }

  /** One answer file that many endpoints share. */
  same(ids: readonly EndpointId[], name: string, answer: Answer): this {
    const file = this.put(`${name}.json`, answer);
    for (const id of ids) {
      const def = endpoint(id);
      this.routes.push({ method: def.method, path: def.path, file });
    }
    return this;
  }

  /** Anything that is not JSON (an HTML page, a file, a redirect). */
  raw(method: string, path: string, answer: Answer & { headers: Record<string, string>; body: string | null }, where: Where = {}): this {
    this.add(method, path, where, [answer]);
    return this;
  }

  /** A route answered with streams: the first call gets the first file, the next call the next one. */
  sse(id: EndpointId, names: readonly string[], where: Where = {}): this {
    const def = endpoint(id);
    const files = names.map((name) => `sse/${name}.json`);
    this.routes.push({ method: def.method, path: fillPath(def.path, where.params), ...Scenario.conditions(where), file: must(files[0]), ...(files.length > 1 ? { then: files.slice(1) } : {}), kind: "sse" });
    return this;
  }

  /** A stream file (README section 5). */
  sseFile(name: string, stream: SseBody): this {
    for (const e of stream.events) {
      const parsed = CoachStreamEvent.safeParse({ event: e.event, data: e.data });
      if (!parsed.success) this.problems.push(`${this.name}: sse/${name}.json event ${e.id}: ${formatIssues(parsed.error)}`);
    }
    this.put(`sse/${name}.json`, { status: 200, headers: { "content-type": "text/event-stream" }, ...stream });
    return this;
  }

  /** A socket script (README section 6). */
  socket(script: Script): this {
    this.problems.push(...socketProblems(script).map((p) => `${this.name}: socket/${script.name}.json ${p}`));
    this.sockets.push({ name: script.name, title: script.title, file: this.put(`socket/${script.name}.json`, script) });
    return this;
  }

  index(): Json {
    const literal = (path: string) => path.split("/").map((s) => (s.startsWith("{") ? "1" : "0")).join("");
    const weight = (r: Route) => Object.values(r.query ?? {}).reduce((n, v) => n + (v === "*" ? 1 : 10), 0) + 10 * Object.keys(r.body ?? {}).length;
    const routes = [...this.routes].sort(
      (a, b) =>
        a.method.localeCompare(b.method) ||
        a.path.split("/").length - b.path.split("/").length ||
        literal(a.path).localeCompare(literal(b.path)) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
        weight(b) - weight(a) ||
        JSON.stringify([a.query, a.body]).localeCompare(JSON.stringify([b.query, b.body])),
    );
    return { v: 1, scenario: this.name, extends: this.parent, title: this.title, now: NOW_ISO, timeZone: TZ, session: this.session, routes, sockets: this.sockets };
  }
}
