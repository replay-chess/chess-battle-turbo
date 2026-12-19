// What happens after a tournament lifecycle write committed (phase-12 plan §7.4 INT-11a/b `after()`, §7.8, §10.1,
// §10.3): the Data Cache / CDN purges, the audit row, the PostHog server events, the worker kicks for moved reminders
// and the podium MILESTONES_EVALUATE jobs, and (for writes the socket did not ask for itself) the WS-7 push. Shared by
// the internal routes (socket-initiated: no WS-7), the admin service and the daily backstop (both push WS-7 so the socket
// drops or re-arms its timers). Every `after*` function is for `after()` and never throws. The Data Cache purge is NOT in
// them: the caller runs `purgeTournamentPages(slug, <the *_PURGE kinds below>)` in the handler itself (see
// lib/data/tournaments.ts `purgeTournamentPages`); these only purge the CDN copies.
import type { FinalizeOutcome, LockedTournament, ScheduledStartOutcome } from "@repo/domain/tournaments/lifecycle";
import { reminderRunAt } from "@repo/domain/tournaments/reminders";
import { audit, type AuditActor } from "@/lib/audit";
import { kickReminder } from "@/lib/data/tournament-reminders";
import { captureTournamentEvent, captureTournamentEvents, purgeTags, purgeTournamentCdn, type PurgeKind } from "@/lib/data/tournaments";
import { pushSchedule } from "@/lib/realtime/tournament-schedule";

/** The PostHog `distinct_id` of events the system (scheduler, backstop) caused: no member acted. */
export const SYSTEM_DISTINCT_ID = "system";

/** The cache kinds each lifecycle write purges (pages in the handler, CDN in the `after*` function). */
export const SCHEDULED_START_PURGE: readonly PurgeKind[] = ["list", "detail", "schedule"];
export const FINALIZE_PURGE: readonly PurgeKind[] = ["list", "detail", "standings", "schedule"];
export const CANCEL_PURGE: readonly PurgeKind[] = ["list", "detail", "schedule"];

async function safe(task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch {
    // An after() effect never fails the committed write; the short cache TTLs and the hourly re-sync cover a miss.
  }
}

function meta(t: LockedTournament, extra: Record<string, string | number | boolean> = {}) {
  return { slug: t.slug, name: t.name.slice(0, 100), players: t.participantCount, ...extra };
}

/** INT-11a's effects (the socket asked, so no WS-7). */
export async function afterScheduledStart(out: ScheduledStartOutcome, input: { requestId: string; now: Date }): Promise<void> {
  if (out.kind === "noop" || out.kind === "not_found") return;
  const t = out.tournament;
  await safe(() => purgeTournamentCdn(purgeTags(t.slug, SCHEDULED_START_PURGE)));
  if (out.kind === "started") {
    await safe(() =>
      audit(null, { category: "TOURNAMENT", action: "tournament.started", actorKind: "SYSTEM", targetType: "tournament", targetId: t.slug, requestId: input.requestId, meta: meta(t, { by: "schedule" }) }),
    );
    await safe(() =>
      captureTournamentEvent(
        "tournament_started",
        { slug: t.slug, players: Math.min(256, t.participantCount), by: "schedule", delayed: t.startDelays > 0, seconds_early: 0 },
        SYSTEM_DISTINCT_ID,
      ),
    );
    return;
  }
  if (out.kind === "delayed") {
    await safe(() =>
      audit(null, {
        category: "TOURNAMENT",
        action: "tournament.delayed",
        actorKind: "SYSTEM",
        targetType: "tournament",
        targetId: t.slug,
        requestId: input.requestId,
        meta: meta(t, { startsAt: out.startsAt.toISOString() }),
      }),
    );
    if (out.remindersMoved > 0) await safe(() => kickReminder(reminderRunAt(out.startsAt, input.now)));
    return;
  }
  await safe(() =>
    audit(null, { category: "TOURNAMENT", action: "tournament.cancelled", actorKind: "SYSTEM", targetType: "tournament", targetId: t.slug, requestId: input.requestId, meta: meta(t, { reason: "not_enough_players" }) }),
  );
  await safe(() =>
    captureTournamentEvent("tournament_cancelled", { slug: t.slug, reason: "not_enough_players", players: Math.min(256, t.participantCount) }, SYSTEM_DISTINCT_ID),
  );
}

/** INT-11b's (and the backstop's) effects. `push`: tell the socket (the backstop; the socket's own finalize needs not). */
export async function afterFinalize(
  out: Extract<FinalizeOutcome, { kind: "finalized" }>,
  input: { requestId: string; now: Date; forced: boolean; actor: AuditActor; push: boolean },
): Promise<void> {
  const t = out.tournament;
  if (input.push) await safe(() => pushSchedule({ slugs: [], removed: [{ slug: t.slug, reason: "finalized" }], now: input.now }));
  await safe(() => purgeTournamentCdn(purgeTags(t.slug, FINALIZE_PURGE)));
  await safe(() =>
    audit(null, {
      category: "TOURNAMENT",
      action: "tournament.finalized",
      actorKind: input.actor,
      targetType: "tournament",
      targetId: t.slug,
      requestId: input.requestId,
      meta: { slug: t.slug, name: t.name.slice(0, 100), players: out.participants.length, games: out.games, forced: input.forced },
    }),
  );
  // The podium milestone (P10 MILESTONES_EVALUATE, debounced per member, then one kick per job; account-v3 gated).
  // A podium place earned without a game is not awarded (PODIUM_FINISHES_SQL requires one too; D-P12-16).
  const podium = out.participants.filter((p) => p.rank <= 3 && p.games > 0 && p.userId !== null);
  if (podium.length) {
    await safe(async () => {
      const [{ enqueueMilestones }, { prisma }] = await Promise.all([import("@/lib/notify/producers.server"), import("@/lib/prisma")]);
      for (const p of podium) await enqueueMilestones(prisma, { userId: p.userId!, trigger: "tournament", now: input.now });
    });
  }
  const startedAt = t.startedAt?.getTime() ?? input.now.getTime();
  await safe(() =>
    captureTournamentEvents([
      {
        event: "tournament_finalized",
        props: {
          slug: t.slug,
          players: Math.min(256, out.participants.length),
          games: Math.min(20_000, out.games),
          forced: input.forced,
          duration_min: Math.min(24 * 60, Math.max(0, Math.round((input.now.getTime() - startedAt) / 60_000))),
        },
        distinctId: SYSTEM_DISTINCT_ID,
      },
      ...out.participants
        .filter((p) => p.games > 0 && p.userRef)
        .map((p) => ({
          event: "tournament_finished" as const,
          props: { slug: t.slug, rank: Math.min(256, p.rank), of: Math.min(256, out.participants.length), games: Math.min(500, p.games), score: Math.min(2_000, p.score) },
          distinctId: p.userRef!,
        })),
    ]),
  );
}

/** A cancel's effects (admin or backstop): WS-7 removal, purges, audit, PostHog. */
export async function afterCancel(
  t: LockedTournament,
  input: { requestId: string; now: Date; reason: "admin" | "stale"; actor: AuditActor; actorUserId: bigint | null; distinctId: string },
): Promise<void> {
  await safe(() => pushSchedule({ slugs: [], removed: [{ slug: t.slug, reason: "cancelled" }], now: input.now }));
  await safe(() => purgeTournamentCdn(purgeTags(t.slug, CANCEL_PURGE)));
  await safe(() =>
    audit(null, {
      category: "TOURNAMENT",
      action: "tournament.cancelled",
      actorKind: input.actor,
      actorUserId: input.actorUserId,
      targetType: "tournament",
      targetId: t.slug,
      requestId: input.requestId,
      meta: meta(t, { reason: input.reason }),
    }),
  );
  await safe(() =>
    captureTournamentEvent("tournament_cancelled", { slug: t.slug, reason: input.reason, players: Math.min(256, t.participantCount) }, input.distinctId),
  );
}
