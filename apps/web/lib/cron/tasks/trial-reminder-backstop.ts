/**
 * Cron task `trial-reminder-backstop` (phase-10 plan §7.7, §8.17): the backstop of the trial-ending reminder. The
 * payment webhook schedules each trial's TRIAL_ENDING row on its first trialing snapshot (P10-WP4 →
 * `scheduleTrialEnding`); a lost webhook would lose the reminder. Once a day this task finds the trials ending in
 * 24–72 h that are still running and not cancelled (`users_trial_ending_idx`) and calls the same producer for each,
 * which inserts only what is missing (`trial_ending:<ref>:<date>`, ON CONFLICT DO NOTHING) and checks `account-v3`
 * for each member. A trial the App Store or Google Play bills is not reminded: the reminder says what and when *we* charge,
 * and the stores set the price and send their own renewal messages. Returns `{ count: inserted, detail: { candidates, inserted, flagOff } }`.
 */
import { Prisma } from "@repo/db";
import { trialBackstopWindow } from "@repo/domain/notify/trial-ending";
import type { CronContext, CronTask } from "./index";

/** At most this many members a day (trials ending in a 48-h band; far above today's volume). */
export const TRIAL_BACKSTOP_LIMIT = 500;

export function trialBackstopCandidatesSql(now: Date, limit = TRIAL_BACKSTOP_LIMIT): Prisma.Sql {
  const { from, to } = trialBackstopWindow(now);
  const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  return Prisma.sql`SELECT id FROM users
   WHERE "trialEndsAt" >= ${ts(from)} AND "trialEndsAt" <= ${ts(to)}
     AND "trialStartedAt" IS NOT NULL AND "trialStartedAt" <= ${ts(now)}
     AND NOT "cancelAtPeriodEnd" AND "isActive"
     AND ("subscriptionId" IS NULL OR ("subscriptionId" NOT LIKE 'app!_store:%' ESCAPE '!' AND "subscriptionId" NOT LIKE 'google!_play:%' ESCAPE '!'))
   ORDER BY "trialEndsAt", id
   LIMIT ${limit}`;
}

export type TrialBackstopDeps = {
  candidates: (now: Date) => Promise<bigint[]>;
  /** The producer (scheduleTrialEnding); its result's `created` / `skipped`. */
  schedule: (userId: bigint, now: Date) => Promise<{ created: boolean; skipped: string | null }>;
};

async function realDeps(): Promise<TrialBackstopDeps> {
  const [{ prisma }, { scheduleTrialEnding }] = await Promise.all([import("@/lib/prisma"), import("@/lib/notify/producers.server")]);
  return {
    candidates: async (now) => (await prisma.$queryRaw<{ id: bigint }[]>(trialBackstopCandidatesSql(now))).map((r) => BigInt(r.id)),
    schedule: (userId, now) => scheduleTrialEnding(prisma, { userId, now }),
  };
}

export async function runTrialBackstop(ctx: Pick<CronContext, "now" | "clock" | "deadlineMs">, deps: TrialBackstopDeps) {
  const ids = await deps.candidates(ctx.now);
  let inserted = 0;
  let flagOff = 0;
  for (const id of ids) {
    if (ctx.clock() > ctx.deadlineMs) break;
    const out = await deps.schedule(id, ctx.now);
    if (out.created) inserted += 1;
    else if (out.skipped === "flag_off") flagOff += 1;
  }
  return { count: inserted, detail: { candidates: ids.length, inserted, flagOff } };
}

export function trialReminderBackstopTask(deps?: TrialBackstopDeps): CronTask {
  return {
    name: "trial-reminder-backstop",
    monitor: "trial-reminder-backstop",
    async run(ctx) {
      return runTrialBackstop(ctx, deps ?? (await realDeps()));
    },
  };
}

export const trialReminderBackstop: CronTask = trialReminderBackstopTask();
