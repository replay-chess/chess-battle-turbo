// INT-10: turning the socket pairer's pairs into games (phase-12 plan §7.4 INT-10, §8.2 "After INT-10", §8.3, D12-1,
// D12-11, §11.3 "Double booking"). ONE transaction for a batch of ≤ 8 pairs:
//   1. The tournament row FOR SHARE (ACTIVE and before `endsAt`, else every pair → `ended`) with its positions.
//   2. The participant rows of every ref in the batch, FOR UPDATE ordered by id (no deadlock between two batches), with
//      the billing columns the web's `isEntitled()` reads (D-H: membership from the database, never a provider call).
//   3. P9's live-game advisory locks of every member in the batch (`liveGameLockSql`, held to commit), so a quick-match
//      or friend game being created for one of them right now is seen by step 4 or refuses itself (FIX-3).
//   4. One statement of checks: every IN_PROGRESS human game of these members (the tournament's own through
//      `games_tournament_live_idx`) with its `meta.clientPairId`, and the pairs' rated games of the last 24 h (P9 rule 5).
//   5. Both effective ratings in one statement (P9 `getEffectiveRatings`: the stored row, the seed rule, 1500).
//   6. Per accepted pair: P2's `createLiveGame` (one statement: games + both game_players rows) with mode TOURNAMENT,
//      the slot's position (§8.6), `tournamentPositionOrder`, `meta.clientPairId`, study 30 s, phase WAITING, rated by
//      P9's rule; then P2's `loadLiveGame` (the record the socket opens the session from without a read).
// Idempotency: a pair whose `clientPairId` already names a live game of this tournament, or whose two players already
// play exactly this pairing in a game created less than 120 s ago, gets that game back (`created: false`): the outbox's
// retry after a lost response never creates a second game.
import type { LiveGameRecordWire, PairingRefusal } from "@repo/contracts/internal/tournaments";
import { PAIRING_RETRY_WINDOW_MS } from "@repo/contracts/internal/tournaments";
import { Prisma } from "@repo/db";
import { createLiveGame } from "@repo/db/games";
import { emptyGameMeta } from "@repo/db/json";
import { liveGameLockSql, loadLiveGame, type LiveGameRecord } from "@repo/db/live";
import { INITIAL_FEN, STUDY_SECONDS_NON_INITIAL } from "@repo/game-core/constants";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import { ratedDecision, type RatedStart } from "@repo/game-core/rating/rules";
import { timeClassOf } from "@repo/game-core/rules/timeClass";
import { getEffectiveRatings } from "../ratings/getEffectiveRatings";
import { msOf, utcTs } from "./dto";
import type { TransactionRunner } from "./join";
import { ratingPoolFor } from "./limits";
import { slotAt } from "./slot";

export const PAIRING_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;
/** The legacy expiry column of a tournament game (the socket owns its life). */
const GAME_EXPIRES_MS = 24 * 3_600_000;

export interface PairRequest {
  whiteRef: string;
  blackRef: string;
  clientPairId: string;
}

/** What the web's membership rule reads (`isEntitled()` plus the admin bypass). */
export interface MemberBilling {
  role: string;
  isActive: boolean;
  subscriptionStatus: string | null;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
  pausedFrom: Date | null;
  pausedUntil: Date | null;
}

export interface PairingDeps {
  /** P1's rule (WEB `isEntitled()` + admins + the paywall switch), evaluated on the locked rows at `now`. */
  isMember(billing: MemberBilling, now: Date): boolean;
}

export type PairResult =
  | { clientPairId: string; ok: true; game: LiveGameRecord; created: boolean }
  | { clientPairId: string; ok: false; code: PairingRefusal };

export type PairingsOutcome = { kind: "not_found" } | { kind: "ok"; tournamentId: bigint; results: PairResult[] };

interface TournamentRow {
  id: bigint;
  status: string;
  endsAtMs: unknown;
  startedAtMs: unknown;
  durationMinutes: number;
  initialSeconds: number;
  incrementSeconds: number;
  positions: { order: number; fen: string; label: string; chessPositionId: string | null }[] | null;
}

interface MemberRow extends MemberBilling {
  userId: bigint;
  ref: string;
  name: string;
  withdrawn: boolean;
}

interface LiveJson {
  ref: string;
  w: string | null;
  b: string | null;
  here: boolean;
  cpid: string | null;
  createdAtMs: number;
}

/** The rated start of a tournament position: the standard start, a verified LEGEND_POOL position, else casual. */
export function ratedStartOf(fen: string): RatedStart {
  const key = (f: string) => f.trim().split(/\s+/).slice(0, 4).join(" ");
  if (key(fen) === key(INITIAL_FEN)) return { kind: "standard" };
  const pool = LEGEND_POOL.find((e) => key(e.fen) === key(fen));
  return pool ? { kind: "legend", balanceCp: pool.balanceCp } : { kind: "position" };
}

export function tournamentForPairingSql(slug: string): Prisma.Sql {
  return Prisma.sql`
    SELECT t.id, t.status::text AS status, (extract(epoch FROM t."endsAt") * 1000)::float8 AS "endsAtMs",
           (extract(epoch FROM t."startedAt") * 1000)::float8 AS "startedAtMs", t."durationMinutes",
           t."initialTimeSeconds" AS "initialSeconds", t."incrementSeconds",
           (SELECT json_agg(json_build_object('order', tp."order", 'fen', tp.fen, 'label', tp.label,
                                              'chessPositionId', tp."chessPositionId"::text) ORDER BY tp."order")
              FROM tournament_positions tp WHERE tp."tournamentId" = t.id) AS positions
      FROM tournaments t WHERE t.slug = ${slug} AND t.slug IS NOT NULL
     FOR SHARE OF t`;
}

export function pairingMembersSql(tournamentId: bigint, refs: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    SELECT p."userId", u."referenceId" AS ref,
           left(coalesce(nullif(btrim(u."displayName"), ''), nullif(btrim(u.name), ''), p."displayName", 'Replay Chess player'), 40) AS name,
           (p."withdrawnAt" IS NOT NULL) AS withdrawn, u.role::text AS role, u."isActive",
           u."subscriptionStatus", u."cancelAtPeriodEnd", u."currentPeriodEnd", u."pausedFrom", u."pausedUntil"
      FROM tournament_participants p JOIN users u ON u.id = p."userId"
     WHERE p."tournamentId" = ${tournamentId}::bigint AND u."referenceId" = ANY(${[...refs]}::text[])
     ORDER BY p.id
       FOR UPDATE OF p`;
}

export function pairingChecksSql(tournamentId: bigint, userIds: readonly bigint[], now: Date): Prisma.Sql {
  const ids = userIds.map(String);
  return Prisma.sql`
    SELECT
      (SELECT json_agg(json_build_object('ref', g."referenceId", 'w', g."whitePlayerId"::text, 'b', g."blackPlayerId"::text,
                                         'here', g."tournamentId" IS NOT DISTINCT FROM ${tournamentId}::bigint,
                                         'cpid', g.meta ->> 'clientPairId',
                                         'createdAtMs', (extract(epoch FROM g."createdAt") * 1000)::float8))
         FROM games g
        WHERE g.status = 'IN_PROGRESS' AND g.mode IN ('ONLINE', 'FRIEND', 'TOURNAMENT')
          AND (g."whitePlayerId" = ANY(${ids}::bigint[]) OR g."blackPlayerId" = ANY(${ids}::bigint[]))) AS live,
      (SELECT json_agg(json_build_object('u', c."userId"::text, 'o', c."opponentUserId"::text, 'n', c.n))
         FROM (SELECT gp."userId", gp."opponentUserId", count(*)::int AS n FROM game_players gp
                WHERE gp."userId" = ANY(${ids}::bigint[]) AND gp."opponentUserId" = ANY(${ids}::bigint[]) AND gp.rated
                  AND gp.result IN ('WIN', 'LOSS', 'DRAW') AND gp."endedAt" > ${utcTs(new Date(now.getTime() - 24 * 3_600_000))}
                GROUP BY gp."userId", gp."opponentUserId") c) AS caps`;
}

export async function createPairings(
  db: TransactionRunner,
  input: { slug: string; pairs: readonly PairRequest[]; now: Date },
  deps: PairingDeps,
): Promise<PairingsOutcome> {
  const now = input.now;
  return db.$transaction(async (tx) => {
    const tRows = await tx.$queryRaw<TournamentRow[]>(tournamentForPairingSql(input.slug));
    const t = tRows[0];
    if (!t) return { kind: "not_found" } as const;
    const tournamentId = BigInt(t.id);
    const endsAt = msOf(t.endsAtMs);
    const refuseAll = (code: PairingRefusal) => input.pairs.map((p) => ({ clientPairId: p.clientPairId, ok: false as const, code }));
    if (t.status !== "ACTIVE" || endsAt === null || now.getTime() >= endsAt) {
      return { kind: "ok", tournamentId, results: refuseAll("ended") } as const;
    }

    const refs = [...new Set(input.pairs.flatMap((p) => [p.whiteRef, p.blackRef]))];
    const members = new Map<string, MemberRow>();
    for (const r of await tx.$queryRaw<Record<string, unknown>[]>(pairingMembersSql(tournamentId, refs))) {
      members.set(String(r.ref), {
        userId: BigInt(r.userId as bigint),
        ref: String(r.ref),
        name: String(r.name ?? ""),
        withdrawn: r.withdrawn === true,
        role: String(r.role),
        isActive: r.isActive !== false,
        subscriptionStatus: typeof r.subscriptionStatus === "string" ? r.subscriptionStatus : null,
        cancelAtPeriodEnd: r.cancelAtPeriodEnd === true,
        currentPeriodEnd: r.currentPeriodEnd instanceof Date ? r.currentPeriodEnd : r.currentPeriodEnd ? new Date(String(r.currentPeriodEnd)) : null,
        pausedFrom: r.pausedFrom instanceof Date ? r.pausedFrom : r.pausedFrom ? new Date(String(r.pausedFrom)) : null,
        pausedUntil: r.pausedUntil instanceof Date ? r.pausedUntil : r.pausedUntil ? new Date(String(r.pausedUntil)) : null,
      });
    }
    const ids = [...members.values()].map((m) => m.userId);
    if (ids.length === 0) return { kind: "ok", tournamentId, results: refuseAll("not_participant") } as const;

    await tx.$executeRaw(liveGameLockSql(ids));
    const [checks] = await tx.$queryRaw<{ live: LiveJson[] | null; caps: { u: string; o: string; n: number }[] | null }[]>(
      pairingChecksSql(tournamentId, ids, now),
    );
    const live = checks?.live ?? [];
    const caps = checks?.caps ?? [];
    const ratings = await getEffectiveRatings(tx, ids);
    const tc = { initialSeconds: Number(t.initialSeconds), incrementSeconds: Number(t.incrementSeconds) };
    const pool = ratingPoolFor(tc);
    const ratingOf = (id: bigint): number | null => {
      const eff = ratings.get(id)?.pools[pool];
      return eff ? Math.round(eff.rating) : null;
    };
    const positions = (t.positions ?? []).slice().sort((a, b) => a.order - b.order);
    const startedAt = msOf(t.startedAtMs);

    const busy = new Set<string>();
    for (const g of live) {
      if (g.w) busy.add(g.w);
      if (g.b) busy.add(g.b);
    }
    const results: PairResult[] = [];
    const refsToLoad: { index: number; ref: string; created: boolean }[] = [];
    for (const pair of input.pairs) {
      const w = members.get(pair.whiteRef);
      const b = members.get(pair.blackRef);
      const refuse = (code: PairingRefusal) => results.push({ clientPairId: pair.clientPairId, ok: false, code });
      if (!w || !b || w.withdrawn || b.withdrawn || w.userId === b.userId) {
        refuse("not_participant");
        continue;
      }
      // The retry path: the same pairing id, or exactly this pair created moments ago, answers the existing game.
      const existing =
        live.find((g) => g.here && g.cpid === pair.clientPairId) ??
        live.find(
          (g) =>
            g.here &&
            g.w === String(w.userId) &&
            g.b === String(b.userId) &&
            now.getTime() - Number(g.createdAtMs) < PAIRING_RETRY_WINDOW_MS,
        );
      if (existing) {
        refsToLoad.push({ index: results.length, ref: existing.ref, created: false });
        results.push({ clientPairId: pair.clientPairId, ok: false, code: "in_game" });
        continue;
      }
      if (!deps.isMember(w, now) || !deps.isMember(b, now)) {
        refuse("not_member");
        continue;
      }
      if (busy.has(String(w.userId)) || busy.has(String(b.userId))) {
        refuse("in_game");
        continue;
      }
      const slot = positions.length ? Math.min(positions.length - 1, slotAt({ startedAt, durationMinutes: Number(t.durationMinutes), positionsCount: positions.length }, now)) : 0;
      const pos = positions[slot] ?? { order: 0, fen: INITIAL_FEN, label: "", chessPositionId: null };
      const pairCount = caps.find((c) => c.u === String(w.userId) && c.o === String(b.userId))?.n ?? 0;
      const rated = ratedDecision({
        mode: "TOURNAMENT",
        start: ratedStartOf(pos.fen),
        timeClass: timeClassOf(tc),
        whiteUserId: w.userId,
        blackUserId: b.userId,
        bothHumanMembers: true,
        pairRatedGames24h: Number(pairCount),
      }).rated;
      const created = await createLiveGame(tx, {
        mode: "TOURNAMENT",
        creatorId: w.userId,
        opponentId: b.userId,
        white: { userId: w.userId, name: w.name, rating: ratingOf(w.userId) },
        black: { userId: b.userId, name: b.name, rating: ratingOf(b.userId) },
        startingFen: pos.fen,
        initialTimeSeconds: tc.initialSeconds,
        incrementSeconds: tc.incrementSeconds,
        status: "IN_PROGRESS",
        phase: "WAITING",
        studySeconds: STUDY_SECONDS_NON_INITIAL,
        rated,
        chessPositionId: pos.chessPositionId ? BigInt(pos.chessPositionId) : null,
        tournamentId,
        tournamentPositionOrder: pos.order,
        // The game header's left side names the arena position ("Opera Game, Paris 1858"; plan §4.6, verify-1 UI 15).
        meta: { ...emptyGameMeta(), header: pos.label.trim().slice(0, 80), clientPairId: pair.clientPairId },
        expiresAt: new Date(now.getTime() + GAME_EXPIRES_MS),
        now,
      });
      busy.add(String(w.userId));
      busy.add(String(b.userId));
      refsToLoad.push({ index: results.length, ref: created.ref, created: true });
      results.push({ clientPairId: pair.clientPairId, ok: false, code: "in_game" });
    }
    for (const item of refsToLoad) {
      const record = await loadLiveGame(tx, item.ref);
      const clientPairId = results[item.index]!.clientPairId;
      results[item.index] = record
        ? { clientPairId, ok: true, game: record, created: item.created }
        : { clientPairId, ok: false, code: "in_game" };
    }
    return { kind: "ok", tournamentId, results } as const;
  }, PAIRING_TX_OPTIONS);
}

// ── The wire form of P2's LiveGameRecord (CT/internal/tournaments.ts LiveGameRecordWire) ────────────────────────────
const big = (v: bigint | null): string | null => (v === null ? null : v.toString());
const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

/** bigints → decimal strings, Dates → ISO; the socket revives it (P12-D). */
export function toLiveGameWire(r: LiveGameRecord): LiveGameRecordWire {
  const side = (s: LiveGameRecord["white"]) =>
    s ? { userId: s.userId.toString(), ref: s.ref, name: s.name.slice(0, 100), rating: s.rating, title: s.title, avatarUrl: s.avatarUrl } : null;
  const poolRating = (p: NonNullable<NonNullable<LiveGameRecord["ratings"]>["w"]> | null) =>
    p
      ? {
          rating: p.rating,
          rd: p.rd,
          volatility: p.volatility,
          games: p.games,
          peak: p.peak,
          peakAt: iso(p.peakAt),
          seededFrom: p.seededFrom,
          seedRating: p.seedRating,
          seedRd: p.seedRd,
          updatedAt: p.updatedAt.toISOString(),
        }
      : null;
  return {
    id: r.id.toString(),
    ref: r.ref,
    status: r.status,
    mode: r.mode,
    rated: r.rated,
    timeClass: r.timeClass,
    startingFen: r.startingFen,
    startPly: r.startPly,
    studySeconds: r.studySeconds,
    initialTimeSeconds: r.initialTimeSeconds,
    incrementSeconds: r.incrementSeconds,
    moves: r.moves,
    moveClocksMs: r.moveClocksMs,
    plyCount: r.plyCount,
    fen: r.fen,
    whiteTimeMs: r.whiteTimeMs,
    blackTimeMs: r.blackTimeMs,
    clockRunning: r.clockRunning,
    phase: r.phase,
    phaseEndsAt: iso(r.phaseEndsAt),
    lastMoveAt: iso(r.lastMoveAt),
    startedAt: iso(r.startedAt),
    completedAt: iso(r.completedAt),
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    endMethod: r.endMethod,
    outcome: r.outcome,
    botElo: r.botElo,
    creatorId: big(r.creatorId),
    opponentId: big(r.opponentId),
    rematchOfId: big(r.rematchOfId),
    rematchOfRef: r.rematchOfRef,
    chessPositionId: big(r.chessPositionId),
    openingId: big(r.openingId),
    tournament: r.tournament ? { id: r.tournament.id.toString(), ref: r.tournament.ref, name: r.tournament.name.slice(0, 100) } : null,
    meta: r.meta ? (JSON.parse(JSON.stringify(r.meta)) as Record<string, unknown>) : null,
    white: side(r.white),
    black: side(r.black),
    whiteName: r.whiteName,
    blackName: r.blackName,
    whiteRating: r.whiteRating,
    blackRating: r.blackRating,
    ...(r.ratings === undefined ? {} : { ratings: r.ratings ? { pool: r.ratings.pool, w: poolRating(r.ratings.w), b: poolRating(r.ratings.b) } : null }),
  };
}
