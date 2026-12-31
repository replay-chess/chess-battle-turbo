// The public challenge projection (phase-09 plan §6.4 "Public challenge projection", §7.1 CHL-2, §11.3): ONE statement
// by `challenges_code_key` with the creator (users), their rating rows (LATERAL over player_ratings_pkey, ≤ 3 rows),
// the two possible linked accounts (the seed rule's inputs when a pool has no row yet), the game (accepted only), the
// practice position's slug and the share's title. Expiry is derived from the database clock (GETs never write).
//
// The creator's billing columns are read to decide `unavailable` (a lapsed creator) and are never returned. The
// position card of a legend start comes from the P8 adapter (`deps.legend`, a cached read on the web: 0 statements
// warm). The record keeps ids as decimal strings so the web may store it in Next's data cache (JSON).
import type {
  ChallengePlayerCard,
  ChallengePublic,
  ChallengeTc,
  PositionPreview,
} from "@repo/contracts/http/challenges";
import { Prisma } from "@repo/db";
import type { GameMetaV1Input } from "@repo/db/json";
import { studySecondsFor } from "@repo/db/games";
import type { SqlClient } from "@repo/db/live";
import { isProvisional } from "@repo/game-core/rating/game";
import { presetOf, presetPool, presetLabel, ratingPoolOf, timeClassOf, type TcPreset } from "@repo/game-core/rules/timeClass";
import { effectiveRatingsOf } from "../ratings/getEffectiveRatings";
import { publicStatusOf, startToWire, type ChallengeStatus, type CreatorColor } from "./challengeState";

/** `(now() AT TIME ZONE 'UTC')`: timestamps are `timestamp(3)` holding UTC (P9 interface-check §0.6). */
export const NOW_UTC = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/** The billing columns that decide whether a creator may still play (never leave the server). */
export interface CreatorBilling {
  role: string;
  subscriptionStatus: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

/** A practice position as a challenge needs it (the web builds it from the P8 adapter's `getPositionForPlay`). */
export interface LegendStart {
  slug: string;
  fen: string;
  /** `chess_positions.id`. */
  positionId: bigint;
  /** |cp| from LEGEND_POOL when the position is in it (rated-eligible at ≤ 150); null = not verified (casual). */
  balanceCp: number | null;
  preview: PositionPreview;
  /** GameMetaV1 input of a game from this position (header, prefix, position card); `source` is added at accept. */
  meta: GameMetaV1Input;
}

export interface ChallengeReadDeps {
  /** P1's rule for the creator: paywall off, admin, or an entitled subscription at `now`. */
  creatorPlays(billing: CreatorBilling, now: Date): boolean;
  /** The P8 adapter (`getPositionForPlay` on the web). */
  legend(slug: string): Promise<LegendStart | null>;
}

/** The DTO plus what the server needs to decide a viewer's state (JSON-safe). */
export interface ChallengeRecord {
  dto: ChallengePublic;
  status: ChallengeStatus;
  creatorId: string;
  acceptedById: string | null;
  creatorPlays: boolean;
}

interface Row {
  code: string;
  status: ChallengeStatus;
  startFrom: string;
  startFen: string;
  initialSeconds: number;
  incrementSeconds: number;
  creatorColor: string;
  rated: boolean;
  expiresAt: Date;
  createdAt: Date;
  creatorId: string;
  acceptedById: string | null;
  expired: boolean;
  dbNow: Date;
  gameRef: string | null;
  positionSlug: string | null;
  shareTitle: string | null;
  shareSubtitle: string | null;
  ref: string;
  name: string | null;
  profilePictureUrl: string | null;
  role: string;
  subscriptionStatus: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  // seed inputs + stored rows (getEffectiveRatings' row shape)
  userId: bigint;
  initialRating: number | null;
  ratingBand: string | null;
  chesscom: unknown;
  lichess: unknown;
  rows: Parameters<typeof effectiveRatingsOf>[0]["rows"];
}

export function challengePublicSql(code: string): Prisma.Sql {
  return Prisma.sql`
    SELECT c.code, c.status::text AS status, c."startFrom"::text AS "startFrom", c."startFen", c."initialSeconds",
           c."incrementSeconds", c."creatorColor", c.rated, c."expiresAt", c."createdAt",
           c."creatorId"::text AS "creatorId", c."acceptedById"::text AS "acceptedById",
           (c."expiresAt" <= ${NOW_UTC}) AS expired, ${NOW_UTC} AS "dbNow",
           g."referenceId" AS "gameRef", p."referenceId" AS "positionSlug", s.title AS "shareTitle", s.subtitle AS "shareSubtitle",
           u."referenceId" AS ref, u.name, u."profilePictureUrl", u.role::text AS role,
           u."subscriptionStatus", u."currentPeriodEnd", u."cancelAtPeriodEnd",
           u.id AS "userId", u."initialRating", u."ratingBand"::text AS "ratingBand", cc.ratings AS chesscom, li.ratings AS lichess,
           pr.rows
      FROM challenges c
      JOIN users u ON u.id = c."creatorId"
      LEFT JOIN linked_accounts cc ON cc."userId" = u.id AND cc.provider = 'CHESSCOM'
      LEFT JOIN linked_accounts li ON li."userId" = u.id AND li.provider = 'LICHESS'
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object('pool', r.pool::text, 'rating', r.rating, 'rd', r.rd, 'volatility', r.volatility,
                                          'games', r.games, 'peak', r.peak, 'seededFrom', r."seededFrom",
                                          'updatedAt', r."updatedAt")) AS rows
          FROM player_ratings r WHERE r."userId" = c."creatorId"
      ) pr ON true
      LEFT JOIN games g ON g.id = c."gameId"
      LEFT JOIN chess_positions p ON p.id = c."chessPositionId"
      LEFT JOIN shares s ON s.id = c."shareId"
     WHERE c.code = ${code}`;
}

// ── DTO parts (pure) ───────────────────────────────────────────────────────────────────────────────────────────────
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** "Martin Kowalski" → "MK", "knightowl_88" → "KN". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/[\s_.-]+/).filter((w) => /\p{L}/u.test(w));
  if (words.length >= 2) return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  return (words[0] ?? "?").slice(0, 2).toUpperCase();
}

/** A users.name as a card shows it (never empty; never an email). */
export function displayNameOf(name: string | null | undefined): string {
  const n = (name ?? "").trim();
  if (!n || n.includes("@")) return "A Replay Chess player";
  return clip(n, 40);
}

function avatarOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** The nine presets only; a stored row always has one (CHL-1 accepts presets only). */
export function challengeTcOf(initialSeconds: number, incrementSeconds: number): ChallengeTc {
  const preset: TcPreset | null = presetOf({ initialSeconds, incrementSeconds });
  if (!preset) throw new Error(`challenge: ${initialSeconds}+${incrementSeconds} is not a hub preset`);
  const { label, long } = presetLabel(preset);
  return {
    preset,
    initialSeconds,
    incrementSeconds,
    label,
    long,
    group: presetPool(preset).toLowerCase() as ChallengeTc["group"],
  };
}

function sideToMoveOf(fen: string): "w" | "b" {
  return fen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
}

/** The share card of a shared start (`/s/<code>`'s title and subtitle; never the sharer or the source game). */
export function sharedPreview(fen: string, title: string | null, subtitle: string | null): PositionPreview {
  return {
    slug: null,
    name: clip(title?.trim() || "Shared position", 80),
    event: subtitle?.trim() ? clip(subtitle.trim(), 80) : null,
    year: null,
    sideToMove: sideToMoveOf(fen),
    afterLabel: null,
    fen,
  };
}

/** The creator as anyone holding the link sees them, with the rating of the challenge's pool. */
export function creatorCardOf(row: Row): ChallengePlayerCard {
  const displayName = displayNameOf(row.name);
  const pool = ratingPoolOf(timeClassOf({ initialSeconds: row.initialSeconds, incrementSeconds: row.incrementSeconds }));
  let rating: number | null = null;
  let provisional = false;
  if (pool) {
    const eff = effectiveRatingsOf({ ...row, ref: row.ref }).pools[pool];
    if (eff.source !== "default") {
      rating = Math.round(eff.rating);
      provisional = isProvisional(eff.games);
    }
  }
  return { ref: row.ref, username: null, displayName, initials: initialsOf(displayName), avatarUrl: avatarOf(row.profilePictureUrl), rating, provisional };
}

function iso(d: Date): string {
  return new Date(d).toISOString();
}

/** Builds the record from the statement's row (the legend card read through `deps.legend`). */
export async function recordOf(row: Row, deps: ChallengeReadDeps): Promise<ChallengeRecord> {
  const now = new Date(row.dbNow);
  const creatorPlays = deps.creatorPlays(
    {
      role: row.role,
      subscriptionStatus: row.subscriptionStatus,
      currentPeriodEnd: row.currentPeriodEnd ? new Date(row.currentPeriodEnd) : null,
      cancelAtPeriodEnd: !!row.cancelAtPeriodEnd,
    },
    now,
  );
  const startFrom = startToWire(row.startFrom);
  let position: PositionPreview | null = null;
  if (startFrom === "legend" && row.positionSlug) {
    const legend = await deps.legend(row.positionSlug);
    position = legend ? { ...legend.preview, fen: row.startFen } : { ...sharedPreview(row.startFen, null, null), name: "Legend position", slug: row.positionSlug };
  } else if (startFrom === "shared") {
    position = sharedPreview(row.startFen, row.shareTitle, row.shareSubtitle);
  }
  const status = publicStatusOf({ status: row.status, expired: row.expired, creatorPlays });
  const dto: ChallengePublic = {
    code: row.code,
    status,
    creator: creatorCardOf(row),
    tc: challengeTcOf(row.initialSeconds, row.incrementSeconds),
    rated: row.rated,
    creatorColor: row.creatorColor as CreatorColor,
    startFrom,
    position,
    studySeconds: studySecondsFor(row.startFen) === 0 ? 0 : 30,
    expiresAt: iso(row.expiresAt),
    createdAt: iso(row.createdAt),
    gameRef: status === "accepted" ? row.gameRef : null,
  };
  return { dto, status: row.status, creatorId: row.creatorId, acceptedById: row.acceptedById, creatorPlays };
}

/** The challenge by code (already normalised), or null. One statement (+ the adapter's cached position read). */
export async function getChallengePublic(db: SqlClient, code: string, deps: ChallengeReadDeps): Promise<ChallengeRecord | null> {
  const rows = await db.$queryRaw<Row[]>(challengePublicSql(code));
  const row = rows[0];
  return row ? recordOf(row, deps) : null;
}
