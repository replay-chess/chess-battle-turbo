/**
 * Cron task `tournaments-backstop` (phase-12 plan §7.8 "Daily backstop", §10.2 alerts): the socket's scheduler owns
 * the tournament timers; when it was down at the moment, the daily run catches up through the same conditional writes
 * of @repo/domain/tournaments/lifecycle:
 *   (a) finalize every ACTIVE engine tournament (slug set) whose `endsAt + maxGameSec + 10 min` passed and that is not
 *       finalized (forced: games still running are not scored), then the podium milestones and the WS-7 removal;
 *   (b) cancel every LOBBY engine tournament whose start passed more than an hour ago (reason `stale`).
 * Legacy tournaments (no slug, run by hand from the legacy admin pages) are never touched (D-E). Each action is audited
 * as SYSTEM and raises a Sentry warning (it means the socket missed its timer). One arena whose finalize or cancel
 * throws (a FinalStandingsV1 over its cap, a legacy row whose counters break a refinement, a transaction timeout) is
 * reported to Sentry with its slug and skipped: the run goes on with the next slug, so a bad row that sorts first can
 * never stop every later arena, every stale-lobby cancel and the warnings (verify-1 correctness finding 1). Returns
 * `{ count: finalized + cancelled, detail: { finalized, cancelled, failed } }`.
 */
import type { CronContext, CronTask } from "./index";

export type TournamentBackstopDeps = {
  overdue(now: Date): Promise<string[]>;
  stale(now: Date): Promise<string[]>;
  finalize(slug: string, now: Date): Promise<boolean>;
  cancel(slug: string, now: Date): Promise<boolean>;
  warn(message: string, slugs: string[]): void;
  /** One slug's finalize or cancel threw: logged and sent to Sentry with the slug; the run continues. */
  fail(step: "finalize" | "cancel", slug: string, err: unknown): void;
};

async function realDeps(): Promise<TournamentBackstopDeps> {
  const [lifecycle, { purgeTournamentPages, tournamentDb, tournamentTx }, effects, { getRouteDeps }] = await Promise.all([
    import("@repo/domain/tournaments/lifecycle"),
    import("@/lib/data/tournaments"),
    import("@/lib/services/tournament-lifecycle"),
    import("@/lib/api/context"),
  ]);
  const db = await tournamentDb();
  const slugsOf = async (sql: Parameters<typeof db.$queryRaw>[0]) => (await db.$queryRaw<{ slug: string }[]>(sql)).map((r) => r.slug);
  return {
    overdue: (now) => slugsOf(lifecycle.overdueActiveSql(now)),
    stale: (now) => slugsOf(lifecycle.staleLobbySql(now)),
    finalize: async (slug, now) => {
      const out = await lifecycle.finalizeTournament(await tournamentTx(), { slug, now, forced: true });
      if (out.kind !== "finalized") return false;
      // The cron route awaits this task, so the page purge is still inside the handler (lib/data/tournaments.ts).
      purgeTournamentPages(out.tournament.slug, effects.FINALIZE_PURGE);
      await effects.afterFinalize(out, { requestId: "cron", now, forced: true, actor: "SYSTEM", push: true });
      return true;
    },
    cancel: async (slug, now) => {
      const out = await lifecycle.cancelTournament(await tournamentTx(), { slug, now, reason: lifecycle.CANCELLED_STALE });
      if (out.kind !== "cancelled") return false;
      purgeTournamentPages(out.tournament.slug, effects.CANCEL_PURGE);
      await effects.afterCancel(out.tournament, {
        requestId: "cron",
        now,
        reason: "stale",
        actor: "SYSTEM",
        actorUserId: null,
        distinctId: effects.SYSTEM_DISTINCT_ID,
      });
      return true;
    },
    warn: (message, slugs) => {
      // The route deps' lazy Sentry and logger (the cron route's; tests record them).
      const deps = getRouteDeps();
      deps.log("warn", message, { slugs: slugs.join(",") });
      deps.telemetry.captureMessage(message, { level: "warning", extra: { slugs } });
    },
    fail: (step, slug, err) => {
      const deps = getRouteDeps();
      deps.log("error", "tournament.backstop_failed", { step, slug, error: err instanceof Error ? err.message : String(err) });
      deps.telemetry.captureException(err, { tags: { task: "tournaments-backstop", step }, extra: { slug } });
    },
  };
}

export async function runTournamentBackstop(ctx: Pick<CronContext, "now" | "clock" | "deadlineMs">, deps: TournamentBackstopDeps) {
  const [overdue, stale] = await Promise.all([deps.overdue(ctx.now), deps.stale(ctx.now)]);
  const finalized: string[] = [];
  const cancelled: string[] = [];
  let failed = 0;
  const attempt = async (step: "finalize" | "cancel", slug: string, into: string[]) => {
    try {
      if (await deps[step](slug, ctx.now)) into.push(slug);
    } catch (err) {
      failed += 1;
      deps.fail(step, slug, err);
    }
  };
  for (const slug of overdue) {
    if (ctx.clock() > ctx.deadlineMs) break;
    await attempt("finalize", slug, finalized);
  }
  for (const slug of stale) {
    if (ctx.clock() > ctx.deadlineMs) break;
    await attempt("cancel", slug, cancelled);
  }
  if (finalized.length) deps.warn("tournament.backstop_finalized", finalized);
  if (cancelled.length) deps.warn("tournament.backstop_cancelled", cancelled);
  return {
    count: finalized.length + cancelled.length,
    detail: { finalized: finalized.length, cancelled: cancelled.length, failed },
  };
}

export function tournamentsBackstopTask(deps?: TournamentBackstopDeps): CronTask {
  return {
    name: "tournaments-backstop",
    async run(ctx) {
      return runTournamentBackstop(ctx, deps ?? (await realDeps()));
    },
  };
}

export const tournamentsBackstop = tournamentsBackstopTask();
