// Fair use (phase-07 plan §0 D5/D6, §8.9, §9.2): who may ask how many more questions, and the charge after an answer.
//
// Time: `now` is the request clock (`ctx.now`, x-rc-now aware under the test-hook guard). Days are LOCAL to the
// member (`User.timeZone`, P4's default "UTC"; an unknown zone reads as UTC) with a midnight rollover.
//   member   the period is the calendar month in that zone;
//   trial    (`entitlement.state === "trial"`) the period is the trial, from the local day of `trialStartedAt` to
//            `trialEndsAt`; caps are the trial's (10 a day, 40 in all, $0.40 of model cost).
// `resetsAt`: the next local midnight (day), the 1st of next month 00:00 local (month, member cost), or `trialEndsAt`
// (trial, trial cost).
//
// Reached scope: the plan lists day → period → cost. When more than one cap is reached at once, the one that resets
// LAST is reported (ties keep that order): a member at both the day and the month cap is told the month, because
// "resets at midnight" would be false. A member's month and cost caps reset together, so `month` wins that tie.
//
// Storage: `coach_usage_days` (PK userId, day) read as one PK range from the earlier of the month start and the trial
// start (≤ 38 rows), in the same statement as the user's `trialStartedAt`; the charge is the §8.9 pair of upserts
// (usage + the org-wide `coach_spend_days` row), which the ask pipeline runs in its end-of-stream transaction.
import type { CoachQuota } from "@repo/contracts/http/coach";
import type { CoachLimits } from "@repo/contracts/limits";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { asDate, num } from "@/lib/train/db.server";
import { footerLabel, type BindingScope, type FairUseScope, type QuotaPeriod } from "./copy";
import { effectiveLimits } from "./limits.server";

// ── Local days ─────────────────────────────────────────────────────────────────────────────────────────────────
const DAY_MS = 86_400_000;
const zoneCache = new Map<string, Intl.DateTimeFormat>();

/** The member's IANA zone if the runtime knows it, else "UTC" (never throws). */
export function zoneOf(timeZone: string | null | undefined): string {
  if (!timeZone) return "UTC";
  if (zoneCache.has(timeZone)) return timeZone;
  try {
    zoneCache.set(
      timeZone,
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    );
    return timeZone;
  } catch {
    return "UTC";
  }
}

function partsOf(instant: number, timeZone: string): { y: number; m: number; d: number; h: number; mi: number; s: number } {
  const fmt = zoneCache.get(zoneOf(timeZone)) ?? zoneCache.get(zoneOf("UTC"))!;
  const p: Record<string, number> = {};
  for (const part of fmt.formatToParts(new Date(instant))) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour! % 24, mi: p.minute!, s: p.second! };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** The zone's offset from UTC at `instant`, in ms (local wall clock − UTC). */
export function tzOffsetMs(instant: number, timeZone: string): number {
  const p = partsOf(instant, timeZone);
  const wall = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return wall - Math.floor(instant / 1000) * 1000;
}

/** "YYYY-MM-DD": the local calendar day of `instant` in `timeZone`. */
export function localDay(instant: Date, timeZone: string): string {
  const p = partsOf(instant.getTime(), timeZone);
  return `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`;
}

function dayUtc(day: string): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

/** `day` plus `n` calendar days. */
export function addDays(day: string, n: number): string {
  return new Date(dayUtc(day) + n * DAY_MS).toISOString().slice(0, 10);
}

/** The 1st of `day`'s month. */
export function monthStartOf(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

/** The 1st of the month after `day`'s. */
export function nextMonthStartOf(day: string): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return m === 12 ? `${pad(y + 1, 4)}-01-01` : `${pad(y, 4)}-${pad(m + 1)}-01`;
}

/**
 * The UTC instant of the first moment of local `day` in `timeZone` (00:00, or the first wall-clock time after it in a
 * zone whose DST jump skips midnight).
 */
export function zonedMidnight(day: string, timeZone: string): Date {
  const tz = zoneOf(timeZone);
  const wall = dayUtc(day);
  // Two passes (the offset at the first guess, then at the result). Where 00:00 does not exist (a spring-forward jump
  // at midnight) only the first guess, the jump itself, lies on `day`; otherwise both agree.
  const first = wall - tzOffsetMs(wall, tz);
  const second = wall - tzOffsetMs(first, tz);
  const onDay = [first, second].filter((t) => localDay(new Date(t), tz) === day);
  return new Date(onDay.length ? Math.min(...onDay) : second);
}

/** The next local midnight after `now`. */
export function nextLocalMidnight(now: Date, timeZone: string): Date {
  return zonedMidnight(addDays(localDay(now, timeZone), 1), timeZone);
}

// ── The quota ──────────────────────────────────────────────────────────────────────────────────────────────────
/** One `coach_usage_days` row as the quota reads it. */
export type UsageRow = { day: string; questions: number; chatCostMicroUsd: number; bgCostMicroUsd: number };

/** Who is metered: zone, membership and (for a trialist) the trial's bounds. */
export type QuotaSubject = {
  timeZone: string | null | undefined;
  /** `entitlement.member`: false → the `ended` state (B26 read-only views). */
  member: boolean;
  /** Set only while the member is in the free trial (`entitlement.state === "trial"`). */
  trial: { startedAt: Date | null; endsAt: Date | null } | null;
};

export type QuotaReached = { scope: FairUseScope; resetsAt: Date; retryAfterSec: number };

export type QuotaResult = {
  quota: CoachQuota;
  /** The cap that blocks a new question (429 `fair_use_limit`), or null. */
  reached: QuotaReached | null;
  period: QuotaPeriod;
  timeZone: string;
  /** The member's local day: the `coach_usage_days.day` a charge goes to. */
  today: string;
  usage: { dayQuestions: number; periodQuestions: number; periodCostMicroUsd: number };
};

const secondsUntil = (at: Date, now: Date) => Math.max(1, Math.ceil((at.getTime() - now.getTime()) / 1000));

/** The quota of `subject` at `now` from its usage rows (pure; §8.9). */
export function computeQuota(input: { now: Date; subject: QuotaSubject; rows: readonly UsageRow[]; limits?: CoachLimits }): QuotaResult {
  const L = input.limits ?? effectiveLimits();
  const { now, subject } = input;
  const tz = zoneOf(subject.timeZone);
  // FIX-3 (verify-3 M4): a time-zone change must not reopen a day. Usage rows are keyed by the local day of the zone in
  // force when they were written; after a move WEST the zone's "today" can be a day the member already used up under the
  // old zone's later date. The day in force is therefore the later of the local day and the newest usage row (within
  // two days: no zone is further ahead), so going back never yields a fresh day. A move EAST still starts the next
  // calendar day early, once; the month cap bounds it.
  const localToday = localDay(now, tz);
  const newest = input.rows.reduce((m, r) => (r.day > m ? r.day : m), "");
  const today = newest > localToday && newest <= addDays(localToday, 2) ? newest : localToday;
  const monthStart = monthStartOf(today);
  const trial = subject.trial;
  const period: QuotaPeriod = trial ? "trial" : "month";
  const periodStart = trial?.startedAt ? localDay(trial.startedAt, tz) : monthStart;
  const caps = trial
    ? { day: L.trial.perDay, period: L.trial.perTrial, cost: L.trial.costMicroUsdPerTrial }
    : { day: L.member.perDay, period: L.member.perMonth, cost: L.member.costMicroUsdPerMonth };

  let dayQuestions = 0;
  let periodQuestions = 0;
  let periodCostMicroUsd = 0;
  for (const r of input.rows) {
    if (r.day === today) dayQuestions += r.questions;
    if (r.day >= periodStart && r.day <= today) {
      periodQuestions += r.questions;
      periodCostMicroUsd += r.chatCostMicroUsd + r.bgCostMicroUsd;
    }
  }

  const dayReset = zonedMidnight(addDays(today, 1), tz);
  const monthReset = zonedMidnight(nextMonthStartOf(today), tz);
  const periodReset = trial ? (trial.endsAt ?? monthReset) : monthReset;
  const periodScope: FairUseScope = trial ? "trial" : "month";

  const hits: { scope: FairUseScope; resetsAt: Date }[] = [];
  if (dayQuestions >= caps.day) hits.push({ scope: "day", resetsAt: dayReset });
  if (periodQuestions >= caps.period) hits.push({ scope: periodScope, resetsAt: periodReset });
  if (periodCostMicroUsd >= caps.cost) hits.push({ scope: "cost", resetsAt: periodReset });
  const hit = hits.reduce<(typeof hits)[number] | null>((best, h) => (!best || h.resetsAt.getTime() > best.resetsAt.getTime() ? h : best), null);

  const dayLeft = caps.day - dayQuestions;
  const periodLeft = caps.period - periodQuestions;
  const remainingToday = Math.max(0, Math.min(dayLeft, periodLeft));
  const remainingPeriod = Math.max(0, periodLeft);
  // On a tie the period binds: tomorrow brings no new questions either.
  const binding: BindingScope = dayLeft < periodLeft ? "day" : periodScope === "trial" ? "trial" : "month";

  const state = !subject.member ? "ended" : hit ? "reached" : remainingToday <= L.lowAt ? "low" : "ok";
  const scope: FairUseScope | null = state === "reached" ? hit!.scope : state === "low" ? binding : null;
  const resetsAt = state === "reached" ? hit!.resetsAt : state === "low" && binding !== "day" ? periodReset : dayReset;
  const reached = subject.member && hit ? { scope: hit.scope, resetsAt: hit.resetsAt, retryAfterSec: secondsUntil(hit.resetsAt, now) } : null;

  return {
    quota: {
      state,
      scope,
      period,
      remainingToday,
      remainingPeriod,
      resetsAt: resetsAt.toISOString(),
      label: footerLabel({ state, remaining: remainingToday, binding, lowAt: L.lowAt }),
    },
    reached,
    period,
    timeZone: tz,
    today,
    usage: { dayQuestions, periodQuestions, periodCostMicroUsd },
  };
}

/** The 429 `fair_use_limit` for a reached cap (`Retry-After` = seconds until `resetsAt`). */
export function fairUseError(reached: QuotaReached): ApiError {
  return new ApiError("fair_use_limit", {
    retryAfterSec: reached.retryAfterSec,
    details: { resetsAt: reached.resetsAt.toISOString(), scope: reached.scope },
  });
}

// ── Reads ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** The quota subject of a viewer; `trialStartedAt` comes from the usage statement (the viewer DTO does not carry it). */
export function quotaSubjectOf(viewer: Viewer, trialStartedAt: Date | null): QuotaSubject {
  const e = viewer.entitlement;
  const endsAt = e.trial.endsAt ? new Date(e.trial.endsAt) : null;
  return {
    timeZone: viewer.user.timeZone ?? "UTC",
    member: e.member,
    trial: e.state === "trial" ? { startedAt: trialStartedAt, endsAt } : null,
  };
}

/**
 * The usage read (one statement, `coach_usage_days_pkey` range): the user's `trialStartedAt` and every usage row from
 * the month start (members) or the earlier of the month start and the trial's first local day (trialists).
 */
export function usageSql(userId: bigint, opts: { monthStart: string; trial: boolean; timeZone: string }): Prisma.Sql {
  return Prisma.sql`
    SELECT u."trialStartedAt", d.day::text AS day, d.questions::int AS questions,
           d."chatCostMicroUsd"::int AS "chatCostMicroUsd", d."bgCostMicroUsd"::int AS "bgCostMicroUsd"
      FROM users u
      LEFT JOIN coach_usage_days d
        ON d."userId" = u.id
       AND d.day >= CASE WHEN ${opts.trial}::boolean
                         THEN LEAST(${opts.monthStart}::date,
                                    COALESCE(((u."trialStartedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${opts.timeZone})::date, ${opts.monthStart}::date))
                         ELSE ${opts.monthStart}::date END
     WHERE u.id = ${userId}`;
}

type UsageSqlRow = { trialStartedAt: unknown; day: string | null; questions: unknown; chatCostMicroUsd: unknown; bgCostMicroUsd: unknown };

/** Rows of `usageSql` → the subject's trial start and the usage rows. */
export function usageRowsOf(rows: readonly UsageSqlRow[]): { trialStartedAt: Date | null; rows: UsageRow[] } {
  return {
    trialStartedAt: asDate(rows[0]?.trialStartedAt ?? null),
    rows: rows
      .filter((r) => r.day !== null)
      .map((r) => ({ day: r.day!, questions: num(r.questions), chatCostMicroUsd: num(r.chatCostMicroUsd), bgCostMicroUsd: num(r.bgCostMicroUsd) })),
  };
}

/** The viewer's quota at `now` (one statement). */
export async function loadQuota(db: Pick<GamesDb, "$queryRaw">, viewer: Viewer, now: Date, limits?: CoachLimits): Promise<QuotaResult> {
  const tz = zoneOf(viewer.user.timeZone);
  const trial = viewer.entitlement.state === "trial";
  const rows = await db.$queryRaw<UsageSqlRow[]>(usageSql(viewer.id, { monthStart: monthStartOf(localDay(now, tz)), trial, timeZone: tz }));
  const usage = usageRowsOf(rows);
  return computeQuota({ now, subject: quotaSubjectOf(viewer, usage.trialStartedAt), rows: usage.rows, ...(limits ? { limits } : {}) });
}

// ── The charge (§8.9; D5: tokens and cost always, the question only when `counted`) ────────────────────────────
export type ChargeTokens = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };

/** The UTC day of `now` (the `coach_spend_days` key; the breaker reads the same). */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

const int = (n: number) => Math.max(0, Math.min(2_147_483_647, Math.round(n)));

/**
 * The end-of-stream charge of one chat answer: the member's local-day usage row and the org-wide UTC-day spend row,
 * two upserts the caller runs in ONE transaction with the message update. `answers` counts every answer the pipeline
 * closed (the D21 requests-per-hour input), `questions` only a counted one.
 */
export function chatChargeSql(input: { userId: bigint; day: string; now: Date; counted: boolean; tokens: ChargeTokens; costMicroUsd: number; countedIf?: Prisma.Sql | undefined }): Prisma.Sql[] {
  const t = input.tokens;
  const cost = int(input.costMicroUsd);
  // (Round 10: a counted question counts only while "countedIf" holds, read in the same transaction.)
  const q = input.counted && input.countedIf ? Prisma.sql`(CASE WHEN ${input.countedIf} THEN 1 ELSE 0 END)` : Prisma.sql`${input.counted ? 1 : 0}`;
  return [
    Prisma.sql`
      INSERT INTO coach_usage_days ("userId", day, questions, "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "chatCostMicroUsd")
      VALUES (${input.userId}, ${input.day}::date, ${q}::int, ${int(t.inputTokens)}::int, ${int(t.outputTokens)}::int,
              ${int(t.cacheReadTokens)}::int, ${int(t.cacheWriteTokens)}::int, ${cost}::int)
      ON CONFLICT ("userId", day) DO UPDATE SET
        questions          = coach_usage_days.questions + EXCLUDED.questions,
        "inputTokens"      = coach_usage_days."inputTokens" + EXCLUDED."inputTokens",
        "outputTokens"     = coach_usage_days."outputTokens" + EXCLUDED."outputTokens",
        "cacheReadTokens"  = coach_usage_days."cacheReadTokens" + EXCLUDED."cacheReadTokens",
        "cacheWriteTokens" = coach_usage_days."cacheWriteTokens" + EXCLUDED."cacheWriteTokens",
        "chatCostMicroUsd" = coach_usage_days."chatCostMicroUsd" + EXCLUDED."chatCostMicroUsd"`,
    Prisma.sql`
      INSERT INTO coach_spend_days (day, "chatCostMicroUsd", answers) VALUES (${utcDay(input.now)}::date, ${cost}::bigint, 1)
      ON CONFLICT (day) DO UPDATE SET
        "chatCostMicroUsd" = coach_spend_days."chatCostMicroUsd" + EXCLUDED."chatCostMicroUsd",
        answers            = coach_spend_days.answers + 1`,
  ];
}

/**
 * A background charge from the web (the `coach-hint-llm` wording, CO-6): model cost attributed to the member
 * (`bgCostMicroUsd`, counted in the cost cap: the member asked for the hint) and to the org-wide day (breaker), no
 * question, no answer. The background REVIEW text is NOT charged here since FIX-3 (verify-3 S3): it has its own
 * per-member budget (`coach_review_text_days`, @repo/contracts/limits REVIEW_TEXT_LIMITS), so a member who plays many
 * games never reaches the chat cost cap without asking a question.
 */
export function bgChargeSql(input: { userId: bigint; day: string; now: Date; costMicroUsd: number }): Prisma.Sql[] {
  const cost = int(input.costMicroUsd);
  return [
    Prisma.sql`
      INSERT INTO coach_usage_days ("userId", day, "bgCostMicroUsd") VALUES (${input.userId}, ${input.day}::date, ${cost}::int)
      ON CONFLICT ("userId", day) DO UPDATE SET "bgCostMicroUsd" = coach_usage_days."bgCostMicroUsd" + EXCLUDED."bgCostMicroUsd"`,
    Prisma.sql`
      INSERT INTO coach_spend_days (day, "bgCostMicroUsd") VALUES (${utcDay(input.now)}::date, ${cost}::bigint)
      ON CONFLICT (day) DO UPDATE SET "bgCostMicroUsd" = coach_spend_days."bgCostMicroUsd" + EXCLUDED."bgCostMicroUsd"`,
  ];
}
