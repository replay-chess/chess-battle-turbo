/**
 * OCI Always Free arithmetic and quota check (phase-13 plan §7.7, D18, §14.4).
 *
 * The tenancy must stay inside the Always Free A1 allowance: 4 OCPUs and 24 GB of memory across every A1 instance,
 * and 200 GB of block storage (boot volumes + block volumes). After P13 the pool is exactly full: the production
 * socket box (1 OCPU / 6 GB / 50 GB), the dev box (1 / 6 / 50) and the new worker VM (2 / 12 / 50). Nothing on Oracle
 * may cost money (CLAUDE.md), so every script that creates something checks this first and refuses otherwise.
 *
 * Pure functions over the JSON the `oci` CLI prints, plus a small CLI used by scripts/ops/oci-create-worker.sh and
 * scripts/ops/oci-quotas.sh (it reads files only; it never calls `oci` itself):
 *
 *   tsx scripts/ops/oci-free-tier.ts capacity --instances <json> --boot-volumes <json> [--block-volumes <json>]
 *                                             [--add-ocpus 2 --add-memory 12 --add-storage 50]
 *   tsx scripts/ops/oci-free-tier.ts instance --instance <json>      (an existing VM matches the worker VM's shape)
 *   tsx scripts/ops/oci-free-tier.ts quotas --quotas <json>          (the policies hold the expected statements)
 *   tsx scripts/ops/oci-free-tier.ts statements                       (the expected statements as a JSON array)
 *
 * Exit: 0 ok · 1 the check failed (reasons printed) · 2 usage or unreadable input.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

/** The Always Free allowance for Ampere A1 compute and block storage. */
export const A1_FREE = { ocpus: 4, memoryGb: 24, storageGb: 200 } as const;

/** The production worker VM (phase-13 plan §7.7). */
export const WORKER_VM = {
  displayName: "replay-chess-worker",
  shape: "VM.Standard.A1.Flex",
  ocpus: 2,
  memoryGb: 12,
  bootGb: 50,
  privateIp: "10.42.0.30",
} as const;

/** Lifecycle states that no longer hold capacity. */
const GONE = new Set(["TERMINATED", "TERMINATING"]);

/**
 * The quota policy D18 asks for: every compute core and memory family zeroed, then A1 set to the free allowance (a
 * later `set` overrides an earlier `zero` for its own quota name). The OCI quota grammar is
 * `zero <family> quotas in tenancy` / `set <family> quota <name> to <n> in tenancy` [V: OCI docs, checked by the
 * owner at stage B].
 */
export const EXPECTED_QUOTA_STATEMENTS = [
  "zero compute-core quotas in tenancy",
  "zero compute-memory quotas in tenancy",
  "set compute-core quota standard-a1-core-count to 4 in tenancy",
  "set compute-memory quota standard-a1-memory-count to 24 in tenancy",
] as const;

export interface A1Instance {
  id: string;
  name: string;
  shape: string;
  ocpus: number;
  memoryGb: number;
  state: string;
}

export interface Volume {
  id: string;
  name: string;
  kind: "boot" | "block";
  sizeGb: number;
  state: string;
}

export interface Usage {
  ocpus: number;
  memoryGb: number;
  storageGb: number;
  instances: A1Instance[];
  volumes: Volume[];
}

export interface Amount {
  ocpus: number;
  memoryGb: number;
  storageGb: number;
}

export interface CapacityCheck {
  ok: boolean;
  after: Amount;
  problems: string[];
}

type Json = Record<string, unknown>;

function isRecord(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The `data` array of an `oci … list` answer (or a bare array, or several pages concatenated as an array of answers). */
export function listData(raw: unknown): Json[] {
  if (Array.isArray(raw)) {
    if (raw.every((r) => isRecord(r) && Array.isArray(r.data))) return raw.flatMap((r) => (r as { data: Json[] }).data);
    return raw.filter(isRecord);
  }
  if (isRecord(raw) && Array.isArray(raw.data)) return raw.data.filter(isRecord);
  if (raw === "" || raw === null || raw === undefined) return [];
  throw new Error("not an oci list answer (expected { data: [...] })");
}

function num(v: unknown, what: string): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new Error(`${what} is not a number`);
  return n;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Every A1 shape (VM.Standard.A1.Flex, BM.Standard.A1.160) draws on the same free pool. */
export function isA1Shape(shape: string): boolean {
  return /\.A1\./i.test(shape);
}

export function a1Instances(raw: unknown): A1Instance[] {
  return listData(raw)
    .map((r) => {
      const config = isRecord(r["shape-config"]) ? r["shape-config"] : {};
      const name = str(r["display-name"]) || str(r.id);
      return {
        id: str(r.id),
        name,
        shape: str(r.shape),
        state: str(r["lifecycle-state"]).toUpperCase(),
        ocpus: isA1Shape(str(r.shape)) ? num(config.ocpus, `ocpus of ${name}`) : 0,
        memoryGb: isA1Shape(str(r.shape)) ? num(config["memory-in-gbs"], `memory-in-gbs of ${name}`) : 0,
      };
    })
    .filter((i) => isA1Shape(i.shape) && !GONE.has(i.state));
}

export function volumes(raw: unknown, kind: Volume["kind"]): Volume[] {
  return listData(raw)
    .map((r) => {
      const name = str(r["display-name"]) || str(r.id);
      return {
        id: str(r.id),
        name,
        kind,
        sizeGb: num(r["size-in-gbs"], `size-in-gbs of ${name}`),
        state: str(r["lifecycle-state"]).toUpperCase(),
      };
    })
    .filter((v) => !GONE.has(v.state));
}

export function usageFrom(listings: { instances: unknown; bootVolumes: unknown; blockVolumes?: unknown }): Usage {
  const instances = a1Instances(listings.instances);
  const vols = [...volumes(listings.bootVolumes, "boot"), ...volumes(listings.blockVolumes ?? [], "block")];
  return {
    ocpus: round(instances.reduce((s, i) => s + i.ocpus, 0)),
    memoryGb: round(instances.reduce((s, i) => s + i.memoryGb, 0)),
    storageGb: round(vols.reduce((s, v) => s + v.sizeGb, 0)),
    instances,
    volumes: vols,
  };
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Usage after adding `add`, against the free allowance. Equal to the limit is fine; one unit over is not. */
export function checkCapacity(usage: Usage, add: Amount = { ocpus: 0, memoryGb: 0, storageGb: 0 }): CapacityCheck {
  const after = {
    ocpus: round(usage.ocpus + add.ocpus),
    memoryGb: round(usage.memoryGb + add.memoryGb),
    storageGb: round(usage.storageGb + add.storageGb),
  };
  const problems: string[] = [];
  if (after.ocpus > A1_FREE.ocpus) problems.push(`A1 OCPUs after the change: ${after.ocpus} > ${A1_FREE.ocpus}`);
  if (after.memoryGb > A1_FREE.memoryGb) problems.push(`A1 memory after the change: ${after.memoryGb} GB > ${A1_FREE.memoryGb} GB`);
  if (after.storageGb > A1_FREE.storageGb) {
    problems.push(`block storage (boot + block volumes) after the change: ${after.storageGb} GB > ${A1_FREE.storageGb} GB`);
  }
  return { ok: problems.length === 0, after, problems };
}

/** An existing instance re-pointed as the production worker (OD-22) must already have the worker VM's shape. */
export function checkExistingInstance(raw: unknown): { ok: boolean; problems: string[]; instance: A1Instance | null } {
  const record = isRecord(raw) && isRecord(raw.data) ? raw.data : raw;
  if (!isRecord(record)) return { ok: false, problems: ["not an oci instance answer (expected { data: {...} })"], instance: null };
  const [instance] = a1Instances({ data: [{ ...record, "lifecycle-state": record["lifecycle-state"] ?? "UNKNOWN" }] });
  const problems: string[] = [];
  if (!instance) {
    const state = str(record["lifecycle-state"]).toUpperCase();
    if (GONE.has(state)) problems.push(`the instance is ${state}`);
    else problems.push(`shape ${str(record.shape) || "?"} is not an A1 shape`);
    return { ok: false, problems, instance: null };
  }
  if (instance.shape !== WORKER_VM.shape) problems.push(`shape ${instance.shape}, expected ${WORKER_VM.shape}`);
  if (instance.ocpus !== WORKER_VM.ocpus || instance.memoryGb !== WORKER_VM.memoryGb) {
    problems.push(
      `${instance.ocpus} OCPU / ${instance.memoryGb} GB, expected ${WORKER_VM.ocpus} / ${WORKER_VM.memoryGb} ` +
        "(resizing is an owner decision; no script here resizes an instance)",
    );
  }
  if (instance.state !== "RUNNING") problems.push(`lifecycle state ${instance.state}, expected RUNNING`);
  return { ok: problems.length === 0, problems, instance };
}

/** One statement in a comparable form: lower case, single spaces, no trailing semicolon. */
export function normaliseStatement(s: string): string {
  return s.trim().replace(/;$/, "").replace(/\s+/g, " ").toLowerCase();
}

/** Every statement of every policy: accepts `quota get` answers ({ data: { statements } }), arrays of them, or a bare string array. */
export function quotaStatementsFrom(raw: unknown): string[] {
  const items = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  for (const item of items) {
    if (typeof item === "string") out.push(item);
    else if (isRecord(item)) {
      const data = isRecord(item.data) ? item.data : item;
      if (!Array.isArray(data.statements)) throw new Error("a quota policy without statements");
      for (const s of data.statements) if (typeof s === "string") out.push(s);
    } else throw new Error("not a quota policy");
  }
  return out;
}

const SET_RE = /^set (\S+) quotas? (\S+) to (\d+(?:\.\d+)?) in tenancy$/;
const ZERO_RE = /^zero (\S+) quotas? in tenancy$/;

/**
 * The policies hold every expected statement, each `zero` before the `set` that overrides it, and nothing that raises
 * another compute quota above zero (a `set` of a non-A1 compute quota) or the A1 quotas above the allowance.
 */
export function checkQuotas(statements: readonly string[]): { ok: boolean; problems: string[] } {
  const norm = statements.map(normaliseStatement);
  const problems: string[] = [];
  for (const expected of EXPECTED_QUOTA_STATEMENTS) {
    if (!norm.includes(expected)) problems.push(`missing: ${expected}`);
  }
  for (const [i, s] of norm.entries()) {
    const set = SET_RE.exec(s);
    if (set) {
      const [, family, name, value] = set;
      if (!family.startsWith("compute")) continue;
      const allowed = name === "standard-a1-core-count" ? A1_FREE.ocpus : name === "standard-a1-memory-count" ? A1_FREE.memoryGb : 0;
      if (Number(value) > allowed) problems.push(`raises a compute quota above the free allowance: ${s}`);
      const zeroAt = norm.findIndex((z) => ZERO_RE.exec(z)?.[1] === family);
      if (zeroAt > i) problems.push(`"zero ${family} quotas" comes after "${s}" and cancels it`);
    }
  }
  return { ok: problems.length === 0, problems };
}

function readJson(path: string): unknown {
  const text = readFileSync(path, "utf8").trim();
  return text ? JSON.parse(text) : [];
}

function describeUsage(u: Usage): string[] {
  return [
    ...u.instances.map((i) => `  instance ${i.name} ${i.shape} ${i.ocpus} OCPU / ${i.memoryGb} GB ${i.state}`),
    ...u.volumes.map((v) => `  ${v.kind} volume ${v.name} ${v.sizeGb} GB ${v.state}`),
    `  total now: ${u.ocpus} OCPU, ${u.memoryGb} GB memory, ${u.storageGb} GB storage`,
  ];
}

export function main(argv: string[], out: (line: string) => void = console.log): number {
  const [command, ...rest] = argv;
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({
      args: rest,
      options: {
        instances: { type: "string" },
        "boot-volumes": { type: "string" },
        "block-volumes": { type: "string" },
        "add-ocpus": { type: "string" },
        "add-memory": { type: "string" },
        "add-storage": { type: "string" },
        instance: { type: "string" },
        quotas: { type: "string" },
      },
      strict: true,
    }) as { values: Record<string, string | undefined> });
  } catch (error) {
    out(`usage error: ${(error as Error).message}`);
    return 2;
  }
  try {
    switch (command) {
      case "capacity": {
        if (!values.instances || !values["boot-volumes"]) {
          out("usage: capacity --instances <json> --boot-volumes <json> [--block-volumes <json>] [--add-ocpus n --add-memory gb --add-storage gb]");
          return 2;
        }
        const usage = usageFrom({
          instances: readJson(values.instances),
          bootVolumes: readJson(values["boot-volumes"]),
          blockVolumes: values["block-volumes"] ? readJson(values["block-volumes"]) : [],
        });
        const add = {
          ocpus: num(values["add-ocpus"] ?? "0", "--add-ocpus"),
          memoryGb: num(values["add-memory"] ?? "0", "--add-memory"),
          storageGb: num(values["add-storage"] ?? "0", "--add-storage"),
        };
        const check = checkCapacity(usage, add);
        for (const line of describeUsage(usage)) out(line);
        out(`  adding: ${add.ocpus} OCPU, ${add.memoryGb} GB memory, ${add.storageGb} GB storage`);
        out(
          `  after: ${check.after.ocpus}/${A1_FREE.ocpus} OCPU, ${check.after.memoryGb}/${A1_FREE.memoryGb} GB memory, ` +
            `${check.after.storageGb}/${A1_FREE.storageGb} GB storage`,
        );
        for (const p of check.problems) out(`REFUSED: ${p}`);
        out(check.ok ? "free-tier check: ok" : "free-tier check: FAILED");
        return check.ok ? 0 : 1;
      }
      case "instance": {
        if (!values.instance) {
          out("usage: instance --instance <json>");
          return 2;
        }
        const check = checkExistingInstance(readJson(values.instance));
        if (check.instance) out(`  instance ${check.instance.name} ${check.instance.shape} ${check.instance.ocpus} OCPU / ${check.instance.memoryGb} GB ${check.instance.state}`);
        for (const p of check.problems) out(`REFUSED: ${p}`);
        out(check.ok ? "instance check: ok" : "instance check: FAILED");
        return check.ok ? 0 : 1;
      }
      case "quotas": {
        if (!values.quotas) {
          out("usage: quotas --quotas <json>");
          return 2;
        }
        const check = checkQuotas(quotaStatementsFrom(readJson(values.quotas)));
        for (const p of check.problems) out(`QUOTA: ${p}`);
        out(check.ok ? "quota check: ok" : "quota check: FAILED");
        return check.ok ? 0 : 1;
      }
      case "statements":
        out(JSON.stringify(EXPECTED_QUOTA_STATEMENTS));
        return 0;
      default:
        out("usage: oci-free-tier.ts <capacity | instance | quotas | statements> [options]");
        return 2;
    }
  } catch (error) {
    out(`input error: ${(error as Error).message}`);
    return 2;
  }
}

const invokedDirectly = process.argv[1] !== undefined && /oci-free-tier\.ts$/.test(process.argv[1]);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
