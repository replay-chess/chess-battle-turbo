"use client";
// The realtime side of the lobby, the live arena and the game strip (phase-12 plan §5.4 "One hook owns the realtime
// side", §5.5 "Live"): one `tournament:watch` per (re)connect, the room's events patched into the query cache, the
// arena store kept in step with the server, and Find Match / Cancel as socket commands.
//
// The work is in `subscribeTournamentRoom`, a plain function over a `RealtimeLike` and a QueryClient, so
// useTournamentRoom.test.ts drives it against a fake realtime and a real QueryClient. The hook only wires it to the
// tab's connection, the router and the toasts.
//
// Holds: `lobby` (non-critical: disconnects after 5 min hidden) while the screen is mounted; `arena_search` (critical,
// lib/realtime/connection.ts) while a search runs, released when this tab's arena store leaves `searching`.
// Signed-out viewers have no socket (P2 issues tokens to signed-in users only): `getRealtime()` is null or never
// connects, and the screen keeps the RSC snapshot plus focus refetch (§5.4 last bullets). No polling while the socket is
// down (D12-5): the standings stay as last seen and resync through the watch ack's `standingsVersion`.
import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type {
  MyTournamentState,
  ParticipantRow,
  TopBoardView,
  TournamentSnapshot,
} from "@repo/contracts/http/tournaments";
import type {
  TournamentCancelledEvent,
  TournamentEndedEvent,
  TournamentPlayerJoinedEvent,
  TournamentPlayerLeftEvent,
  TournamentStandingsDeltaEvent,
  TournamentTopBoardEvent,
  TournamentUpdatedEvent,
  TournamentWatchOk,
} from "@repo/contracts/socket/tournament";
import type { AckError, CommandAck, CommandName, CommandPayload } from "@repo/contracts/socket/commands";
import { qk } from "@/lib/api/keys";
import { getRealtime, type Hold } from "@/lib/realtime/connection";
import { loadFrameValidator } from "@/lib/realtime/validate.dev";
import { arenaEntry, dispatchArena, needsReEmit, useArenaStore } from "./arenaStore";
import { refetchStandings, type ParticipantsCache } from "./queries";
import { applyStandingsDelta, localVersion, shiftRank, type StandingsCache } from "./standings";

/** The part of RealtimeConnection the room needs (the fake in the test implements exactly this). */
export type RealtimeLike = {
  acquire(hold: Hold): () => void;
  room(key: string, join: () => Promise<void>, leave: () => void): () => void;
  on<P>(event: string, fn: (payload: P) => void): () => void;
  command<N extends CommandName>(name: N, payload: CommandPayload<N>, timeoutMs?: number): Promise<CommandAck<N>>;
  isLive(): boolean;
};

export type RoomMode = "arena" | "strip";

export type RoomDeps = {
  now: () => number;
  /** The post-restart spread before a standings refetch (§5.4, CA AP-25): `sleep(random × 2000)`. */
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  /** `tournament:ended` (arena mode): go to the results (after 2 s, at once when the viewer is not in a game). */
  onEnded?: (e: TournamentEndedEvent, inGame: boolean) => void;
  /** `tournament:cancelled`: leave for `/tournaments?cancelled=<slug>` with the toast. */
  onCancelled?: (e: TournamentCancelledEvent) => void;
  /** `tournament:updated { delayed }`: the lobby's "We moved the start" line. */
  onDelayed?: (startsAt: number) => void;
};

/** The client key of the room's rejoin entry (not a server room name: the server picks the room on watch). */
export const arenaRoomKey = (slug: string) => `arena/${slug}`;

/** The room events this module listens to, by mode (§5.4 code block; the strip consumes three). */
export const ROOM_EVENTS = {
  arena: [
    "tournament:player_joined",
    "tournament:player_left",
    "tournament:started",
    "tournament:updated",
    "tournament:standings_delta",
    "tournament:top_board",
    "tournament:game_started",
    "tournament:game_ended",
    "tournament:ending_soon",
    "tournament:ended",
    "tournament:cancelled",
  ],
  strip: ["tournament:standings_delta", "tournament:ending_soon", "tournament:ended"],
} as const;

// ── Live, non-query state: the top board (≤ 1/s), joins that just happened, the live-game count ─────────────────────

export type ArenaLive = {
  topBoard: TopBoardView | null;
  /** Whether a watch ack or a top_board event arrived (before that the screen shows the snapshot hint). */
  topBoardKnown: boolean;
  liveCount: number | null;
  /** player ref → server time of a `player_joined` (the JUST JOINED tag fades after 6 s). */
  justJoined: Record<string, number>;
  delayedTo: number | null;
};
const LIVE_EMPTY: ArenaLive = { topBoard: null, topBoardKnown: false, liveCount: null, justJoined: {}, delayedTo: null };

type LiveStore = { bySlug: Record<string, ArenaLive>; patch: (slug: string, p: Partial<ArenaLive>) => void; reset: () => void };
export const useArenaLiveStore = create<LiveStore>()((set) => ({
  bySlug: {},
  patch: (slug, p) => set((s) => ({ bySlug: { ...s.bySlug, [slug]: { ...(s.bySlug[slug] ?? LIVE_EMPTY), ...p } } })),
  reset: () => set({ bySlug: {} }),
}));
export function arenaLive(slug: string): ArenaLive {
  return useArenaLiveStore.getState().bySlug[slug] ?? LIVE_EMPTY;
}
export function useArenaLive(slug: string): ArenaLive {
  return useArenaLiveStore((s) => s.bySlug[slug] ?? LIVE_EMPTY);
}
export const JUST_JOINED_MS = 6_000;

// ── Cache updaters (pure over the QueryClient; exported for the tests) ─────────────────────────────────────────────

const iso = (ms: number) => new Date(ms).toISOString();

function patchSnapshot(qc: QueryClient, slug: string, fn: (t: TournamentSnapshot["tournament"]) => TournamentSnapshot["tournament"]): void {
  qc.setQueryData<TournamentSnapshot>(qk.tournaments.detail(slug), (old) => (old ? { ...old, tournament: fn(old.tournament) } : old));
}

/** The watch ack (§5.4): top board, live count, and the viewer's searching / in-game state. */
export function applyWatchAck(qc: QueryClient, slug: string, ack: TournamentWatchOk): void {
  useArenaLiveStore.getState().patch(slug, { topBoard: ack.topBoard, topBoardKnown: true, liveCount: ack.liveCount });
  patchSnapshot(qc, slug, (t) => ({ ...t, liveGames: ack.liveCount }));
  dispatchArena(slug, { type: "watch_sync", me: ack.me });
}

/**
 * `player_joined` / `player_left` → page 1 of the lobby list, the snapshot's count and `me.of` (§5.1). The seed is the
 * rank by rating at join (descending, then join order): a newcomer takes seed N, so every loaded row at N or below
 * moves down one, and a leaver's rows below it move up one, exactly as TOU-3 would number them after a reload
 * (verify-1-cycle-2 UI 3: the newcomer was sorted against stale seeds, and "seed N of M" disagreed with the list).
 */
export function patchParticipants(
  qc: QueryClient,
  slug: string,
  e: TournamentPlayerJoinedEvent | TournamentPlayerLeftEvent,
  now: number,
  myRef: string | null = null,
): void {
  let shift: { from: number; by: 1 | -1 } | null = null;
  if ("player" in e) {
    const row: ParticipantRow = { player: e.player, seed: e.seed, joinedAt: iso(e.at), tags: [] };
    qc.setQueryData<ParticipantsCache>(qk.tournaments.participants(slug, ""), (old) => {
      if (!old || old.pages.length === 0) return old;
      if (old.pages.some((p) => p.rows.some((r) => r.player.ref !== null && r.player.ref === e.player.ref))) return old;
      shift = { from: e.seed, by: 1 };
      const moved = old.pages.map((p) => ({ ...p, rows: p.rows.map((r) => (r.seed >= e.seed ? { ...r, seed: r.seed + 1 } : r)) }));
      const [first, ...rest] = moved;
      const rows = [...first!.rows, row].sort((a, b) => a.seed - b.seed);
      return { ...old, pages: [{ ...first!, rows }, ...rest] };
    });
    if (e.player.ref) {
      const live = arenaLive(slug);
      useArenaLiveStore.getState().patch(slug, { justJoined: { ...live.justJoined, [e.player.ref]: now } });
    }
  } else {
    qc.setQueryData<ParticipantsCache>(qk.tournaments.participants(slug, ""), (old) => {
      if (!old) return old;
      const gone = old.pages.flatMap((p) => p.rows).find((r) => r.player.ref !== null && r.player.ref === e.playerRef);
      if (gone) shift = { from: gone.seed + 1, by: -1 };
      return {
        ...old,
        pages: old.pages.map((p) => ({
          ...p,
          rows: p.rows.filter((r) => r !== gone).map((r) => (gone && r.seed > gone.seed ? { ...r, seed: r.seed - 1 } : r)),
        })),
      };
    });
  }
  // The viewer's own "seed N of M" follows the same shift (never for the viewer's own join or leave: TOU-4a/4b and the
  // `me` refetch set it).
  const moved = shift as { from: number; by: 1 | -1 } | null;
  const self = myRef !== null && ("player" in e ? e.player.ref === myRef : e.playerRef === myRef);
  qc.setQueryData<MyTournamentState>(qk.tournaments.me(slug), (old) =>
    old && moved && !self && old.seed !== null && old.seed >= moved.from ? { ...old, seed: old.seed + moved.by } : old,
  );
  patchSnapshot(qc, slug, (t) => ({ ...t, players: e.count }));
  qc.setQueryData<MyTournamentState>(qk.tournaments.me(slug), (old) => (old ? { ...old, of: e.count } : old));
  // A late entry into a live arena (verify-1 UI finding 5): the standings header's count follows at once, and a loaded
  // standings list refetches (the join purged its cache) so the new player's row appears without a reload.
  const standings = qc.getQueryData<StandingsCache>(qk.tournaments.standings(slug));
  if (standings && standings.pages.length > 0) {
    qc.setQueryData<StandingsCache>(qk.tournaments.standings(slug), { ...standings, pages: standings.pages.map((p) => ({ ...p, total: e.count })) });
    void qc.invalidateQueries({ queryKey: qk.tournaments.standings(slug), refetchType: "active" });
  }
}

/** `standings_delta` (§5.4 reducer): apply, ignore, or refetch at `minVersion`; the viewer's own rank follows. */
export function onStandingsDelta(qc: QueryClient, slug: string, e: TournamentStandingsDeltaEvent, myRef: string | null): "apply" | "ignore" | "refetch" {
  const cache = qc.getQueryData<StandingsCache>(qk.tournaments.standings(slug));
  const out = applyStandingsDelta(cache, e);
  if (out.kind === "apply") qc.setQueryData<StandingsCache>(qk.tournaments.standings(slug), out.next);
  if (out.kind === "refetch") void refetchStandings(qc, slug, out.minVersion);
  if (out.kind !== "ignore" || !cache) {
    qc.setQueryData<MyTournamentState>(qk.tournaments.me(slug), (old) => {
      if (!old?.row) return old;
      const own = myRef ? e.rows.find((r) => r.player.ref === myRef) : undefined;
      if (own) return { ...old, of: e.of, row: { ...own } };
      const rank = shiftRank(old.row.rank, myRef, e.rows);
      return rank === old.row.rank && old.of === e.of ? old : { ...old, of: e.of, row: { ...old.row, rank: rank ?? old.row.rank } };
    });
  }
  return out.kind;
}

// ── The subscription ───────────────────────────────────────────────────────────────────────────────────────────────

function validateDev(name: string, payload: unknown): void {
  if (process.env.NODE_ENV === "production") return;
  void loadFrameValidator().then((v) => v?.(name, payload));
}

const isOk = <T extends { ok: true }>(ack: T | AckError | undefined): ack is T => !!ack && ack.ok === true;

/**
 * Joins the tournament room for as long as it is subscribed. Returns the cleanup (unwatch, off every handler,
 * release the hold).
 */
export function subscribeTournamentRoom(
  rt: RealtimeLike,
  qc: QueryClient,
  slug: string,
  opts: { mode: RoomMode; myRef: string | null },
  deps: RoomDeps,
): () => void {
  const release = rt.acquire("lobby");
  let alive = true;

  const join = async () => {
    let ack: CommandAck<"tournament:watch"> | undefined;
    try {
      ack = await rt.command("tournament:watch", { slug });
    } catch {
      return; // not connected or timed out: the next connect runs this again
    }
    if (!alive) return;
    if (!isOk(ack)) {
      // The socket does not know the arena (cancelled or finalized while this page loaded): the snapshot decides where the
      // page goes (TournamentRoomScreen follows a cancelled or finished phase). QA: watch-races-cancel.
      if (ack?.code === "not_found") void qc.invalidateQueries({ queryKey: qk.tournaments.detail(slug), exact: true });
      return;
    }
    const before = arenaEntry(slug);
    const reEmit = needsReEmit(before, ack.me);
    applyWatchAck(qc, slug, ack);
    if (reEmit) {
      // The server restarted and its pool is empty: search again, keeping the on-screen `since`.
      void findMatch(rt, slug, deps.now, { reEmit: true });
    }
    const local = localVersion(qc.getQueryData<StandingsCache>(qk.tournaments.standings(slug)));
    if (local >= 0 && ack.standingsVersion !== local) {
      await deps.sleep(deps.random() * 2000);
      if (alive) await refetchStandings(qc, slug, ack.standingsVersion);
    }
  };
  const leaveRoom = rt.room(arenaRoomKey(slug), join, () => {
    void rt.command("tournament:unwatch", { slug }).catch(() => {});
  });

  const on = <P extends { slug: string }>(event: string, fn: (p: P) => void) =>
    rt.on<P>(event, (p) => {
      validateDev(event, p);
      if (p && typeof p === "object" && p.slug === slug) fn(p);
    });

  const offs: (() => void)[] = [
    on<TournamentStandingsDeltaEvent>("tournament:standings_delta", (e) => void onStandingsDelta(qc, slug, e, opts.myRef)),
    on<{ slug: string; endsAt: number }>("tournament:ending_soon", (e) => patchSnapshot(qc, slug, (t) => ({ ...t, endsAt: iso(e.endsAt) }))),
    on<TournamentEndedEvent>("tournament:ended", (e) => {
      void qc.invalidateQueries({ queryKey: qk.tournaments.detail(slug), exact: true });
      if (opts.mode === "arena") deps.onEnded?.(e, arenaEntry(slug).state === "in_game");
    }),
  ];
  if (opts.mode === "arena") {
    offs.push(
      // `at` is the server's time of the join: the JUST JOINED fade runs on the screens' server clock.
      on<TournamentPlayerJoinedEvent>("tournament:player_joined", (e) => patchParticipants(qc, slug, e, typeof e.at === "number" ? e.at : deps.now(), opts.myRef)),
      on<TournamentPlayerLeftEvent>("tournament:player_left", (e) => patchParticipants(qc, slug, e, typeof e.at === "number" ? e.at : deps.now(), opts.myRef)),
      on("tournament:started", () => {
        void qc.invalidateQueries({ queryKey: qk.tournaments.detail(slug), exact: true });
        void qc.invalidateQueries({ queryKey: qk.tournaments.me(slug), exact: true });
      }),
      on<TournamentUpdatedEvent>("tournament:updated", (e) => {
        if (e.delayed && e.startsAt) {
          useArenaLiveStore.getState().patch(slug, { delayedTo: e.startsAt });
          deps.onDelayed?.(e.startsAt);
        }
        void qc.invalidateQueries({ queryKey: qk.tournaments.detail(slug), exact: true });
      }),
      on<TournamentTopBoardEvent>("tournament:top_board", (e) => {
        const board: TopBoardView = { gameRef: e.gameRef, moveNo: e.moveNo, fen: e.fen, lastMove: e.lastMove, clocks: e.clocks, white: e.white, black: e.black, gamesPlayed: e.gamesPlayed };
        useArenaLiveStore.getState().patch(slug, { topBoard: board, topBoardKnown: true, liveCount: e.liveCount });
      }),
      on<{ slug: string; gameRef: string; whiteRef: string; blackRef: string; liveCount: number }>("tournament:game_started", (e) => {
        useArenaLiveStore.getState().patch(slug, { liveCount: e.liveCount });
        patchSnapshot(qc, slug, (t) => ({ ...t, liveGames: e.liveCount }));
        if (opts.myRef && (e.whiteRef === opts.myRef || e.blackRef === opts.myRef)) dispatchArena(slug, { type: "in_game", gameRef: e.gameRef, source: "server" });
      }),
      on<{ slug: string; gameRef: string; liveCount: number }>("tournament:game_ended", (e) => {
        useArenaLiveStore.getState().patch(slug, { liveCount: e.liveCount });
        patchSnapshot(qc, slug, (t) => ({ ...t, liveGames: e.liveCount }));
        const mine = arenaEntry(slug);
        if ((mine.state === "in_game" || mine.state === "matched") && mine.gameRef === e.gameRef) {
          dispatchArena(slug, { type: "game_ended" });
          void qc.invalidateQueries({ queryKey: qk.tournaments.me(slug), exact: true });
        }
      }),
      on<TournamentCancelledEvent>("tournament:cancelled", (e) => {
        dispatchArena(slug, { type: "search_ended", reason: "cancelled" });
        deps.onCancelled?.(e);
      }),
    );
  }

  return () => {
    alive = false;
    for (const off of offs) off();
    leaveRoom();
    release();
  };
}

// ── Find Match / Cancel (socket commands, §5.4) ────────────────────────────────────────────────────────────────────

export type FindOutcome =
  | { ok: true; since: number }
  | { ok: false; code: string; reason?: string; gameRef?: string; retryAfterMs?: number };

let searchHold: (() => void) | null = null;
let holdWatch: (() => void) | null = null;

/** Keeps the critical `arena_search` hold exactly while some arena of this tab is searching. */
function holdWhileSearching(rt: RealtimeLike): void {
  if (!searchHold) searchHold = rt.acquire("arena_search");
  holdWatch ??= useArenaStore.subscribe((s) => {
    if (Object.values(s.bySlug).some((e) => e.state === "searching")) return;
    searchHold?.();
    searchHold = null;
    holdWatch?.();
    holdWatch = null;
  });
}

/**
 * `tournament:find_match`: the card shows the search at once (optimistic, CA AP-30), the ack confirms it or reverts
 * it. `reEmit` keeps the original `since` (reconnect, §5.4).
 */
export async function findMatch(rt: RealtimeLike, slug: string, now: () => number, opts: { reEmit?: boolean } = {}): Promise<FindOutcome> {
  if (!opts.reEmit) dispatchArena(slug, { type: "find", now: now() });
  holdWhileSearching(rt);
  let ack: CommandAck<"tournament:find_match">;
  try {
    ack = await rt.command("tournament:find_match", { slug });
  } catch {
    dispatchArena(slug, { type: "find_failed" });
    return { ok: false, code: "not_connected" };
  }
  if (isOk(ack)) {
    dispatchArena(slug, { type: "find_ok", since: ack.since, keepSince: opts.reEmit });
    return { ok: true, since: ack.since };
  }
  dispatchArena(slug, { type: "find_failed" });
  return { ok: false, code: ack.code, reason: ack.reason, gameRef: ack.gameRef, retryAfterMs: ack.retryAfterMs };
}

/** `tournament:cancel_search` → idle (the hold goes with the last search). */
export async function cancelSearch(rt: RealtimeLike, slug: string): Promise<void> {
  dispatchArena(slug, { type: "cancel" });
  if (rt.isLive()) await rt.command("tournament:cancel_search", { slug }).catch(() => undefined);
}

// ── The hook ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type TournamentRoomOptions = {
  mode: RoomMode;
  myRef: string | null;
  enabled?: boolean;
  onEnded?: RoomDeps["onEnded"];
  onCancelled?: RoomDeps["onCancelled"];
  onDelayed?: RoomDeps["onDelayed"];
};

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function useTournamentRoom(slug: string, opts: TournamentRoomOptions): void {
  const qc = useQueryClient();
  const { mode, myRef, enabled = true } = opts;
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });

  useEffect(() => {
    const rt = getRealtime();
    if (!rt || !enabled) return;
    return subscribeTournamentRoom(rt, qc, slug, { mode, myRef }, {
      now: Date.now,
      sleep: realSleep,
      random: Math.random,
      onEnded: (e, inGame) => latest.current.onEnded?.(e, inGame),
      onCancelled: (e) => latest.current.onCancelled?.(e),
      onDelayed: (at) => latest.current.onDelayed?.(at),
    });
  }, [qc, slug, mode, myRef, enabled]);
}
