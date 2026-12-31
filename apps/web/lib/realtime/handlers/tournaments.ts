// User-room tournament events → the arena store and the results cache (phase-12 plan §5.4 "Paired", "Search ended",
// §5.6 "Late coach notes", D12-10 the T−5 toast):
//
//   tournament:paired {slug, gameRef, color, opponent, positionLabel, at}   the arena store goes `matched` (autoNavAt =
//                                         the server's `at` + 5 s, on the screens' server clock), the game route is
//                                         prefetched by the screen; a tab that is hidden or not
//                                         on that arena shows the toast "Your tournament game is ready" with Go to Game.
//   tournament:search_ended {slug, reason}  the arena store goes `idle` with the reason's banner (`cancelled` is the
//                                         room's cancelled redirect; `maintenance` the P11 overlay).
//   tournament:starting_soon {slug, name}   the toast "{name} starts in 5 minutes" with Open Lobby (every participant).
//   analysis:done {gameRef}                 invalidates `resultsMe(slug)` when the game is one of my tournament games
//                                         (the set comes from the cached `resultsMe`): no `tournament:results_updated`.
//
// Frames are shape-checked in every build (the toast links must point at a game or a tournament) and validated against
// their contracts in dev/test only (validate.dev.ts); production chunks carry no zod. Mounted by the tournament screens
// (features/tournaments) for signed-in viewers; the hook takes the `user` hold and opens no socket by itself.
import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { MyResults, PersonLite } from "@repo/contracts/http/tournaments";
import { qk } from "@/lib/api/keys";
import { dispatchArena } from "@/features/tournaments/arenaStore";
import { getRealtime } from "../connection";
import { loadFrameValidator } from "../validate.dev";

export const TOURNAMENT_USER_EVENTS = ["tournament:paired", "tournament:search_ended", "tournament:starting_soon"] as const;
export type TournamentUserEventName = (typeof TOURNAMENT_USER_EVENTS)[number];

const REF = /^c[a-z0-9]{20,31}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,78}[a-z0-9])?$/;
const REASONS = new Set(["ended", "cancelled", "removed", "moved", "maintenance"]);

export type PairedFrame = { slug: string; gameRef: string; color: "w" | "b"; opponent: PersonLite; positionLabel: string; at: number | null };
export type SearchEndedFrame = { slug: string; reason: "ended" | "cancelled" | "removed" | "moved" | "maintenance" };
export type StartingSoonFrame = { slug: string; name: string; startsAt: number };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";

/** A paired frame the store may act on (the slug and game ref are shape-checked: the toast links to them). */
export function pairedFrameOf(frame: unknown): PairedFrame | null {
  if (!isObj(frame)) return null;
  const { slug, gameRef, color, opponent, positionLabel, at } = frame;
  if (typeof slug !== "string" || !SLUG.test(slug)) return null;
  if (typeof gameRef !== "string" || !REF.test(gameRef)) return null;
  if (color !== "w" && color !== "b") return null;
  if (!isObj(opponent) || typeof opponent.displayName !== "string") return null;
  return {
    slug,
    gameRef,
    color,
    opponent: opponent as unknown as PersonLite,
    positionLabel: typeof positionLabel === "string" ? positionLabel : "",
    at: typeof at === "number" && Number.isFinite(at) ? at : null,
  };
}

export function searchEndedFrameOf(frame: unknown): SearchEndedFrame | null {
  if (!isObj(frame) || typeof frame.slug !== "string" || !SLUG.test(frame.slug)) return null;
  if (typeof frame.reason !== "string" || !REASONS.has(frame.reason)) return null;
  return { slug: frame.slug, reason: frame.reason as SearchEndedFrame["reason"] };
}

export function startingSoonFrameOf(frame: unknown): StartingSoonFrame | null {
  if (!isObj(frame) || typeof frame.slug !== "string" || !SLUG.test(frame.slug)) return null;
  if (typeof frame.name !== "string" || !frame.name.trim() || typeof frame.startsAt !== "number") return null;
  return { slug: frame.slug, name: frame.name.trim().slice(0, 100), startsAt: frame.startsAt };
}

/** Toast copy. */
export const PAIRED_TOAST = "Your tournament game is ready";
export const GO_TO_GAME = "Go to Game";
/** One "game ready" toast per game, whichever listener shows it (the arena screen or the app-wide one). */
export const pairedToastId = (gameRef: string): string => `tn-toast-paired-${gameRef}`;
export const OPEN_LOBBY = "Open Lobby";
export const startingSoonToast = (name: string) => `${name} starts in 5 minutes`;
/** The starting-soon toast id: one per tournament and start time (a moved start reminds again). */
export const startingSoonToastId = (slug: string, startsAt: number) => `tn-soon:${slug}:${startsAt}`;

/** The arena paths this tab may be on: `/t/<slug>` (with any query), which handles a match itself. */
export function isOnArena(pathname: string | null | undefined, slug: string): boolean {
  return !!pathname && pathname.replace(/\/+$/, "") === `/t/${slug}`;
}

/** `analysis:done` for one of my tournament games → the slugs whose `resultsMe` must be refetched. */
export function resultsToRefresh(qc: QueryClient, gameRef: string): string[] {
  const out: string[] = [];
  for (const [key, data] of qc.getQueriesData<MyResults>({ queryKey: qk.tournaments.all() })) {
    // ["tournaments", slug, "results", "me"]
    if (key.length !== 4 || key[2] !== "results" || key[3] !== "me" || typeof key[1] !== "string") continue;
    if (data?.rows.some((r) => r.gameRef === gameRef)) out.push(key[1]);
  }
  return out;
}

export type TournamentUserHandlers = {
  /** A match was made; `onArena` says whether this tab shows that arena (it then counts down itself). */
  onPaired?: (frame: PairedFrame, onArena: boolean) => void;
  onSearchEnded?: (frame: SearchEndedFrame) => void;
  onStartingSoon?: (frame: StartingSoonFrame) => void;
};

/**
 * Applies one user-room frame (pure over the store and the cache; the hook adds the toasts). Returns the parsed frame,
 * or null when it was refused.
 */
export function handleTournamentUserEvent(
  name: TournamentUserEventName | "analysis:done",
  raw: unknown,
  ctx: { qc: QueryClient; now: number },
): PairedFrame | SearchEndedFrame | StartingSoonFrame | { gameRef: string } | null {
  switch (name) {
    case "tournament:paired": {
      const f = pairedFrameOf(raw);
      if (f) dispatchArena(f.slug, { type: "paired", gameRef: f.gameRef, color: f.color, opponent: f.opponent, positionLabel: f.positionLabel, receivedAt: f.at ?? ctx.now });
      return f;
    }
    case "tournament:search_ended": {
      const f = searchEndedFrameOf(raw);
      if (f) dispatchArena(f.slug, { type: "search_ended", reason: f.reason });
      return f;
    }
    case "tournament:starting_soon":
      return startingSoonFrameOf(raw);
    case "analysis:done": {
      if (!isObj(raw) || typeof raw.gameRef !== "string" || !REF.test(raw.gameRef)) return null;
      for (const slug of resultsToRefresh(ctx.qc, raw.gameRef)) {
        void ctx.qc.invalidateQueries({ queryKey: qk.tournaments.resultsMe(slug), exact: true });
      }
      return { gameRef: raw.gameRef };
    }
  }
}

function validateDev(name: string, payload: unknown): void {
  if (process.env.NODE_ENV === "production") return;
  void loadFrameValidator().then((v) => v?.(name, payload));
}

/**
 * Listens to the user-room tournament events (and `analysis:done` for the results page) while `enabled`, with the
 * `user` hold. `pathname` decides whether this tab handles a match on its own arena page.
 */
export function useTournamentUserEvents(handlers: TournamentUserHandlers & { enabled?: boolean; pathname?: string | null; analysis?: boolean }): void {
  const qc = useQueryClient();
  const { enabled = true, analysis = false } = handlers;
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const rt = getRealtime();
    if (!rt || !enabled) return;
    const release = rt.acquire("user");
    const names: (TournamentUserEventName | "analysis:done")[] = [...TOURNAMENT_USER_EVENTS, ...(analysis ? (["analysis:done"] as const) : [])];
    const offs = names.map((name) =>
      rt.on<unknown>(name, (raw) => {
        if (isObj(raw) && typeof raw.useq === "number") rt.noteUseq(raw.useq);
        if (name !== "analysis:done") validateDev(name, raw);
        const out = handleTournamentUserEvent(name, raw, { qc, now: Date.now() });
        if (!out) return;
        const h = latest.current;
        if (name === "tournament:paired") {
          const f = out as PairedFrame;
          const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
          h.onPaired?.(f, visible && isOnArena(h.pathname, f.slug));
        } else if (name === "tournament:search_ended") h.onSearchEnded?.(out as SearchEndedFrame);
        else if (name === "tournament:starting_soon") h.onStartingSoon?.(out as StartingSoonFrame);
      }),
    );
    return () => {
      for (const off of offs) off();
      release();
    };
  }, [qc, enabled, analysis]);
}
