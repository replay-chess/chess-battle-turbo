/**
 * Cloudflare DNS records of the zone `playchess.tech`, with a diff and a typed confirmation (phase-13 plan §7.8, §7.12,
 * §12.1 `dns` row; build plan P13-H). The window step: `dns.ts set ws-chess A 132.226.190.10 --ttl 60 --apply`.
 *
 *   pnpm tsx scripts/ops/dns.ts get [<name>] [--type A] [--json]                    read; flags proxied Vercel/Clerk records
 *   pnpm tsx scripts/ops/dns.ts set <name> <type> <content> [--ttl 60|auto] [--priority 10] [--proxied] [--apply]
 *   pnpm tsx scripts/ops/dns.ts delete <name> <type> [<content>] [--apply]
 *
 * Default is a DRY RUN: the current records are read and the planned change is printed as a diff (create / update /
 * no-op / delete). `--apply` writes, and only with ALL of: OPS_APPLY=1, CLOUDFLARE_DNS_TOKEN (an API token scoped to
 * Zone.DNS:Edit on this zone only, kept on the owner's laptop), a zone in ALLOWED_ZONES (the API's zone name is checked,
 * whatever CLOUDFLARE_ZONE says), an allow-listed API host (api.cloudflare.com, or loopback for the local fake), and the
 * confirmation line typed exactly (`--yes` only where the plan says the owner already typed it, e.g. a scripted window).
 *
 * Rules (§7.8 "DNS only unless noted"):
 *   - `proxied=true` is REFUSED for every Vercel and Clerk record (by name: `@`, `www`, `next`, `_vercel`, `clerk`,
 *     `accounts`, `clkmail`, `clk._domainkey`, `clk2._domainkey`; and by content: a Vercel or Clerk target), in a dry run
 *     too. Proxying them breaks Vercel's certificates and Clerk's domain checks. `get` reports any such record that is
 *     proxied today (exit 1).
 *   - Every other record is DNS only unless `--proxied` is passed (the R2 `media` record is created by R2's custom-domain
 *     setup, proxied, not by this script).
 *   - `set` on A / AAAA / CNAME replaces the single record of that name and type (two or more → refused: delete first);
 *     on MX / TXT / CAA / SRV it adds the value unless an identical one exists (these names hold several values).
 *   - A TTL is 60..86400 seconds or `auto` (Cloudflare's 1); a proxied record is always `auto`.
 * Env (names only): CLOUDFLARE_DNS_TOKEN, CLOUDFLARE_API_BASE (default https://api.cloudflare.com/client/v4),
 * CLOUDFLARE_ZONE (default playchess.tech; must be in ALLOWED_ZONES), OPS_APPLY. The token is never printed.
 * Exit codes (as the monitoring scripts): 0 done / nothing to do, 1 a violation found by `get`, 2 refused or usage,
 * 3 API error.
 */
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  ApiCallError,
  EXIT,
  RefusedError,
  type GuardedFetch,
  type Io,
  guardedFetch,
  processIo,
  readJson,
  requireApply,
  requireToken,
  resolveApiBase,
  runCli,
} from "./lib/monitoring-cli";

export const CLOUDFLARE_VENDOR = {
  name: "cloudflare",
  baseEnv: "CLOUDFLARE_API_BASE",
  defaultBase: "https://api.cloudflare.com/client/v4",
  allowedHosts: ["api.cloudflare.com"],
} as const;
export const CLOUDFLARE_TOKEN_ENV = "CLOUDFLARE_DNS_TOKEN";
/** The only zones this script may read or change. */
export const ALLOWED_ZONES: readonly string[] = ["playchess.tech"];
export const DEFAULT_ZONE = "playchess.tech";

/** Record names (relative to the zone; `@` = apex) served by Vercel or Clerk: never proxied (§7.8). */
export const NEVER_PROXIED_NAMES: readonly string[] = ["@", "www", "next", "_vercel", "clerk", "accounts", "clkmail", "clk._domainkey", "clk2._domainkey"];
/** Targets that mark a Vercel or Clerk record whatever its name. */
const NEVER_PROXIED_CONTENT = [/vercel-dns(-\d+)?\.com\.?$/i, /\.vercel\.app\.?$/i, /(^|\.)clerk\.services\.?$/i, /(^|\.)clerk\.accounts\.dev\.?$/i, /^216\.198\.79\.1$/, /^76\.76\.21\.21$/];
export const RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "CAA", "SRV"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
const SINGLE_VALUE: ReadonlySet<RecordType> = new Set(["A", "AAAA", "CNAME"]);
const PROXIABLE: ReadonlySet<RecordType> = new Set(["A", "AAAA", "CNAME"]);

export interface DnsRecord {
  id?: string;
  type: RecordType;
  /** Fully qualified (`ws-chess.playchess.tech`, the apex is `playchess.tech`), as the API returns it. */
  name: string;
  content: string;
  /** 1 = auto. */
  ttl: number;
  proxied: boolean;
  priority?: number;
}

export type Change =
  | { op: "create"; after: DnsRecord }
  | { op: "update"; before: DnsRecord; after: DnsRecord; fields: string[] }
  | { op: "delete"; before: DnsRecord }
  | { op: "noop"; before: DnsRecord };

/** `ws-chess`, `ws-chess.playchess.tech`, `@` or the apex → the fully qualified, lower-case name in `zone`. */
export function fqdn(name: string, zone: string): string {
  const n = name.trim().toLowerCase().replace(/\.$/, "");
  if (n === "@" || n === zone) return zone;
  if (n.endsWith(`.${zone}`)) return n;
  if (!/^[a-z0-9_*]([a-z0-9_.-]*[a-z0-9_])?$/.test(n)) throw new RefusedError(`not a record name: ${name}`);
  return `${n}.${zone}`;
}

/** The name relative to the zone (`@` for the apex). */
export function relName(name: string, zone: string): string {
  const n = name.toLowerCase().replace(/\.$/, "");
  return n === zone ? "@" : n.endsWith(`.${zone}`) ? n.slice(0, -zone.length - 1) : n;
}

/** True for a Vercel or Clerk record (by name or by target): it must stay DNS only. */
export function mustStayDnsOnly(r: Pick<DnsRecord, "name" | "content">, zone: string): boolean {
  return NEVER_PROXIED_NAMES.includes(relName(r.name, zone)) || NEVER_PROXIED_CONTENT.some((re) => re.test(r.content.trim()));
}

export function parseTtl(raw: string | undefined): number {
  if (raw === undefined || raw === "auto") return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 60 || n > 86_400) throw new RefusedError("--ttl takes 60..86400 seconds or auto");
  return n;
}

function validContent(type: RecordType, content: string): void {
  if (!content.trim()) throw new RefusedError("the record content is empty");
  if (/[\r\n]/.test(content)) throw new RefusedError("the record content contains a line break");
  if (type === "A" && !/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(content)) throw new RefusedError(`not an IPv4 address: ${content}`);
  if (type === "AAAA" && !/^[0-9a-f:]+$/i.test(content)) throw new RefusedError(`not an IPv6 address: ${content}`);
  if ((type === "CNAME" || type === "MX") && !/^[a-z0-9_]([a-z0-9_.-]*[a-z0-9])?\.?$/i.test(content)) throw new RefusedError(`not a host name: ${content}`);
}

/** Builds the desired record of `set`, applying the proxied rules (refusals happen here, before any network call). */
export function desiredRecord(input: { name: string; type: string; content: string; ttl?: string; proxied: boolean; priority?: string }, zone: string): DnsRecord {
  const type = input.type.toUpperCase() as RecordType;
  if (!(RECORD_TYPES as readonly string[]).includes(type)) throw new RefusedError(`record type ${input.type} is not one of ${RECORD_TYPES.join(", ")}`);
  const name = fqdn(input.name, zone);
  const content = input.content.trim();
  validContent(type, content);
  if (input.proxied) {
    if (mustStayDnsOnly({ name, content }, zone)) {
      throw new RefusedError(`proxied=true refused for ${relName(name, zone)} (${type} ${content}): Vercel and Clerk records stay DNS only (plan §7.8)`);
    }
    if (!PROXIABLE.has(type)) throw new RefusedError(`a ${type} record cannot be proxied`);
  }
  const rec: DnsRecord = { type, name, content, ttl: input.proxied ? 1 : parseTtl(input.ttl), proxied: input.proxied };
  if (type === "MX") {
    const p = Number(input.priority ?? "10");
    if (!Number.isInteger(p) || p < 0 || p > 65_535) throw new RefusedError("--priority takes 0..65535");
    rec.priority = p;
  }
  return rec;
}

const sameContent = (a: string, b: string) => a.trim().replace(/\.$/, "").toLowerCase() === b.trim().replace(/\.$/, "").toLowerCase();

/** The change `set` makes against the current records of that name (any type). */
export function planSet(desired: DnsRecord, current: readonly DnsRecord[]): Change[] {
  const sameType = current.filter((r) => r.type === desired.type && r.name === desired.name);
  if (SINGLE_VALUE.has(desired.type)) {
    // A CNAME cannot sit beside other records of the same name; an A/AAAA cannot sit beside a CNAME.
    const clash = current.filter((r) => r.name === desired.name && r.type !== desired.type && (desired.type === "CNAME" || r.type === "CNAME"));
    if (clash.length) throw new RefusedError(`${desired.name} already has ${clash.map((r) => r.type).join(", ")} record(s): delete them first`);
    if (sameType.length > 1) throw new RefusedError(`${desired.name} has ${sameType.length} ${desired.type} records: delete the extra ones first`);
    const before = sameType[0];
    if (!before) return [{ op: "create", after: desired }];
    const fields = (["content", "ttl", "proxied"] as const).filter((f) => (f === "content" ? !sameContent(before.content, desired.content) : before[f] !== desired[f]));
    return fields.length ? [{ op: "update", before, after: { ...desired, id: before.id }, fields }] : [{ op: "noop", before }];
  }
  const same = sameType.find((r) => sameContent(r.content, desired.content) && (desired.priority === undefined || r.priority === desired.priority));
  if (!same) return [{ op: "create", after: desired }];
  return same.ttl === desired.ttl ? [{ op: "noop", before: same }] : [{ op: "update", before: same, after: { ...desired, id: same.id }, fields: ["ttl"] }];
}

/** The deletions `delete` makes (all records of that name and type, or only the one with `content`). */
export function planDelete(name: string, type: RecordType, content: string | undefined, current: readonly DnsRecord[]): Change[] {
  return current.filter((r) => r.name === name && r.type === type && (content === undefined || sameContent(r.content, content))).map((before) => ({ op: "delete" as const, before }));
}

function show(r: DnsRecord, zone: string): string {
  const ttl = r.ttl === 1 ? "auto" : `${r.ttl}s`;
  return `${relName(r.name, zone)} ${r.type} ${r.priority !== undefined ? `${r.priority} ` : ""}${r.content} ttl=${ttl} ${r.proxied ? "PROXIED" : "dns-only"}`;
}

export function renderChanges(changes: readonly Change[], zone: string): string[] {
  return changes.map((c) => {
    switch (c.op) {
      case "create":
        return `+ create  ${show(c.after, zone)}`;
      case "update":
        return `~ update  ${show(c.before, zone)}\n          → ${show(c.after, zone)}   (${c.fields.join(", ")})`;
      case "delete":
        return `- delete  ${show(c.before, zone)}`;
      case "noop":
        return `= no-op   ${show(c.before, zone)} (already as wanted)`;
    }
  });
}

/** The literal line the owner types before `--apply` writes (runbooks quote it). */
export function confirmationLine(changes: readonly Change[], zone: string): string {
  const n = changes.filter((c) => c.op !== "noop").length;
  return `apply ${n} dns change${n === 1 ? "" : "s"} to ${zone}`;
}

// ── API ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

type Envelope = { success?: boolean; errors?: { code?: number; message?: string }[]; result?: unknown; result_info?: { page?: number; total_pages?: number } };

function unwrap(body: unknown, what: string): Envelope {
  const e = (body ?? {}) as Envelope;
  if (e.success !== true) throw new ApiCallError(`${what}: ${(e.errors ?? []).map((x) => `${x.code ?? ""} ${x.message ?? ""}`.trim()).join("; ") || "success=false"}`);
  return e;
}

function toRecord(raw: Record<string, unknown>): DnsRecord | null {
  const type = String(raw.type ?? "").toUpperCase();
  if (!(RECORD_TYPES as readonly string[]).includes(type)) return null;
  return {
    id: String(raw.id ?? ""),
    type: type as RecordType,
    name: String(raw.name ?? "").toLowerCase(),
    content: String(raw.content ?? ""),
    ttl: Number(raw.ttl ?? 1),
    proxied: raw.proxied === true,
    ...(raw.priority !== undefined && raw.priority !== null ? { priority: Number(raw.priority) } : {}),
  };
}

export class CloudflareDns {
  constructor(
    private readonly f: GuardedFetch,
    private readonly base: string,
    private readonly token: string,
  ) {}

  private headers(json = false): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, ...(json ? { "content-type": "application/json" } : {}) };
  }

  /** The zone id of `zone`; refuses a zone outside ALLOWED_ZONES and an id whose name differs. */
  async zoneId(zone: string): Promise<string> {
    if (!ALLOWED_ZONES.includes(zone)) throw new RefusedError(`zone ${zone} is not in the allow-list (${ALLOWED_ZONES.join(", ")})`);
    const res = await this.f(`${this.base}/zones?name=${encodeURIComponent(zone)}`, { headers: this.headers() });
    const e = unwrap(await readJson(res, "list zones"), "list zones");
    const zones = (Array.isArray(e.result) ? e.result : []) as { id?: string; name?: string }[];
    const z = zones.find((x) => x.name === zone);
    if (!z?.id) throw new RefusedError(`zone ${zone} is not visible to this token`);
    return z.id;
  }

  async records(zoneId: string, filter: { name?: string; type?: RecordType } = {}): Promise<DnsRecord[]> {
    const out: DnsRecord[] = [];
    for (let page = 1; page <= 50; page++) {
      const q = new URLSearchParams({ per_page: "100", page: String(page) });
      if (filter.name) q.set("name", filter.name);
      if (filter.type) q.set("type", filter.type);
      const res = await this.f(`${this.base}/zones/${encodeURIComponent(zoneId)}/dns_records?${q}`, { headers: this.headers() });
      const e = unwrap(await readJson(res, "list dns records"), "list dns records");
      for (const raw of (Array.isArray(e.result) ? e.result : []) as Record<string, unknown>[]) {
        const r = toRecord(raw);
        if (r) out.push(r);
      }
      if ((e.result_info?.total_pages ?? 1) <= page) break;
    }
    return out;
  }

  async apply(zoneId: string, c: Change): Promise<void> {
    const body = (r: DnsRecord) => JSON.stringify({ type: r.type, name: r.name, content: r.content, ttl: r.ttl, proxied: r.proxied, ...(r.priority !== undefined ? { priority: r.priority } : {}) });
    const root = `${this.base}/zones/${encodeURIComponent(zoneId)}/dns_records`;
    if (c.op === "create") unwrap(await readJson(await this.f(root, { method: "POST", headers: this.headers(true), body: body(c.after) }), "create record"), "create record");
    else if (c.op === "update") unwrap(await readJson(await this.f(`${root}/${encodeURIComponent(c.before.id ?? "")}`, { method: "PATCH", headers: this.headers(true), body: body(c.after) }), "update record"), "update record");
    else if (c.op === "delete") unwrap(await readJson(await this.f(`${root}/${encodeURIComponent(c.before.id ?? "")}`, { method: "DELETE", headers: this.headers() }), "delete record"), "delete record");
  }
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DnsIo extends Io {
  /** Reads one typed line (the confirmation); absent → stdin when it is a TTY, else refused. */
  ask?(prompt: string): Promise<string>;
}

async function ttyAsk(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) throw new RefusedError("the confirmation needs a terminal (or --yes after the owner typed it in the runbook)");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}

const USAGE = "usage: dns.ts get [<name>] [--type T] [--json] | set <name> <type> <content> [--ttl n|auto] [--priority n] [--proxied] [--apply] [--yes] | delete <name> <type> [<content>] [--apply] [--yes]";

function parseArgs(argv: readonly string[]): { positional: string[]; flags: Set<string>; values: Map<string, string> } {
  const withValue = new Set(["--type", "--ttl", "--priority"]);
  const bare = new Set(["--apply", "--yes", "--proxied", "--json"]);
  const positional: string[] = [];
  const flags = new Set<string>();
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (withValue.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new RefusedError(`${a} needs a value`);
      values.set(a, v);
    } else if (bare.has(a)) flags.add(a);
    else if (a.startsWith("--")) throw new RefusedError(`unknown option ${a} (${USAGE})`);
    else positional.push(a);
  }
  return { positional, flags, values };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, io: DnsIo = processIo): Promise<number> {
  return runCli(io, async () => {
    const [command, ...rest] = argv;
    if (command !== "get" && command !== "set" && command !== "delete") throw new RefusedError(USAGE);
    const { positional, flags, values } = parseArgs(rest);
    const zone = (env.CLOUDFLARE_ZONE ?? DEFAULT_ZONE).trim().toLowerCase();
    if (!ALLOWED_ZONES.includes(zone)) throw new RefusedError(`zone ${zone} is not in the allow-list (${ALLOWED_ZONES.join(", ")})`);
    const apply = flags.has("--apply");
    if (command === "get" && apply) throw new RefusedError("get is read-only");

    // Everything that can be refused offline is refused before a token is read or a request is sent.
    let desired: DnsRecord | null = null;
    let delTarget: { name: string; type: RecordType; content?: string } | null = null;
    if (command === "set") {
      if (positional.length !== 3) throw new RefusedError(USAGE);
      desired = desiredRecord({ name: positional[0]!, type: positional[1]!, content: positional[2]!, ttl: values.get("--ttl"), proxied: flags.has("--proxied"), priority: values.get("--priority") }, zone);
    } else if (command === "delete") {
      if (positional.length < 2 || positional.length > 3) throw new RefusedError(USAGE);
      const type = positional[1]!.toUpperCase();
      if (!(RECORD_TYPES as readonly string[]).includes(type)) throw new RefusedError(`record type ${positional[1]} is not one of ${RECORD_TYPES.join(", ")}`);
      delTarget = { name: fqdn(positional[0]!, zone), type: type as RecordType, ...(positional[2] ? { content: positional[2] } : {}) };
    }
    if (apply) requireApply("cloudflare", env, CLOUDFLARE_TOKEN_ENV);
    const token = requireToken("cloudflare", env, CLOUDFLARE_TOKEN_ENV);
    const target = resolveApiBase(CLOUDFLARE_VENDOR, env);
    const readApi = new CloudflareDns(guardedFetch({ target, readOnly: true }), target.base, token);
    const zoneId = await readApi.zoneId(zone);

    if (command === "get") {
      const typeRaw = values.get("--type")?.toUpperCase();
      if (typeRaw && !(RECORD_TYPES as readonly string[]).includes(typeRaw)) throw new RefusedError(`--type takes ${RECORD_TYPES.join(", ")}`);
      const recs = await readApi.records(zoneId, { ...(positional[0] ? { name: fqdn(positional[0], zone) } : {}), ...(typeRaw ? { type: typeRaw as RecordType } : {}) });
      const bad = recs.filter((r) => r.proxied && mustStayDnsOnly(r, zone));
      if (flags.has("--json")) io.out(JSON.stringify({ zone, records: recs.map((r) => ({ type: r.type, name: r.name, content: r.content, ttl: r.ttl, proxied: r.proxied, ...(r.priority !== undefined ? { priority: r.priority } : {}) })), violations: bad.map((r) => show(r, zone)) }, null, 2));
      else {
        io.out(`dns ${zone}: ${recs.length} record(s)`);
        for (const r of recs) io.out(`  ${show(r, zone)}${r.proxied && mustStayDnsOnly(r, zone) ? "   ← VIOLATION: Vercel/Clerk records must be DNS only" : ""}`);
      }
      return bad.length ? EXIT.drift : EXIT.ok;
    }

    const name = desired ? desired.name : delTarget!.name;
    const current = await readApi.records(zoneId, { name });
    const changes = desired ? planSet(desired, current) : planDelete(delTarget!.name, delTarget!.type, delTarget!.content, current);
    io.out(`dns ${zone}: ${command} ${relName(name, zone)} (${apply ? "APPLY" : "dry run"})`);
    io.out("current:");
    if (!current.length) io.out("  (no record of that name)");
    for (const r of current) io.out(`  ${show(r, zone)}`);
    io.out("planned:");
    if (!changes.length) io.out("  (nothing matches: no change)");
    for (const line of renderChanges(changes, zone)) io.out(`  ${line}`);
    const writes = changes.filter((c) => c.op !== "noop");
    if (!apply) {
      io.out(writes.length ? `dry run: ${writes.length} change(s) planned; run again with --apply (OPS_APPLY=1, ${CLOUDFLARE_TOKEN_ENV}) to write` : "dry run: nothing to change");
      return EXIT.ok;
    }
    if (!writes.length) {
      io.out("nothing to change");
      return EXIT.ok;
    }
    const line = confirmationLine(changes, zone);
    if (!flags.has("--yes")) {
      const typed = (await (io.ask ?? ttyAsk)(`Type exactly "${line}" to continue: `)).trim();
      if (typed !== line) throw new RefusedError("confirmation not given: nothing was changed");
    }
    const writeApi = new CloudflareDns(guardedFetch({ target, readOnly: false }), target.base, token);
    for (const c of writes) {
      await writeApi.apply(zoneId, c);
      io.out(`  done: ${renderChanges([c], zone)[0]!.split("\n")[0]}`);
    }
    const after = await readApi.records(zoneId, { name });
    const remaining = desired ? planSet(desired, after).filter((c) => c.op !== "noop") : planDelete(delTarget!.name, delTarget!.type, delTarget!.content, after);
    if (remaining.length) throw new ApiCallError(`after the writes ${remaining.length} change(s) are still pending`);
    io.out(`applied ${writes.length} change(s); re-read shows the record(s) as wanted`);
    return EXIT.ok;
  });
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  void main(process.argv.slice(2)).then((code) => process.exit(code));
}
