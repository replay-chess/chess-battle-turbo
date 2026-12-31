// TOU-9b `POST /api/tournaments/{slug}/end` (phase-12 plan §7.2, §8.7): the host or an admin ends a live arena now:
// `endsAt = now`, late entry closes; pairing stops (the socket, told through WS-7, emits `ending_soon {endsAt: now}`
// and finalizes when the last running game ends; those games still count). 409 `already_ended` (a second call),
// `not_active` for a tournament that has not started; 403 `not_host`.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { endNow } from "@repo/domain/tournaments/lifecycle";
import { audit } from "@/lib/audit";
import { tournamentsV3EnvGate, tournamentsV3Gate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { ApiError } from "@/lib/api/api-error";
import { arenaHiddenFrom, captureAdminAction, codeParam, purgeTournamentCdn, purgeTournamentPages, refusalError, tournamentTx } from "@/lib/data/tournaments";
import { pushSchedule } from "@/lib/realtime/tournament-schedule";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...tournamentsEndpoints.end, envGate: tournamentsV3EnvGate, gate: tournamentsV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const slug = ctx.params.slug;
  const isAdmin = viewer.role === "admin";
  const out = await endNow(await tournamentTx(), { slug, now: ctx.now, userId: viewer.id, isAdmin });
  // fix-r17 F3: an invite-only arena answers as an unknown slug to a viewer without access (no code, not in it, not its host).
  if (out.kind === "refused" && out.refusal.code === "forbidden" && (await arenaHiddenFrom(viewer, slug, codeParam(ctx.req.url)))) throw new ApiError("not_found");
  if (out.kind === "refused") throw refusalError(out.refusal);
  const t = out.tournament;
  const by = t.hostUserId === viewer.id ? "host" : "admin";
  const tags = purgeTournamentPages(slug, ["list", "detail", "schedule"]);
  ctx.after(async () => {
    await pushSchedule({ slugs: [slug], now: ctx.now });
    await purgeTournamentCdn(tags);
    await audit(null, {
      category: "TOURNAMENT",
      action: "tournament.ended",
      actorKind: by === "admin" ? "ADMIN" : "USER",
      actorUserId: viewer.id,
      targetType: "tournament",
      targetId: slug,
      requestId: ctx.requestId,
      meta: { slug, name: t.name.slice(0, 100), players: t.participantCount, by },
    }).catch(() => undefined);
    await captureAdminAction({ action: "tournament.ended", entity: "tournament", fields: [], ok: true }, viewer.ref);
  });
  return { endsAt: out.endsAt.toISOString() };
});
