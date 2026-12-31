/**
 * Preflight check contract (phase-13 plan §8.1; P13-D3). One module per check P0-P26 under this directory; each
 * exports a `PreflightCheck`. `run(ctx)` NEVER fixes anything and never throws for a red result: it returns parts,
 * each `pass`, `fail` or `needs-owner`, and the check's status is the worst part (fail > needs-owner > pass).
 *
 *   local  runs on the tree and the local Docker Postgres (always runs)
 *   live   reads a vendor API, a production URL or a production database: only with LAUNCH_LIVE_READS=1 and every
 *          host listed in LAUNCH_ALLOWED_HOSTS (otherwise the part is `needs-owner`, nothing is contacted)
 *   owner  an owner tick in the gitignored launch/preflight-ticks.local.json (dashboards no API reaches)
 * A check's `kind` is its main nature; most checks mix parts (e.g. P21: a local half and an owner tick).
 */
import type { PreflightContext } from "./context";

export type CheckStatus = "pass" | "fail" | "needs-owner";
export type CheckKind = "local" | "live" | "owner";

export interface Part {
  name: string;
  status: CheckStatus;
  detail: string;
  /** Collapsed in the table line: a missing owner tick, or a live part that did not run (with the same reason). */
  group?: "tick" | "not-live";
}

export interface CheckResult {
  status: CheckStatus;
  /** One line for the table: the non-pass parts (or the pass details when everything passed). */
  detail: string;
  parts: Part[];
}

export interface TickSpec {
  /** `<check id>.<slug>`, e.g. `P0.registrar-auto-renew`. */
  id: string;
  /** What the owner confirms by adding the tick. */
  what: string;
}

export interface PreflightCheck {
  id: string;
  title: string;
  kind: CheckKind;
  /** P0 and P16: preflight is red and G0 cannot pass while either is not green. */
  hardBlocker?: boolean;
  /** The owner ticks this check reads (listed by `preflight.ts --list-ticks`). */
  ticks?: readonly TickSpec[];
  run(ctx: PreflightContext): Promise<CheckResult>;
}

const RANK: Record<CheckStatus, number> = { pass: 0, "needs-owner": 1, fail: 2 };

export function worst(statuses: readonly CheckStatus[]): CheckStatus {
  return statuses.reduce<CheckStatus>((a, b) => (RANK[b] > RANK[a] ? b : a), "pass");
}

export const pass = (name: string, detail: string): Part => ({ name, status: "pass", detail });
export const fail = (name: string, detail: string): Part => ({ name, status: "fail", detail });
export const owner = (name: string, detail: string): Part => ({ name, status: "needs-owner", detail });

/**
 * Folds parts into a result. The table line shows the non-pass parts (all parts when green); missing owner ticks are
 * listed by id only (their text: `preflight.ts --list-ticks`) and live parts that did not run are grouped by reason.
 * An empty part list is a programming error (every check reports something).
 */
export function result(parts: readonly Part[]): CheckResult {
  if (parts.length === 0) throw new Error("a preflight check returned no parts");
  const status = worst(parts.map((p) => p.status));
  const shown = status === "pass" ? parts : parts.filter((p) => p.status !== "pass");
  const lines: string[] = [];
  const notLive = new Map<string, string[]>();
  const ticks: string[] = [];
  for (const p of shown) {
    if (p.status !== "pass" && p.group === "tick") ticks.push(p.name);
    else if (p.status !== "pass" && p.group === "not-live") notLive.set(p.detail, [...(notLive.get(p.detail) ?? []), p.name]);
    else lines.push(`${p.name}: ${p.detail}`);
  }
  for (const [reason, names] of notLive) lines.push(`${names.join(", ")}: ${reason}`);
  if (ticks.length) lines.push(`owner tick${ticks.length === 1 ? "" : "s"} missing: ${ticks.join(", ")}`);
  return { status, detail: lines.join(" · "), parts: [...parts] };
}

/** Defines a check (keeps the module files short and typed). */
export function defineCheck(c: PreflightCheck): PreflightCheck {
  if (!/^P([0-9]|1[0-9]|2[0-6])$/.test(c.id)) throw new Error(`bad preflight id ${c.id}`);
  for (const t of c.ticks ?? []) if (!t.id.startsWith(`${c.id}.`)) throw new Error(`tick ${t.id} does not belong to ${c.id}`);
  return c;
}
