// The arena's searching state (phase-12 plan §4.4 "Pairing card states", §5.4 "Searching state", "Paired", "Search
// ended", "Reconnect"; §5.5 "Find Match from the card"). Not server data, so it is not in the query cache (CDL §6.1): one
// plain Zustand store per tab, keyed by slug, so a search survives client navigation to the game and back.
//
//   idle ──find──▶ searching (optimistic; `pending` until the ack) ──paired──▶ matched ──open game──▶ in_game ──end──▶ idle
//     ▲               │ cancel / negative ack / search_ended                       │ (5 s, visible arena tab only)
//     └───────────────┘                                                         ◀──┘
//
// `reduceArena` is the pure transition function (arenaStore.test.ts); `useArenaStore` holds one entry per slug.
import { create } from "zustand";
import type { PersonLite } from "@repo/contracts/http/tournaments";
import type { SearchEndedReason, WatchMe } from "@repo/contracts/socket/tournament";

/**
 * The match card's count before the game opens (= `TOURNAMENT_MATCHED_NAV_MS` of @repo/contracts/socket/tournament;
 * a literal here because that module carries zod, which stays out of client chunks, AP-12; the test pins the two).
 */
export const MATCHED_NAV_MS = 5_000;

export const ARENA_STATES = ["idle", "searching", "matched", "in_game"] as const;
export type ArenaState = (typeof ARENA_STATES)[number];

/** A banner the pairing card shows after a search ended on its own (§5.4 "Search ended"). */
export type ArenaBanner = Exclude<SearchEndedReason, "cancelled" | "maintenance">;

export type ArenaEntry = {
  state: ArenaState;
  /** Searching: the pool entry's `since` (server epoch ms; a second tab gets the same value). */
  since: number | null;
  /** Searching: the command is sent and its ack has not arrived (the button already shows the search). */
  pending: boolean;
  gameRef: string | null;
  color: "w" | "b" | null;
  opponent: PersonLite | null;
  positionLabel: string | null;
  /** Matched: when the card navigates to the game (receivedAt + 5 s, client clock). */
  autoNavAt: number | null;
  /** The last search-ended reason worth a banner (cleared by the next search). */
  banner: ArenaBanner | null;
};

export const IDLE: ArenaEntry = {
  state: "idle",
  since: null,
  pending: false,
  gameRef: null,
  color: null,
  opponent: null,
  positionLabel: null,
  autoNavAt: null,
  banner: null,
};

export type ArenaAction =
  /** Find Match pressed (or the game-over card's Find Match): the card shows the search at once. */
  | { type: "find"; now: number }
  /** `tournament:find_match` ok; `keepSince` for the reconnect re-emit (the timer keeps counting from the first search). */
  | { type: "find_ok"; since: number; keepSince?: boolean }
  /** A negative ack, a timeout or no connection: back to where the search started. */
  | { type: "find_failed" }
  | { type: "cancel" }
  /** `tournament:paired` on the user room. */
  | { type: "paired"; gameRef: string; color: "w" | "b"; opponent: PersonLite; positionLabel: string; receivedAt: number }
  /** `tournament:search_ended`. */
  | { type: "search_ended"; reason: SearchEndedReason }
  /**
   * The viewer opened (or is known to be in) a tournament game. `source: "server"` (TOU-7, `tournament:game_started`)
   * only reports it: the match card of that very game keeps its 5 s count, and its auto-navigation (or Go to Game)
   * moves the entry on.
   */
  | { type: "in_game"; gameRef: string; source?: "server" }
  /** The viewer's game ended (TOU-7 says idle, or the game-over card). */
  | { type: "game_ended" }
  /** The `tournament:watch` ack after a (re)connect (`me` null: not a participant). */
  | { type: "watch_sync"; me: WatchMe | null }
  | { type: "dismiss_banner" };

const BANNER_REASONS: ReadonlySet<SearchEndedReason> = new Set(["ended", "moved", "removed"]);

/** The pure transition function. Unknown or impossible transitions return the entry unchanged. */
export function reduceArena(entry: ArenaEntry, action: ArenaAction): ArenaEntry {
  switch (action.type) {
    case "find":
      if (entry.state === "searching" || entry.state === "in_game") return entry;
      return { ...IDLE, state: "searching", since: action.now, pending: true };
    case "find_ok":
      if (entry.state !== "searching") return entry;
      // A reconnect re-emit keeps the original `since` for the on-screen timer (§5.4 "Reconnect").
      return { ...entry, pending: false, since: action.keepSince && entry.since !== null ? entry.since : action.since };
    case "find_failed":
      return entry.state === "searching" ? { ...IDLE } : entry;
    case "cancel":
      return entry.state === "searching" || entry.state === "matched" ? { ...IDLE } : entry;
    case "paired":
      return {
        ...IDLE,
        state: "matched",
        // The search's start stays for the `arena_paired` wait (§10.1); null when the pairing found no search here.
        since: entry.state === "searching" ? entry.since : null,
        gameRef: action.gameRef,
        color: action.color,
        opponent: action.opponent,
        positionLabel: action.positionLabel,
        autoNavAt: action.receivedAt + MATCHED_NAV_MS,
      };
    case "search_ended":
      if (entry.state !== "searching") return entry;
      return { ...IDLE, banner: BANNER_REASONS.has(action.reason) ? (action.reason as ArenaBanner) : null };
    case "in_game":
      if (action.source === "server" && entry.state === "matched" && entry.gameRef === action.gameRef) return entry;
      return { ...IDLE, state: "in_game", gameRef: action.gameRef, color: entry.gameRef === action.gameRef ? entry.color : null, opponent: entry.gameRef === action.gameRef ? entry.opponent : null };
    case "game_ended":
      return entry.state === "in_game" || entry.state === "matched" ? { ...IDLE } : entry;
    case "watch_sync": {
      const me = action.me;
      if (!me) return entry.state === "searching" ? { ...IDLE } : entry;
      if (me.inGameRef) return entry.state === "in_game" && entry.gameRef === me.inGameRef ? entry : reduceArena(entry, { type: "in_game", gameRef: me.inGameRef, source: "server" });
      if (me.searching) {
        // Another tab (or this one before a reload) is searching: show it with the pool's `since`.
        return { ...entry, state: "searching", since: me.searching.since, pending: false, banner: null };
      }
      return entry.state === "in_game" ? { ...IDLE } : entry;
    }
    case "dismiss_banner":
      return entry.banner ? { ...entry, banner: null } : entry;
  }
}

/**
 * After a (re)connect: the store says searching but the server has no pool entry (it restarted and the pool is
 * empty) → the client re-emits `find_match` and keeps its own `since` (§5.4 "Reconnect").
 */
export function needsReEmit(entry: ArenaEntry, me: WatchMe | null): boolean {
  return entry.state === "searching" && !entry.pending && me !== null && me.searching === null && me.inGameRef === null;
}

/** Auto-navigation from the match card (O12-2): only this tab, visible, on the arena page, once the 5 s are up. */
export function shouldAutoNavigate(entry: ArenaEntry, ctx: { now: number; visible: boolean; onArena: boolean }): boolean {
  return entry.state === "matched" && entry.autoNavAt !== null && ctx.visible && ctx.onArena && ctx.now >= entry.autoNavAt;
}

/** Seconds left on the match card's countdown. */
export function matchedCountdownMs(entry: ArenaEntry, now: number): number {
  return entry.autoNavAt === null ? 0 : Math.max(0, entry.autoNavAt - now);
}

// ── The tab's store ─────────────────────────────────────────────────────────────────────────────────────────────────

type ArenaStore = {
  bySlug: Record<string, ArenaEntry>;
  dispatch: (slug: string, action: ArenaAction) => ArenaEntry;
  reset: () => void;
};

export const useArenaStore = create<ArenaStore>()((set, get) => ({
  bySlug: {},
  dispatch: (slug, action) => {
    const prev = get().bySlug[slug] ?? IDLE;
    const next = reduceArena(prev, action);
    if (next !== prev) set((s) => ({ bySlug: { ...s.bySlug, [slug]: next } }));
    return next;
  },
  reset: () => set({ bySlug: {} }),
}));

/** One slug's entry (IDLE when the tab never searched there). */
export function arenaEntry(slug: string): ArenaEntry {
  return useArenaStore.getState().bySlug[slug] ?? IDLE;
}

export function dispatchArena(slug: string, action: ArenaAction): ArenaEntry {
  return useArenaStore.getState().dispatch(slug, action);
}

/** The React selector: re-renders only when this slug's entry changes. */
export function useArenaEntry(slug: string): ArenaEntry {
  return useArenaStore((s) => s.bySlug[slug] ?? IDLE);
}

/** The slug a search runs in, if any (a user searches in one arena at a time, D12-16). */
export function searchingSlug(): string | null {
  const all = useArenaStore.getState().bySlug;
  for (const [slug, e] of Object.entries(all)) if (e.state === "searching") return slug;
  return null;
}
