// Tournament reads and mutations (phase-12 plan §5.1–5.6, §5.8). Keys only from `qk.tournaments` (lib/api/keys/
// tournament.ts); responses through api() with the schema passed as `NODE_ENV === "production" ? undefined : Schema`,
// so zod stays out of the production client chunks (AP-12). Every first paint is seeded by the RSC through the server
// DAL (P12-C2's lib/data/tournaments.ts); these options are what the client refetches, pages and patches.
//
// Freshness (§5.1): the snapshot and the standings are Infinity while the arena room is watched (the socket patches
// them) and 30 s otherwise; `me` is 0 while watched (patched by events) and 10 s otherwise; the results are immutable;
// `resultsMe` is 0 while analyses are pending. No polling anywhere (§5.9).
import {
  infiniteQueryOptions,
  queryOptions,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  InviteData as InviteSchema,
  JoinData as JoinSchema,
  ListTournamentsData as ListSchema,
  MyResults as MyResultsSchema,
  MyTournamentState as MyStateSchema,
  MyTournamentsData as MineSchema,
  ParticipantsData as ParticipantsSchema,
  ResultsData as ResultsSchema,
  StandingsData as StandingsSchema,
  StartTournamentData as StartSchema,
  TournamentSnapshot as SnapshotSchema,
} from "@repo/contracts/http/tournaments";
import type {
  InviteData,
  JoinData,
  ListTournamentsData,
  MyResults,
  MyTournamentsData,
  MyTournamentState,
  ParticipantRow,
  ResultsData,
  StandingsData,
  StartTournamentData,
  TournamentCard,
  TournamentSnapshot,
} from "@repo/contracts/http/tournaments";
import { api } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import type { ListTab } from "./derive";
import { standingsCacheOf, type StandingsCache, type StandingsPage } from "./standings";

// ── Paths ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const enc = encodeURIComponent;
export const TOURNAMENT_API = {
  list: "/api/tournaments",
  mine: "/api/me/tournaments",
  detail: (slug: string) => `/api/tournaments/${enc(slug)}`,
  participants: (slug: string) => `/api/tournaments/${enc(slug)}/participants`,
  leave: (slug: string) => `/api/tournaments/${enc(slug)}/participants/me`,
  standings: (slug: string) => `/api/tournaments/${enc(slug)}/standings`,
  me: (slug: string) => `/api/tournaments/${enc(slug)}/me`,
  start: (slug: string) => `/api/tournaments/${enc(slug)}/start`,
  results: (slug: string) => `/api/tournaments/${enc(slug)}/results`,
  resultsMe: (slug: string) => `/api/tournaments/${enc(slug)}/results/me`,
  invite: (code: string) => `/api/tournament-invites/${enc(code)}`,
} as const;

/** `meta.nextCursor` of a paged answer, or null. */
function cursorOf(meta: Record<string, unknown> | undefined): string | null {
  const c = meta?.nextCursor;
  return typeof c === "string" && c ? c : typeof c === "number" ? String(c) : null;
}

// ── TOU-1 list, TOU-13 mine ────────────────────────────────────────────────────────────────────────────────────────

export type ListPage = ListTournamentsData & { nextCursor: string | null };

export async function fetchTournamentList(tab: ListTab, cursor: string | undefined, signal?: AbortSignal): Promise<ListPage> {
  const schema = process.env.NODE_ENV === "production" ? undefined : ListSchema;
  const { data, meta } = await api(TOURNAMENT_API.list, { schema, signal, query: { tab, cursor } });
  return { ...(data as ListTournamentsData), nextCursor: cursorOf(meta) };
}

/**
 * fix-r16 item 1: an invite-only arena's public reads answer only with its code (`c`; features/tournaments/access.ts).
 * The page hands the code to its screen for a viewer who may see the arena (a participant, an admin, a holder of the
 * invite link), which registers it here; every read of that slug then carries it.
 */
const arenaCodes = new Map<string, string>();
export function setArenaAccessCode(slug: string, code: string | null | undefined): void {
  if (code) arenaCodes.set(slug, code);
  else arenaCodes.delete(slug);
}
export function arenaCodeQuery(slug: string): { c?: string } {
  const c = arenaCodes.get(slug);
  return c ? { c } : {};
}
/**
 * A `/t/<slug>…` page path with the arena's code when this page was opened with it (`?c=`: a holder of the code who
 * has not joined), so the room → results move keeps access. A participant, the host or an admin needs no code in the
 * URL and gets none (the invite code stays out of their address bar).
 */
export function withArenaCode(slug: string, path: string): string {
  const c = arenaCodes.get(slug);
  if (!c || !path.startsWith("/t/")) return path;
  if (typeof window === "undefined" || !new URLSearchParams(window.location.search).has("c")) return path;
  return `${path}${path.includes("?") ? "&" : "?"}c=${encodeURIComponent(c)}`;
}

export function tournamentListQuery(tab: ListTab) {
  return infiniteQueryOptions({
    queryKey: qk.tournaments.list(tab),
    queryFn: ({ pageParam, signal }) => fetchTournamentList(tab, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: ListPage) => last.nextCursor ?? undefined,
    staleTime: 30_000,
    meta: { object: "tournaments" },
  });
}

/** Every loaded card of a tab, in server order. */
export function listCards(data: { pages: ListPage[] } | undefined): TournamentCard[] {
  return data ? data.pages.flatMap((p) => p.items) : [];
}

export async function fetchMyTournaments(signal?: AbortSignal): Promise<MyTournamentsData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : MineSchema;
  const { data } = await api(TOURNAMENT_API.mine, { schema, signal });
  return data as MyTournamentsData;
}

export function myTournamentsQuery(enabled: boolean) {
  return queryOptions({
    queryKey: qk.tournaments.mine(),
    queryFn: ({ signal }) => fetchMyTournaments(signal),
    staleTime: 30_000,
    enabled,
    meta: { object: "your tournaments" },
  });
}

// ── TOU-2 snapshot, TOU-7 me ───────────────────────────────────────────────────────────────────────────────────────

export async function fetchSnapshot(slug: string, signal?: AbortSignal): Promise<TournamentSnapshot> {
  const schema = process.env.NODE_ENV === "production" ? undefined : SnapshotSchema;
  const { data } = await api(TOURNAMENT_API.detail(slug), { schema, signal, query: arenaCodeQuery(slug) });
  return data as TournamentSnapshot;
}

export function tournamentDetailQuery(slug: string, watched: boolean) {
  return queryOptions({
    queryKey: qk.tournaments.detail(slug),
    queryFn: ({ signal }) => fetchSnapshot(slug, signal),
    staleTime: watched ? Infinity : 30_000,
    refetchOnWindowFocus: !watched,
    meta: { object: "the tournament" },
  });
}

export async function fetchMyState(slug: string, signal?: AbortSignal): Promise<MyTournamentState> {
  const schema = process.env.NODE_ENV === "production" ? undefined : MyStateSchema;
  const { data } = await api(TOURNAMENT_API.me(slug), { schema, signal, query: arenaCodeQuery(slug) });
  return data as MyTournamentState;
}

export function myTournamentStateQuery(slug: string, opts: { watched: boolean; enabled: boolean }) {
  return queryOptions({
    queryKey: qk.tournaments.me(slug),
    queryFn: ({ signal }) => fetchMyState(slug, signal),
    staleTime: opts.watched ? 0 : 10_000,
    enabled: opts.enabled,
    meta: { object: "your place in the tournament" },
  });
}

// ── TOU-6 standings (infinite, rank cursor) ────────────────────────────────────────────────────────────────────────

export async function fetchStandings(
  slug: string,
  opts: { after?: number; minVersion?: number; signal?: AbortSignal } = {},
): Promise<StandingsPage> {
  const schema = process.env.NODE_ENV === "production" ? undefined : StandingsSchema;
  const { data, meta } = await api(TOURNAMENT_API.standings(slug), {
    schema,
    signal: opts.signal,
    query: { after: opts.after, minVersion: opts.minVersion, ...arenaCodeQuery(slug) },
  });
  const d = data as StandingsData;
  const next = cursorOf(meta);
  return { ...d, nextAfter: next === null ? null : Number(next) };
}

export function standingsQuery(slug: string, watched: boolean) {
  return infiniteQueryOptions({
    queryKey: qk.tournaments.standings(slug),
    queryFn: ({ pageParam, signal }) => fetchStandings(slug, { after: pageParam, signal }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last: StandingsPage) => last.nextAfter ?? undefined,
    staleTime: watched ? Infinity : 30_000,
    refetchOnWindowFocus: false,
    meta: { object: "the standings" },
  });
}

/**
 * A version gap or a stale cache after a reconnect (§5.4): page 1 at `minVersion` (one CDN entry per version) replaces
 * the cached pages; later pages load again on scroll.
 */
export async function refetchStandings(qc: QueryClient, slug: string, minVersion: number): Promise<void> {
  try {
    const page = await fetchStandings(slug, { minVersion });
    qc.setQueryData<StandingsCache>(qk.tournaments.standings(slug), standingsCacheOf(page, page.nextAfter));
  } catch (err) {
    // Keep the rows as last seen; the list shows "Couldn't refresh standings" + Retry (§4.5).
    qc.setQueryData(standingsErrorKey(slug), err instanceof ApiError ? err.code : "network");
  }
}

/** A failed refetch keeps the old rows and flags the inline error line (cleared by the next good refetch). */
export const standingsErrorKey = (slug: string) => [...qk.tournaments.standings(slug), "error"] as const;

// ── TOU-3 participants (infinite) ──────────────────────────────────────────────────────────────────────────────────

export type ParticipantsPage = { rows: ParticipantRow[]; nextCursor: string | null };
export type ParticipantsCache = { pages: ParticipantsPage[]; pageParams: (string | undefined)[] };

export async function fetchParticipants(slug: string, q: string, cursor: string | undefined, signal?: AbortSignal): Promise<ParticipantsPage> {
  const schema = process.env.NODE_ENV === "production" ? undefined : ParticipantsSchema;
  const { data, meta } = await api(TOURNAMENT_API.participants(slug), { schema, signal, query: { q: q || undefined, cursor, ...arenaCodeQuery(slug) } });
  return { rows: data as ParticipantRow[], nextCursor: cursorOf(meta) };
}

export function participantsQuery(slug: string, q: string, watched: boolean) {
  return infiniteQueryOptions({
    queryKey: qk.tournaments.participants(slug, q),
    queryFn: ({ pageParam, signal }) => fetchParticipants(slug, q, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: ParticipantsPage) => last.nextCursor ?? undefined,
    staleTime: watched && q === "" ? Infinity : 30_000,
    refetchOnWindowFocus: false,
    meta: { object: "the players" },
  });
}

// ── TOU-11 results, TOU-11m my results, TOU-12 invite ──────────────────────────────────────────────────────────────

export async function fetchResults(slug: string, signal?: AbortSignal): Promise<ResultsData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : ResultsSchema;
  const { data } = await api(TOURNAMENT_API.results(slug), { schema, signal, query: arenaCodeQuery(slug) });
  return data as ResultsData;
}

export function resultsQuery(slug: string) {
  return queryOptions({
    queryKey: qk.tournaments.results(slug),
    queryFn: ({ signal }) => fetchResults(slug, signal),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    meta: { object: "the results" },
  });
}

export async function fetchMyResults(slug: string, signal?: AbortSignal): Promise<MyResults> {
  const schema = process.env.NODE_ENV === "production" ? undefined : MyResultsSchema;
  const { data } = await api(TOURNAMENT_API.resultsMe(slug), { schema, signal, query: arenaCodeQuery(slug) });
  return data as MyResults;
}

export function myResultsQuery(slug: string, enabled: boolean) {
  return queryOptions({
    queryKey: qk.tournaments.resultsMe(slug),
    queryFn: ({ signal }) => fetchMyResults(slug, signal),
    staleTime: (query) => ((query.state.data as MyResults | undefined)?.pendingAnalyses ? 0 : 60_000),
    enabled,
    meta: { object: "your results" },
  });
}

export async function fetchInvite(code: string, tag: string | null, signal?: AbortSignal): Promise<InviteData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : InviteSchema;
  const { data } = await api(TOURNAMENT_API.invite(code), { schema, signal, query: { i: tag ?? undefined } });
  return data as InviteData;
}

export function inviteQuery(code: string, tag: string | null) {
  return queryOptions({
    queryKey: qk.tournaments.invite(code, tag),
    queryFn: ({ signal }) => fetchInvite(code, tag, signal),
    staleTime: 30_000,
    meta: { object: "the invite" },
  });
}

// ── Mutations (§5.3 step 2, §5.4 "Mutations on this screen"): never optimistic (capacity, CDL §3.6) ─────────────────

/** The join outcome a screen maps to a state (§5.3 step 3); 401/402 are handled by the global reaction first. */
export type JoinFailure = "full" | "closed" | "not_found" | "rate_limited" | "maintenance" | "paywalled" | "error";

export function joinFailureOf(err: unknown): JoinFailure {
  if (!(err instanceof ApiError)) return "error";
  switch (err.code) {
    case "conflict":
      return err.reason === "tournament_full" ? "full" : err.reason === "registration_closed" ? "closed" : "error";
    case "forbidden":
    case "not_found":
      return "not_found";
    case "rate_limited":
      return "rate_limited";
    case "maintenance":
      return "maintenance";
    case "subscription_required":
    case "payment_update_required":
      return "paywalled";
    default:
      return "error";
  }
}

/** After a join or leave: `me` and `mine` from the response, the snapshot and the list tabs marked stale (no refetch). */
export function applyMembership(qc: QueryClient, slug: string, me: MyTournamentState): void {
  qc.setQueryData(qk.tournaments.me(slug), me);
  qc.setQueryData<MyTournamentsData>(qk.tournaments.mine(), (old) => {
    if (!old) return old;
    const rest = old.items.filter((i) => i.slug !== slug);
    if (!me.participant) return { items: rest };
    const prev = old.items.find((i) => i.slug === slug);
    return { items: [...rest, prev ?? { slug, phase: "lobby", rank: me.row?.rank ?? null, score: me.row?.score ?? 0, card: null }] };
  });
  void qc.invalidateQueries({ queryKey: qk.tournaments.detail(slug), exact: true, refetchType: "none" });
  void qc.invalidateQueries({ queryKey: [...qk.tournaments.all(), "list"], refetchType: "none" });
}

export function useJoinTournament(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (inviteCode: string | null): Promise<JoinData> => {
      const schema = process.env.NODE_ENV === "production" ? undefined : JoinSchema;
      const { data } = await api(TOURNAMENT_API.participants(slug), {
        schema,
        method: "POST",
        body: inviteCode ? { inviteCode } : {},
      });
      return data as JoinData;
    },
    onSuccess: (data) => applyMembership(qc, slug, data.me),
    meta: { verb: "join", object: "the tournament", errorCopy: "Failed to join the tournament" },
  });
}

export function useLeaveTournament(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<void> => {
      await api(TOURNAMENT_API.leave(slug), { method: "DELETE" });
    },
    onSuccess: () => {
      const prev = qc.getQueryData<MyTournamentState>(qk.tournaments.me(slug));
      applyMembership(qc, slug, {
        participant: false,
        isHost: prev?.isHost ?? false,
        canLeave: false,
        seed: null,
        of: Math.max(0, (prev?.of ?? 1) - 1),
        row: null,
        state: "not_participant",
        currentGameRef: null,
        inviteUrl: prev?.isHost ? prev.inviteUrl : null,
        accessCode: prev?.isHost ? prev.accessCode : null,
        entitled: prev?.entitled ?? false,
      });
    },
    meta: { verb: "leave", object: "the tournament" },
  });
}

export function useStartTournament(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<StartTournamentData> => {
      const schema = process.env.NODE_ENV === "production" ? undefined : StartSchema;
      const { data } = await api(TOURNAMENT_API.start(slug), { schema, method: "POST", body: {} });
      return data as StartTournamentData;
    },
    onSuccess: (data) => {
      // The response flips the snapshot to live at once; `tournament:started` follows over the socket.
      qc.setQueryData<TournamentSnapshot>(qk.tournaments.detail(slug), (old) =>
        old
          ? {
              ...old,
              tournament: { ...old.tournament, phase: "live", startedAt: data.startedAt, endsAt: data.endsAt, lateJoinUntil: data.lateJoinUntil },
            }
          : old,
      );
    },
    meta: { verb: "start", object: "the tournament" },
  });
}

/** The start/leave failure toast (§5.8): reasons → the plan's copy; null when the global reaction covers it. */
export function startFailureReason(err: unknown): "not_host" | "not_enough_players" | "already_started" | null {
  if (!(err instanceof ApiError)) return null;
  if (err.code === "forbidden" && err.reason === "not_host") return "not_host";
  if (err.code === "conflict" && (err.reason === "not_enough_players" || err.reason === "already_started")) return err.reason;
  return null;
}
