// The global daily circuit breaker (phase-07 plan §0 D6, §8.9, §9.3): the org-wide LLM spend of the UTC day against
// that day's budget.
//
//   budget  = coach_spend_days.budgetMicroUsd of today (written the day before by the worker's HOUSEKEEPING:
//             max(floor, perMember × entitled members), capped by the optional max), or the floor
//             COACH_DAILY_BUDGET_FLOOR_USD (default $5) when the row or its budget is missing;
//   spent   = chatCostMicroUsd + bgCostMicroUsd of today;
//   tripped = spent ≥ budget → every new question gets `fallback{paused}` with no model call, the LLM hint wording
//             falls back to the template, and Sentry fires `coach.breaker_tripped` (once per instance per day).
//
// One PK read (`coach_spend_days_pkey`), cached 60 s per instance (module scope). The day is the request clock's UTC
// date (x-rc-now aware), the same key the charge writes. A charge on this instance is added to the cached spend at
// once (`recordSpend`), so an instance never overshoots by more than other instances' last minute.
import { Prisma } from "@repo/db";
import { MICRO_USD_PER_USD } from "@repo/contracts/limits";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { num } from "@/lib/train/db.server";
import { utcDay } from "./quota.server";

type Env = Readonly<Record<string, string | undefined>>;

export const BUDGET_ENV = {
  floor: "COACH_DAILY_BUDGET_FLOOR_USD",
  perMember: "COACH_BUDGET_PER_MEMBER_USD",
  max: "COACH_DAILY_BUDGET_MAX_USD",
} as const;
export const DEFAULT_BUDGET_FLOOR_USD = 5;
/** The per-instance cache of today's row (§9.3). */
export const BREAKER_CACHE_MS = 60_000;

/** USD → µUSD for a positive budget env value, else `fallbackUsd`. */
function usdEnv(env: Env, name: string, fallbackUsd: number): number {
  const raw = env[name]?.trim();
  const usd = raw ? Number(raw) : NaN;
  return Math.round((Number.isFinite(usd) && usd > 0 ? usd : fallbackUsd) * MICRO_USD_PER_USD);
}

/** The web's floor when the worker has not written today's budget (`COACH_DAILY_BUDGET_FLOOR_USD`, default $5). */
export function budgetFloorMicroUsd(env: Env = process.env): number {
  return usdEnv(env, BUDGET_ENV.floor, DEFAULT_BUDGET_FLOOR_USD);
}

/** Today's spend row: both cost columns and the budget the worker set (null when it set none). */
export type SpendRow = { spentMicroUsd: number; budgetMicroUsd: number | null };

export function spendSql(day: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ("chatCostMicroUsd" + "bgCostMicroUsd")::bigint AS spent, "budgetMicroUsd" AS budget
      FROM coach_spend_days WHERE day = ${day}::date`;
}

/** The breaker decision from a row (pure). */
export function breakerOf(row: SpendRow | null, floorMicroUsd: number): { tripped: boolean; spentMicroUsd: number; budgetMicroUsd: number } {
  const spentMicroUsd = row?.spentMicroUsd ?? 0;
  const budgetMicroUsd = row?.budgetMicroUsd ?? floorMicroUsd;
  return { tripped: spentMicroUsd >= budgetMicroUsd, spentMicroUsd, budgetMicroUsd };
}

export type BreakerState = {
  tripped: boolean;
  spentMicroUsd: number;
  budgetMicroUsd: number;
  day: string;
  /** True when the 60 s cache answered (no statement ran). */
  cached: boolean;
  /** True the first time this instance sees the breaker tripped today: report it (`reportBreakerTripped`) once. */
  firstTrip: boolean;
};

export type BreakerDeps = {
  read: (day: string) => Promise<SpendRow | null>;
  floorMicroUsd: () => number;
  /** Instance clock for the cache TTL (Date.now; tests inject one). */
  clock: () => number;
  ttlMs?: number;
};

export type Breaker = {
  state(now: Date): Promise<BreakerState>;
  /** Adds an answer's cost to the cached spend of its UTC day (the charge already committed it). */
  recordSpend(microUsd: number, now: Date): void;
  reset(): void;
};

export function createBreaker(deps: BreakerDeps): Breaker {
  const ttl = deps.ttlMs ?? BREAKER_CACHE_MS;
  let entry: { day: string; at: number; row: SpendRow | null; extra: number } | null = null;
  let reportedDay: string | null = null;

  return {
    async state(now) {
      const day = utcDay(now);
      const fresh = entry && entry.day === day && deps.clock() - entry.at < ttl;
      if (!fresh) entry = { day, at: deps.clock(), row: await deps.read(day), extra: 0 };
      const row = entry!.row;
      const decision = breakerOf(
        { spentMicroUsd: (row?.spentMicroUsd ?? 0) + entry!.extra, budgetMicroUsd: row?.budgetMicroUsd ?? null },
        deps.floorMicroUsd(),
      );
      const firstTrip = decision.tripped && reportedDay !== day;
      if (firstTrip) reportedDay = day;
      return { ...decision, day, cached: !!fresh, firstTrip };
    },
    recordSpend(microUsd, now) {
      if (entry && entry.day === utcDay(now) && microUsd > 0) entry.extra += microUsd;
    },
    reset() {
      entry = null;
      reportedDay = null;
    },
  };
}

type SpendSqlRow = { spent: unknown; budget: unknown };

/** The pooled-client read of today's row. */
export async function readSpendRow(day: string): Promise<SpendRow | null> {
  const rows = await rawDb(prisma).$queryRaw<SpendSqlRow[]>(spendSql(day));
  const r = rows[0];
  if (!r) return null;
  return { spentMicroUsd: num(r.spent), budgetMicroUsd: r.budget === null || r.budget === undefined ? null : num(r.budget) };
}

/** The process's breaker (module scope: one per Fluid instance). */
export const coachBreaker: Breaker = createBreaker({ read: readSpendRow, floorMicroUsd: () => budgetFloorMicroUsd(), clock: () => Date.now() });
