// INT-11a `POST /api/internal/tournaments/{slug}/start` (phase-12 plan §7.4, §8.7): the socket's scheduler at
// `startsAt`. ≥ 2 players → `started` (times); fewer, no delay used → `delayed` (the start moves 10 minutes once, the
// reminders move with it); fewer after the delay → `cancelled` (`not_enough_players`, reminders skipped); not LOBBY or
// more than a minute early → `noop` with the current status (a retry or a stale timer). Socket-signed (kid `ws`).
// After the commit: purges, audit (actor SYSTEM), PostHog, the kick for moved reminders (no WS-7: the socket asked).
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { startOnSchedule } from "@repo/domain/tournaments/lifecycle";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { requireSocketSignature } from "@/lib/auth/internal-socket";
import { dispatchWriter } from "@/lib/data/tournament-reminders";
import { purgeTournamentPages, tournamentTx } from "@/lib/data/tournaments";
import { afterScheduledStart, SCHEDULED_START_PURGE } from "@/lib/services/tournament-lifecycle";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route(tournamentsEndpoints.internalStart, async (ctx) => {
  requireSocketSignature(ctx.req, ctx.body);
  const out = await startOnSchedule(await tournamentTx(), { slug: ctx.params.slug, now: ctx.now }, { dispatchAt: dispatchWriter });
  if (out.kind === "not_found") throw new ApiError("not_found");
  if (out.kind !== "noop") purgeTournamentPages(out.tournament.slug, SCHEDULED_START_PURGE);
  ctx.after(() => afterScheduledStart(out, { requestId: ctx.requestId, now: ctx.now }));
  switch (out.kind) {
    case "started":
      return {
        outcome: "started" as const,
        startedAt: out.started.startedAt.toISOString(),
        endsAt: out.started.endsAt.toISOString(),
        lateJoinUntil: out.started.lateJoinUntil.toISOString(),
      };
    case "delayed":
      return { outcome: "delayed" as const, startsAt: out.startsAt.toISOString() };
    case "cancelled":
      return { outcome: "cancelled" as const, reason: "not_enough_players" as const };
    default:
      return { outcome: "noop" as const, status: out.status };
  }
});
