// TOU-3 `GET /api/tournaments/{slug}/participants?q&cursor&limit` and TOU-4a `POST …` (phase-12 plan §7.2, §5.3, §5.4,
// §7.8, §11.3, D12-13).
//
// GET (public): the players by seed (rating at join desc, then join order); `q` (2–32 chars) matches display name or
// username with `%`/`_` escaped; rate-limited only when `q` is set. The same bytes for every viewer (no `you` tag).
//
// POST (member; 402 with P1's reason otherwise; P11 `online` maintenance area): the atomic join of
// @repo/domain/tournaments/join (one transaction: the conditional count UPDATE with the cap and the code in its WHERE,
// the participant INSERT … ON CONFLICT DO NOTHING, and P10's start reminder while LOBBY). 201 with `{ me, lobbyUrl }`;
// 200 with the same body when the viewer was already in. 409 `tournament_full` / `registration_closed`, 403
// `invite_required`, 404. Before the transaction ONE statement reads every pool rating of the member (the seed) and, with
// `account-v3` on, one more reads P10's channel settings. After the commit: `tournament:player_joined` to the room, the
// Data Cache and CDN purges (`tournaments:list`, and `tournament:<slug>` while it is a lobby: the snapshot shows the
// count), the worker kick for the reminder, PostHog `tournament_joined`.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { tournamentPath } from "@repo/contracts/http/tournaments";
import { joinTournament } from "@repo/domain/tournaments/join";
import { ratingPoolFor } from "@repo/domain/tournaments/limits";
import { getEffectiveRatings } from "@repo/domain/ratings/getEffectiveRatings";
import { ApiError } from "@/lib/api/api-error";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { tournamentsV3EnvGate, tournamentsV3Gate } from "@/lib/flags/tournaments-v3.server";
import { kickReminder, reminderWriterFor } from "@/lib/data/tournament-reminders";
import {
  captureTournamentEvent,
  getMyTournamentStateWithPerson,
  getParticipants,
  codeParam,
  purgeTournamentCdn,
  purgeTournamentPages,
  refusalError,
  tournamentDb,
  tournamentTx,
} from "@/lib/data/tournaments";
import { emitPlayerJoined } from "@/lib/realtime/tournament-emit";
import { paged } from "@/lib/api/paged";
import { serverMetric } from "@/lib/p10/metrics.server";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

/** The `result` attribute of `api.tournament.join`: the outcome, or the refusal's reason (else its code). */
function joinMetricResult(out: { kind: string; refusal?: { code: string; reason?: string } }): string {
  if (out.kind !== "refused") return out.kind;
  return out.refusal?.reason ?? out.refusal?.code ?? "refused";
}

export const GET = route(
  { ...tournamentsEndpoints.participants, envGate: tournamentsV3EnvGate, rateLimitWhen: (pre) => typeof pre.rawQuery.q === "string" && pre.rawQuery.q.trim() !== "" },
  async (ctx) => {
    // fix-r16 item 1: an invite-only arena answers only with its code (`c`), else 404 as an unknown slug (access.ts).
    const out = await getParticipants(ctx.params.slug, ctx.query.cursor ?? null, ctx.query.limit, ctx.query.q ?? null, codeParam(ctx.req.url));
    if (!out) throw new ApiError("not_found");
    return paged(out.rows, out.nextCursor) as never;
  },
);

export const POST = route({ ...tournamentsEndpoints.join, envGate: tournamentsV3EnvGate, gate: tournamentsV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const slug = ctx.params.slug;
  const db = await tournamentDb();
  const [ratings, reminder] = await Promise.all([getEffectiveRatings(db, [viewer.id]), reminderWriterFor(viewer, ctx.now, db)]);
  const pools = ratings.get(viewer.id)?.pools;
  const name = viewer.user.name?.trim() || "Replay Chess player";
  const out = await joinTournament(
    await tournamentTx(),
    {
      slug,
      userId: viewer.id,
      userRef: viewer.ref,
      name,
      ratingFor: (tc) => {
        const eff = pools?.[ratingPoolFor(tc)];
        return eff ? Math.round(eff.rating) : null;
      },
      inviteCode: ctx.body.inviteCode ?? null,
      now: ctx.now,
    },
    reminder ? { reminder } : {},
  );
  // `api.tournament.join{result}` (phase-12 plan §10.2): joined, already, or the refusal's reason (full, closed, …).
  serverMetric("count", "api.tournament.join", 1, { result: joinMetricResult(out) });
  // fix-r17 F3: a missing or wrong code answers as an unknown slug (403 invite_required told that the arena exists).
  if (out.kind === "refused" && out.refusal.code === "forbidden" && out.refusal.reason === "invite_required") throw new ApiError("not_found");
  if (out.kind === "refused") throw refusalError(out.refusal);
  const state = await getMyTournamentStateWithPerson(viewer, slug, db);
  if (!state) throw new ApiError("not_found");
  const me = state.me;
  const body = { me, lobbyUrl: tournamentPath(slug) };
  if (out.kind === "already") return respondWith(body, { status: 200 });

  const t = out.tournament;
  const lateEntry = t.status === "ACTIVE";
  const player = state.person;
  // A late entry changes the live arena's count and standings too (verify-1 UI finding 5: a fresh load showed the old
  // field for minutes, the stale Data Cache entries being served until a background revalidation).
  const tags = purgeTournamentPages(slug, lateEntry ? ["list", "detail", "standings"] : ["list", "detail"]);
  ctx.after(async () => {
    if (player) await emitPlayerJoined(slug, { player, count: t.count, seed: out.seed, joinOrder: out.joinOrder, at: Date.now() });
    await purgeTournamentCdn(tags);
    if (out.reminderAt) await kickReminder(out.reminderAt);
    await captureTournamentEvent(
      "tournament_joined",
      {
        slug,
        via: ctx.body.inviteCode ? "invite" : lateEntry ? "arena_late" : "lobby",
        late_entry: lateEntry,
        players_after: Math.min(256, t.count),
        visibility: t.visibility === "INVITE" ? "invite" : "public",
      },
      viewer.ref,
    );
  });
  return respondWith(body, { status: 201 });
});
