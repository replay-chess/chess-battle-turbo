// The socket's in-memory rating cache (phase-09 plan 7.7, 9.6): userRef → pool → the pool rating the matchmaker pairs
// with and the rated session starts from, plus the member's users.id and avatar (what the token does not carry).
//
// Sources, newest wins (plan 7.7 "a value written after a rated game wins over an older token, at > iat"):
//   token   the `r` claim ([rating, rd, games] per pool, rounded; the effective value: row or the seed rule of 8.7),
//           written at the handshake and on `session:refresh_token` with `at` = the token's `iat`. Inexact: no σ, no
//           updatedAt, rounded. A newer token that says the same thing as an exact value keeps the exact value.
//   row     the identity read (`player_ratings` rows of the member, prewarm.ts) and the session load's lateral: exact.
//   finish  the values this process wrote in a rated finish (or a repair): exact.
// Pools without a row and without a token value read as Glickman's defaults (1500 / 350 / 0.06, 0 games): exactly what
// getEffectiveRatings answers for a member with nothing known. ≈ 100 B per active user; memory only, never a query.
import type { RatingClaim } from "@repo/contracts/socket/token";
import { RATING_DEFAULTS } from "@repo/game-core/rating/seed";

export type RatedPool = "BULLET" | "BLITZ" | "RAPID";
export const RATED_POOLS: readonly RatedPool[] = ["BULLET", "BLITZ", "RAPID"];
const CLAIM_KEY: Record<RatedPool, keyof RatingClaim> = { BULLET: "bullet", BLITZ: "blitz", RAPID: "rapid" };

/** One pool rating as the socket holds it. */
export interface PoolRating {
  rating: number;
  rd: number;
  vol: number;
  games: number;
  peak: number | null;
  peakAt: number | null;
  /** Epoch ms of the row's last change (the inactivity clock, plan 8.6 step 0); null when the value is not a row. */
  updatedAt: number | null;
  /** A player_ratings row holds exactly these values (row read, finish, repair). False for token values and defaults. */
  exact: boolean;
  /** The row exists (its seed anchors are already stored; the finish never overwrites them). */
  row: boolean;
  seededFrom: string | null;
  seedRating: number | null;
  seedRd: number | null;
}

/** A stored player_ratings row, as the identity read and loadLiveGame return it. */
export interface RatingRow {
  pool: RatedPool;
  rating: number;
  rd: number;
  volatility: number;
  games: number;
  peak: number | null;
  peakAt: Date | null;
  seededFrom: string | null;
  seedRating: number | null;
  seedRd: number | null;
  updatedAt: Date;
}

interface Slot {
  value: PoolRating;
  /** Epoch ms this value was learnt (token: its iat). */
  at: number;
}

interface UserEntry {
  userId: bigint | null;
  avatarUrl: string | null;
  /** The identity read ran: `pools` holds every row the member has (a missing pool has no row). */
  known: boolean;
  /** Epoch ms of the last identity read (null before the first). */
  identityAt: number | null;
  pools: Partial<Record<RatedPool, Slot>>;
  /** The newest token value per pool, kept apart so a stale row value can give way to it (noRow). */
  tokens: Partial<Record<RatedPool, Slot>>;
}

export function defaultRating(): PoolRating {
  return {
    rating: RATING_DEFAULTS.rating,
    rd: RATING_DEFAULTS.rd,
    vol: RATING_DEFAULTS.volatility,
    games: 0,
    peak: null,
    peakAt: null,
    updatedAt: null,
    exact: false,
    row: false,
    seededFrom: null,
    seedRating: null,
    seedRd: null,
  };
}

export function ratingOfRow(row: Omit<RatingRow, "pool">): PoolRating {
  return {
    rating: row.rating,
    rd: row.rd,
    vol: row.volatility,
    games: row.games,
    peak: row.peak,
    peakAt: row.peakAt ? row.peakAt.getTime() : null,
    updatedAt: row.updatedAt.getTime(),
    exact: true,
    row: true,
    seededFrom: row.seededFrom,
    seedRating: row.seedRating,
    seedRd: row.seedRd,
  };
}

function sameAsClaim(v: PoolRating, t: readonly [number, number, number]): boolean {
  return Math.round(v.rating) === t[0] && Math.round(v.rd) === t[1] && v.games === t[2];
}

export class RatingCache {
  private readonly users = new Map<string, UserEntry>();

  private entry(userRef: string): UserEntry {
    let e = this.users.get(userRef);
    if (!e) {
      e = { userId: null, avatarUrl: null, known: false, identityAt: null, pools: {}, tokens: {} };
      this.users.set(userRef, e);
    }
    return e;
  }

  /** The handshake / refresh token's `r` claim, learnt at `iatMs`. */
  fromToken(userRef: string, claim: RatingClaim | undefined, iatMs: number): void {
    if (!claim) return;
    const e = this.entry(userRef);
    for (const pool of RATED_POOLS) {
      const t = claim[CLAIM_KEY[pool]];
      if (!t) continue;
      const seen = e.tokens[pool];
      if (!seen || seen.at < iatMs) {
        e.tokens[pool] = { at: iatMs, value: { ...defaultRating(), rating: t[0], rd: t[1], games: t[2], row: t[2] > 0 } };
      }
      const slot = e.pools[pool];
      if (slot && slot.at >= iatMs) continue;
      // A newer token minted from the same row: keep the exact values (σ, updatedAt, unrounded).
      if (slot && slot.value.exact && sameAsClaim(slot.value, t)) continue;
      e.pools[pool] = {
        at: iatMs,
        value: {
          ...defaultRating(),
          rating: t[0],
          rd: t[1],
          games: t[2],
          // A token value with games > 0 comes from a row; its anchors are stored already.
          row: t[2] > 0 || (slot?.value.row ?? false),
        },
      };
    }
  }

  /** The identity read: the member's id, avatar and every player_ratings row (`rows` is complete). */
  fromIdentity(userRef: string, identity: { userId: bigint; avatarUrl: string | null; rows: readonly RatingRow[] }, at: number): void {
    const e = this.entry(userRef);
    e.userId = identity.userId;
    e.avatarUrl = identity.avatarUrl;
    e.known = true;
    e.identityAt = e.identityAt === null ? at : Math.max(e.identityAt, at);
    for (const row of identity.rows) {
      const slot = e.pools[row.pool];
      if (slot && slot.value.exact && slot.at > at) continue;
      e.pools[row.pool] = { at, value: ratingOfRow(row) };
    }
    // `rows` is complete: a pool without a row has none.
    for (const pool of RATED_POOLS) if (!identity.rows.some((r) => r.pool === pool)) this.noRow(userRef, pool, at);
  }

  /**
   * The database says the member has no row in `pool` (a session load's lateral, a complete identity read) at `at`.
   * A row value learnt before `at` (a read, a finish this process wrote, a token minted from a row) is stale: the row was
   * deleted since (a persona reset; plan 6.10's recompute/repair rollback). It gives way to the newest seed-rule token
   * value (games 0), else the defaults, so the next rated game starts from what a member without rows starts from.
   * regression: rating-cache-stale (INTEGRATE-3, WP-L's ratings.spec: 1338 → 1567 (+229) after the rows were reset).
   */
  noRow(userRef: string, pool: RatedPool, at: number): void {
    const e = this.users.get(userRef);
    const slot = e?.pools[pool];
    if (!e || !slot || !slot.value.row || slot.at > at) return;
    const t = e.tokens[pool];
    if (t && t.value.games === 0) e.pools[pool] = { at: t.at, value: { ...t.value } };
    else delete e.pools[pool];
  }

  /** A session load learnt a member's id (and, for rated games, the pool row). */
  learnUser(userRef: string, userId: bigint, avatarUrl: string | null): void {
    const e = this.entry(userRef);
    e.userId = userId;
    if (avatarUrl !== null) e.avatarUrl = avatarUrl;
  }

  /** Exact values this process wrote (rated finish, repair) or read (session load), at `at`. */
  set(userRef: string, pool: RatedPool, value: PoolRating, at: number): void {
    const e = this.entry(userRef);
    const slot = e.pools[pool];
    if (slot && slot.at > at) return;
    e.pools[pool] = { at, value: { ...value } };
  }

  /** The member's users.id, when this process learnt it. */
  userId(userRef: string): bigint | null {
    return this.users.get(userRef)?.userId ?? null;
  }

  avatarUrl(userRef: string): string | null {
    return this.users.get(userRef)?.avatarUrl ?? null;
  }

  /** The identity read ran for this member (id and rows known). */
  known(userRef: string): boolean {
    return this.users.get(userRef)?.known ?? false;
  }

  /** Epoch ms of the member's last identity read, or null. */
  identityAt(userRef: string): number | null {
    return this.users.get(userRef)?.identityAt ?? null;
  }

  /** The cached value of one pool, or null (nothing learnt). */
  peek(userRef: string, pool: RatedPool): PoolRating | null {
    const slot = this.users.get(userRef)?.pools[pool];
    return slot ? { ...slot.value } : null;
  }

  /** The effective value: cached, else the defaults (a member with no row and no token value). */
  get(userRef: string, pool: RatedPool): PoolRating {
    return this.peek(userRef, pool) ?? defaultRating();
  }

  get size(): number {
    return this.users.size;
  }
}
