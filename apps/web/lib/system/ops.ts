// Operations state (phase-11 plan D10, D15, §7.3 A6, §7.9-§7.10, §9.4 L5, §9.5): the maintenance notice and the
// runtime kill switch `auth-v3`, read from the Edge Config store `replay-ops` (keys `notice`, `flags` and `clients`) with ONE read
// per memo window per instance, so the Hobby quota (100k reads a month) holds (risk R4).
//
//   getOps() → { notice: SystemNoticeV1 | null, flags: { auth_custom_flows: boolean }, source, clients? }
//
// `clients` (native apps, docs/native R10) is the raw value of the store's `clients` key, present only when the key is
// set; lib/system/client-versions.ts validates it and lays it over the NATIVE_* env names.
//
// Adaptive memo (D10): 300 s while there is no notice (or it is resolved), 120 s while one is `scheduled`, 60 s while
// one is `active`; concurrent callers share the in-flight read. A failed read keeps the last good value (or the env
// fallback) and retries after 60 s.
//
// Sources, in order:
//   1. Edge Config, only when `EDGE_CONFIG` is set and `MAINTENANCE_SOURCE` is not `env`. Local runs and CI never set
//      `EDGE_CONFIG`, so they never read it.
//   2. The env fallback: `MAINTENANCE_MODE` = `active` | `scheduled` (anything else, `off` by default, = no notice),
//      `MAINTENANCE_STARTS_AT` / `MAINTENANCE_ENDS_AT` (ISO; `active` starts at the read, the end defaults to one hour
//      after the start), `MAINTENANCE_AFFECTS` (P4's comma list: the notice's areas when they are notice areas,
//      else `all`). The env never turns `auth_custom_flows` on.
//   3. `OPS_OVERRIDE` (JSON `{ "notice"?: SystemNoticeV1 | null, "flags"?: { "auth_custom_flows"?: boolean } }`) on
//      top, honoured ONLY when testHooksEnabled() (APP_ENV dev|test and ALLOW_TEST_HOOKS=1): the e2e switch for the
//      auth kill switch and maintenance. Ignored in every production build (test-hook registry `ops-override`).
//
// `auth_custom_flows` defaults to **false** when Edge Config has no value (interface check R0.1: off = today's prebuilt
// Clerk pages). An invalid notice document reads as no notice (never a crash, never a half-parsed notice).
//
// Runs in Node and in the edge middleware (no Node-only imports). Never imported by client code: it reads server env.
import { SystemNoticeV1 } from "@repo/contracts/http/system";
import { testHooksEnabled } from "@/lib/env-server";

export type OpsFlags = { auth_custom_flows: boolean };
export type OpsSource = "edge" | "env";
export type Ops = { notice: SystemNoticeV1 | null; flags: OpsFlags; source: OpsSource; clients?: unknown };

/** Memo windows (D10). */
export const OPS_MEMO_IDLE_MS = 300_000;
export const OPS_MEMO_SCHEDULED_MS = 120_000;
export const OPS_MEMO_ACTIVE_MS = 60_000;
/** After a failed Edge Config read. */
export const OPS_MEMO_ERROR_MS = 60_000;
/**
 * The longest an Edge Config read may hold a request (fix-r2, staging 2026-12-04 F2/M3: the middleware's document gate
 * awaits getOps() on a memo miss, and every request of the instance waits on that one in-flight read). A slower read
 * counts as failed: the last good value (or the env fallback) answers and the read is tried again after
 * OPS_MEMO_ERROR_MS.
 */
export const OPS_READ_TIMEOUT_MS = 1_500;
/** The env fallback's default window length. */
export const ENV_NOTICE_DEFAULT_MS = 60 * 60 * 1000;
/** The env fallback notice's id and copy (the 503 message of plan §7.3). */
export const ENV_NOTICE_ID = "env-maintenance";
export const ENV_NOTICE_MESSAGE = "ReplayChess is getting an upgrade.";

export const DEFAULT_OPS_FLAGS: OpsFlags = Object.freeze({ auth_custom_flows: false });

type Env = Readonly<Record<string, string | undefined>>;

/** The raw items of the `replay-ops` store (`undefined` = key absent). */
export type EdgeOpsItems = { notice?: unknown; flags?: unknown; clients?: unknown };

export type OpsDeps = {
  env: () => Env;
  now: () => number;
  /** One Edge Config read of every key. */
  readEdgeConfig: () => Promise<EdgeOpsItems>;
  testHooksEnabled: (env: Env) => boolean;
  /** Reported once per distinct problem (never a value, only what went wrong). */
  warn: (message: string) => void;
  /** The read budget (tests); default OPS_READ_TIMEOUT_MS. */
  readTimeoutMs?: number;
};

/** The memo window for a value (D10). */
export function memoWindowMs(notice: SystemNoticeV1 | null): number {
  if (notice?.mode === "active") return OPS_MEMO_ACTIVE_MS;
  if (notice?.mode === "scheduled") return OPS_MEMO_SCHEDULED_MS;
  return OPS_MEMO_IDLE_MS;
}

/** A notice document, or null when absent or invalid. */
export function parseNotice(raw: unknown): SystemNoticeV1 | null {
  if (raw === null || raw === undefined) return null;
  const parsed = SystemNoticeV1.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** `flags` of the store; anything but a literal `true` is off. */
export function parseOpsFlags(raw: unknown): OpsFlags {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_OPS_FLAGS };
  return { auth_custom_flows: (raw as { auth_custom_flows?: unknown }).auth_custom_flows === true };
}

const NOTICE_AREAS = new Set(["all", "online", "coach", "import"]);

/** The env fallback notice (`MAINTENANCE_MODE` / `MAINTENANCE_STARTS_AT` / `MAINTENANCE_ENDS_AT` / `MAINTENANCE_AFFECTS`). */
export function envNotice(env: Env, nowMs: number): SystemNoticeV1 | null {
  const mode = env.MAINTENANCE_MODE?.trim().toLowerCase();
  if (mode !== "active" && mode !== "scheduled") return null;
  const startsAtMs = env.MAINTENANCE_STARTS_AT ? Date.parse(env.MAINTENANCE_STARTS_AT) : mode === "active" ? nowMs : Number.NaN;
  if (!Number.isFinite(startsAtMs)) return null; // `scheduled` without a start time is not a notice
  const endsAtParsed = env.MAINTENANCE_ENDS_AT ? Date.parse(env.MAINTENANCE_ENDS_AT) : Number.NaN;
  const endsAtMs = Number.isFinite(endsAtParsed) && endsAtParsed >= startsAtMs ? endsAtParsed : startsAtMs + ENV_NOTICE_DEFAULT_MS;
  const areas = (env.MAINTENANCE_AFFECTS ?? "")
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter((a) => NOTICE_AREAS.has(a));
  return parseNotice({
    v: 1,
    id: ENV_NOTICE_ID,
    mode,
    startsAt: new Date(startsAtMs).toISOString(),
    endsAt: new Date(endsAtMs).toISOString(),
    message: ENV_NOTICE_MESSAGE,
    affects: areas.length ? [...new Set(areas)] : ["all"],
  });
}

/** `OPS_OVERRIDE` parsed, or null when unset or malformed. Only called when test hooks are on. */
export function parseOpsOverride(raw: string | undefined): { notice?: SystemNoticeV1 | null; flags?: Partial<OpsFlags> } | null {
  if (!raw?.trim()) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const out: { notice?: SystemNoticeV1 | null; flags?: Partial<OpsFlags> } = {};
  if ("notice" in json) {
    const value = (json as { notice: unknown }).notice;
    if (value === null) out.notice = null;
    else {
      const notice = parseNotice(value);
      if (!notice) return null; // a broken override must fail loudly in the test, not half-apply
      out.notice = notice;
    }
  }
  const flags = (json as { flags?: unknown }).flags;
  if (flags && typeof flags === "object" && typeof (flags as { auth_custom_flows?: unknown }).auth_custom_flows === "boolean") {
    out.flags = { auth_custom_flows: (flags as { auth_custom_flows: boolean }).auth_custom_flows };
  }
  return out;
}

function edgeConfigEnabled(env: Env): boolean {
  return Boolean(env.EDGE_CONFIG) && env.MAINTENANCE_SOURCE?.trim().toLowerCase() !== "env";
}

/** A getOps() over injected dependencies (the unit tests' entry; production uses the module instance below). */
export function createOps(deps: OpsDeps) {
  let cached: { value: Ops; expiresAt: number } | null = null;
  let lastGood: Ops | null = null;
  let inflight: Promise<Ops> | null = null;
  const warned = new Set<string>();
  const warnOnce = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    deps.warn(message);
  };

  async function load(): Promise<{ value: Ops; ttl: number }> {
    const env = deps.env();
    const now = deps.now();
    if (!edgeConfigEnabled(env)) {
      const notice = envNotice(env, now);
      return { value: { notice, flags: { ...DEFAULT_OPS_FLAGS }, source: "env" }, ttl: memoWindowMs(notice) };
    }
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("edge config read timed out")), deps.readTimeoutMs ?? OPS_READ_TIMEOUT_MS);
      });
      const items = await Promise.race([deps.readEdgeConfig(), timeout]).finally(() => clearTimeout(timer));
      const notice = parseNotice(items.notice);
      if (items.notice != null && !notice) warnOnce("ops: the Edge Config notice is not a valid SystemNoticeV1; ignored");
      const value: Ops = {
        notice,
        flags: parseOpsFlags(items.flags),
        source: "edge",
        ...(items.clients != null ? { clients: items.clients } : {}),
      };
      lastGood = value;
      return { value, ttl: memoWindowMs(notice) };
    } catch {
      warnOnce("ops: the Edge Config read failed; using the last good value or the env fallback");
      const notice = lastGood ? lastGood.notice : envNotice(env, now);
      return { value: lastGood ?? { notice, flags: { ...DEFAULT_OPS_FLAGS }, source: "env" }, ttl: OPS_MEMO_ERROR_MS };
    }
  }

  function applyOverride(value: Ops): Ops {
    const env = deps.env();
    if (!env.OPS_OVERRIDE || !deps.testHooksEnabled(env)) return value;
    const override = parseOpsOverride(env.OPS_OVERRIDE);
    if (!override) {
      warnOnce("ops: OPS_OVERRIDE is not valid JSON of { notice?, flags? }; ignored");
      return value;
    }
    return {
      ...value,
      notice: "notice" in override ? (override.notice ?? null) : value.notice,
      flags: { ...value.flags, ...override.flags },
    };
  }

  async function getOps(): Promise<Ops> {
    const now = deps.now();
    if (cached && now < cached.expiresAt) return applyOverride(cached.value);
    if (!inflight) {
      inflight = load()
        .then(({ value, ttl }) => {
          cached = { value, expiresAt: deps.now() + ttl };
          return value;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return applyOverride(await inflight);
  }

  /** Drops the memo (tests, and the notice CLI's local check). */
  function resetOps(): void {
    cached = null;
    lastGood = null;
    inflight = null;
  }

  return { getOps, resetOps };
}

async function readEdgeConfig(): Promise<EdgeOpsItems> {
  // Loaded on the first read only: local and CI runs (no EDGE_CONFIG) never load the client.
  const { getAll } = await import("@vercel/edge-config");
  const items = await getAll<{ notice?: unknown; flags?: unknown; clients?: unknown }>(["notice", "flags", "clients"]);
  return { notice: items?.notice, flags: items?.flags, clients: items?.clients };
}

const instance = createOps({
  env: () => process.env,
  now: () => Date.now(),
  readEdgeConfig,
  testHooksEnabled,
  warn: (message) => console.warn(message),
});

/** The operations state, memoised per instance (D10). */
export const getOps = instance.getOps;
/** Test and tooling only: forget the memo. */
export const resetOps = instance.resetOps;
