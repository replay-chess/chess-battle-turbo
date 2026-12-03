// Client reads and writes of the profile (phase-10 plan §5.1, §5.2): query options for the §5.1 keys and the
// mutations' request functions. Through `api()` (envelope, error reactions); no zod in the bundle (AP-12).
import type { GameRowDTO, GamesPageMeta } from "@repo/contracts/http/games";
import type { MilestonesData, PlayerCard, PlayerGamesMeta, PlayerPublic, PlayerStatsDTO, PlayerViewer, Pool, RatingHistory } from "@repo/contracts/http/players";
import type { BlockData, ReviewBatchData } from "@repo/contracts/http/profile";
import type { ReportResult } from "@repo/contracts/http/reports";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { qk } from "@/lib/api/keys";
import type { PlayerGamesFilter } from "@/lib/api/keys/account";

const enc = (u: string) => encodeURIComponent(u);
const MIN = 60_000;

export const playerPublicQuery = (u: string) =>
  queryOptions({
    queryKey: qk.players.public(u),
    queryFn: async ({ signal }) => (await api(`/api/players/${enc(u)}`, { signal })).data as unknown as PlayerPublic,
    staleTime: MIN,
    gcTime: 10 * MIN,
  });

export const playerViewerQuery = (u: string, enabled = true) =>
  queryOptions({
    queryKey: qk.players.viewer(u),
    queryFn: async ({ signal }) => (await api(`/api/players/${enc(u)}/me`, { signal })).data as unknown as PlayerViewer,
    staleTime: MIN,
    gcTime: 5 * MIN,
    enabled,
  });

/** Rating history: the own page reads ME-19 (all sources), others PLY-2. */
export const ratingHistoryQuery = (u: string, pool: Pool, own: boolean) =>
  queryOptions({
    queryKey: own ? qk.mine.ratingHistory(pool) : qk.players.ratingHistory(u, pool),
    queryFn: async ({ signal }) =>
      (await api(own ? "/api/me/rating-history" : `/api/players/${enc(u)}/rating-history`, { signal, query: { pool } })).data as unknown as RatingHistory,
    staleTime: 10 * MIN,
    gcTime: 30 * MIN,
  });

export const statsQuery = (u: string, pool: Pool, own: boolean) =>
  queryOptions({
    queryKey: own ? qk.mine.stats(pool) : qk.players.stats(u, pool),
    queryFn: async ({ signal }) =>
      (await api(own ? "/api/me/stats" : `/api/players/${enc(u)}/stats`, { signal, query: { pool } })).data as unknown as PlayerStatsDTO,
    staleTime: 10 * MIN,
    gcTime: 30 * MIN,
  });

export const milestonesQuery = (u: string, own: boolean) =>
  queryOptions({
    queryKey: own ? qk.mine.milestones() : qk.players.milestones(u),
    queryFn: async ({ signal }) =>
      (await api(own ? "/api/me/milestones" : `/api/players/${enc(u)}/milestones`, { signal })).data as unknown as MilestonesData,
    staleTime: 10 * MIN,
    gcTime: 30 * MIN,
  });

export type GamesPage = { rows: GameRowDTO[]; nextCursor: string | null; total: number | null };

/**
 * The Games tab (infinite, 30 a page, ≤ 10 pages kept). Own page: G1 `GET /api/me/games` with the `src`/`legend`
 * filters (member or lapsed reader; `ownArchive` false falls back to PLY-3 on the own handle); others: PLY-3.
 */
export const gamesQuery = (u: string, filter: PlayerGamesFilter, own: boolean, ownArchive: boolean) =>
  infiniteQueryOptions({
    queryKey: [...qk.players.games(u, filter), own && ownArchive ? "mine" : "public"] as const,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<GamesPage> => {
      if (own && ownArchive) {
        const res = await api("/api/me/games", {
          signal,
          query: { result: filter.result, src: filter.src, legend: filter.legend ? "1" : undefined, q: filter.q, cursor: pageParam ?? undefined },
        });
        const meta = (res.meta ?? {}) as unknown as GamesPageMeta;
        return { rows: res.data as unknown as GameRowDTO[], nextCursor: meta.nextCursor ?? null, total: meta.filteredTotal ?? null };
      }
      const res = await api(`/api/players/${enc(u)}/games`, {
        signal,
        query: { result: filter.result, legend: filter.legend ? "1" : undefined, q: filter.q, cursor: pageParam ?? undefined },
      });
      const meta = (res.meta ?? {}) as unknown as PlayerGamesMeta;
      return { rows: res.data as unknown as GameRowDTO[], nextCursor: meta.nextCursor ?? null, total: meta.total ?? null };
    },
    getNextPageParam: (p) => p.nextCursor,
    maxPages: 10,
    staleTime: MIN,
    gcTime: 5 * MIN,
  });

/** The filter popover's live count (`limit=0`). */
export async function countGames(u: string, filter: PlayerGamesFilter, own: boolean, ownArchive: boolean, signal?: AbortSignal): Promise<number | null> {
  if (own && ownArchive) {
    const res = await api("/api/me/games", {
      signal,
      query: { result: filter.result, src: filter.src, legend: filter.legend ? "1" : undefined, q: filter.q, limit: 0 },
    });
    return ((res.meta ?? {}) as unknown as GamesPageMeta).filteredTotal ?? null;
  }
  const res = await api(`/api/players/${enc(u)}/games`, {
    signal,
    query: { result: filter.result, legend: filter.legend ? "1" : undefined, q: filter.q, limit: 0 },
  });
  return ((res.meta ?? {}) as unknown as PlayerGamesMeta).total ?? null;
}

export const playerSearchQuery = (q: string, scope: "public" | "member") =>
  queryOptions({
    queryKey: qk.players.search(q, scope),
    queryFn: async ({ signal }) =>
      ((await api(scope === "member" ? "/api/me/players/search" : "/api/players/search", { signal, query: { q, limit: 5 } })).data as unknown as {
        items: PlayerCard[];
      }).items,
    staleTime: scope === "member" ? MIN : 5 * MIN,
    gcTime: 5 * MIN,
    enabled: q.trim().length >= 2,
  });

export async function blockRequest(username: string): Promise<BlockData> {
  return (await api("/api/me/blocks", { method: "POST", body: { username } })).data as unknown as BlockData;
}

export async function unblockRequest(username: string): Promise<void> {
  await api(`/api/me/blocks/${enc(username)}`, { method: "DELETE" });
}

export async function reviewBatchRequest(refs: readonly string[], idempotencyKey: string): Promise<ReviewBatchData> {
  return (await api("/api/me/games/review-batch", { method: "POST", body: { refs }, idempotencyKey })).data as unknown as ReviewBatchData;
}

export type ReportInput =
  | { targetType: "user"; targetRef: string; reason: "cheating" | "abuse" | "inappropriate_name" | "other"; note?: string }
  | { targetType: "game"; targetRef: string; reportedUserRef: string; reason: "cheating" | "abuse" | "other"; note?: string };

export async function reportRequest(body: ReportInput, idempotencyKey: string): Promise<ReportResult> {
  return (await api("/api/reports", { method: "POST", body, idempotencyKey })).data as unknown as ReportResult;
}

/** `/api/me/games/export.pgn?refs=…` (≤ 500) or `?all=1`: a plain download through a hidden link (no query cache). */
export function exportPgnHref(refs: readonly string[] | "all"): string {
  return refs === "all" ? "/api/me/games/export.pgn?all=1" : `/api/me/games/export.pgn?refs=${refs.map(encodeURIComponent).join(",")}`;
}

/** A fresh Idempotency-Key per click. */
export function newIdempotencyKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
