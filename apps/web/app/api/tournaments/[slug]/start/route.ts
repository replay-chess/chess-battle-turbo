// TOU-9a `POST /api/tournaments/{slug}/start` (phase-12 plan §7.2, §8.7, §11.1): the host (`hostUserId`) or an admin
// (DB role) starts a LOBBY tournament with at least two players now; anyone else 403 `not_host`. One transaction
// (@repo/domain/tournaments/lifecycle `startByHost`: the row lock, the conditional UPDATE; a start more than 5 minutes
// early skips the reminders). 409 `already_started` (a second call), `not_enough_players`; P11 `online` maintenance.
// After the commit: WS-7 with the new times (the socket emits `tournament:started` and re-arms its timers), the list /
// snapshot / schedule purges, audit `tournament.started`, PostHog `tournament_started` and `admin_action`.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { startByHost } from "@repo/domain/tournaments/lifecycle";
import { audit } from "@/lib/audit";
import { tournamentsV3EnvGate, tournamentsV3Gate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { ApiError } from "@/lib/api/api-error";
import {
  arenaHiddenFrom,
  captureAdminAction,
  captureTournamentEvent,
  codeParam,
  purgeTournamentCdn,
  purgeTournamentPages,
  refusalError,
  tournamentTx,
} from "@/lib/data/tournaments";
import { pushSchedule } from "@/lib/realtime/tournament-schedule";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...tournamentsEndpoints.start, envGate: tournamentsV3EnvGate, gate: tournamentsV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const slug = ctx.params.slug;
  const isAdmin = viewer.role === "admin";
  const out = await startByHost(await tournamentTx(), { slug, now: ctx.now, userId: viewer.id, isAdmin });
  // fix-r17 F3: an invite-only arena answers as an unknown slug to a viewer without access (no code, not in it, not its host).
  if (out.kind === "refused" && out.refusal.code === "forbidden" && (await arenaHiddenFrom(viewer, slug, codeParam(ctx.req.url)))) throw new ApiError("not_found");
  if (out.kind === "refused") throw refusalError(out.refusal);
  const { tournament: t, started } = out;
  const by = t.hostUserId === viewer.id ? "host" : "admin";
  const tags = purgeTournamentPages(slug, ["list", "detail", "schedule"]);
  ctx.after(async () => {
    await pushSchedule({ slugs: [slug], now: ctx.now });
    await purgeTournamentCdn(tags);
    await audit(null, {
      category: "TOURNAMENT",
      action: "tournament.started",
      actorKind: by === "admin" ? "ADMIN" : "USER",
      actorUserId: viewer.id,
      targetType: "tournament",
      targetId: slug,
      requestId: ctx.requestId,
      meta: { slug, name: t.name.slice(0, 100), players: t.participantCount, by, secondsEarly: started.secondsEarly },
    }).catch(() => undefined);
    await captureTournamentEvent(
      "tournament_started",
      { slug, players: Math.min(256, t.participantCount), by, delayed: t.startDelays > 0, seconds_early: Math.min(60 * 86_400, started.secondsEarly) },
      viewer.ref,
    );
    await captureAdminAction({ action: "tournament.started", entity: "tournament", fields: [], ok: true }, viewer.ref);
  });
  return {
    phase: "live" as const,
    startedAt: started.startedAt.toISOString(),
    endsAt: started.endsAt.toISOString(),
    lateJoinUntil: started.lateJoinUntil.toISOString(),
  };
});
