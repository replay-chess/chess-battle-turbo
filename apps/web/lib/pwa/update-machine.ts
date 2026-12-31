// The "new version available" state machine (phase-11 plan §8.8, S23, D13). Pure: lib/pwa/useUpdate.ts feeds it the
// detections and the user's choices and runs the effects it returns.
//
//   idle --(sw waiting | build id differs | socket upgrade_required | ChunkLoadError)--> liveGameRef ? in_game : ready
//   in_game --(the game ends: liveGameRef → null)--> ready
//   ready --(a game starts)--> in_game
//   ready --(Refresh)--> refreshing: save drafts, then SKIP_WAITING to the waiting worker (controllerchange reloads)
//                        or, with no waiting worker, reload at once
//   refreshing --(controllerchange)--> reload (one per tab; a tab with a live game shows in_game instead)
//   ready --(Later)--> later (sessionStorage rc.update.later = 1): applied on the next hard navigation, never while a
//                      game is live
//   later --(the "Update ready" button)--> ready
// A ChunkLoadError (a deploy removed the chunk this build asks for) outside a game reloads the page once: the new
// document is the new build. The reload is guarded so a chunk that is gone for good cannot loop.

export type UpdatePhase = "idle" | "ready" | "in_game" | "refreshing" | "later";
/** packages/analytics/src/events/pwa.ts PWA_UPDATE_SOURCES ("poll" = the /api/health build id). */
export type UpdateSource = "sw" | "poll" | "socket" | "chunk";

export type UpdateState = {
  phase: UpdatePhase;
  source: UpdateSource | null;
  /** When the update was first detected (for the waited-ms bucket of pwa_update_applied). */
  detectedAt: number | null;
  /** The live game this tab is playing (lib/system/activity.ts), or null. */
  liveGameRef: string | null;
  /** True once the update had to wait for a game. */
  deferredInGame: boolean;
  /** A waiting service worker is known (Refresh posts SKIP_WAITING to it). */
  waiting: boolean;
};

export type UpdateEvent =
  | { type: "detect"; source: UpdateSource; at: number; waiting?: boolean }
  | { type: "live"; ref: string | null }
  | { type: "refresh" }
  | { type: "later" }
  | { type: "reopen" }
  | { type: "controllerchange" }
  | { type: "hard_navigation" };

export type UpdateEffect =
  | { type: "save_drafts" }
  | { type: "skip_waiting" }
  | { type: "reload" }
  | { type: "reload_once_for_chunk" }
  | { type: "mark_later"; on: boolean }
  | { type: "shown"; source: UpdateSource; deferredInGame: boolean }
  | { type: "applied"; deferredInGame: boolean; waitedMs: number | null }
  | { type: "later_chosen" };

export const LATER_KEY = "rc.update.later";
export const CHUNK_RELOAD_KEY = "rc.update.chunkReloadAt";
/** A second ChunkLoadError reload within this window is refused (the chunk is gone for good: the error UI shows). */
export const CHUNK_RELOAD_GUARD_MS = 60_000;
/** The build-id poll runs on `visible` at most this often. */
export const BUILD_POLL_EVERY_MS = 30 * 60_000;

export const INITIAL_UPDATE: UpdateState = {
  phase: "idle",
  source: null,
  detectedAt: null,
  liveGameRef: null,
  deferredInGame: false,
  waiting: false,
};

type Out = { state: UpdateState; effects: UpdateEffect[] };
const same = (state: UpdateState): Out => ({ state, effects: [] });

export function updateReducer(s: UpdateState, e: UpdateEvent, now: number = Date.now()): Out {
  switch (e.type) {
    case "detect": {
      const waiting = s.waiting || e.waiting === true;
      if (s.phase !== "idle") return same(waiting === s.waiting ? s : { ...s, waiting });
      const inGame = s.liveGameRef !== null;
      const state: UpdateState = {
        ...s,
        phase: inGame ? "in_game" : "ready",
        source: e.source,
        detectedAt: e.at,
        deferredInGame: inGame,
        waiting,
      };
      const effects: UpdateEffect[] = [{ type: "shown", source: e.source, deferredInGame: inGame }];
      // A missing chunk outside a game: the page cannot go on with this build, so it reloads (once).
      if (e.source === "chunk" && !inGame) effects.push({ type: "reload_once_for_chunk" });
      return { state, effects };
    }
    case "live": {
      const next = { ...s, liveGameRef: e.ref };
      if (e.ref !== null && s.phase === "ready") return { state: { ...next, phase: "in_game", deferredInGame: true }, effects: [] };
      if (e.ref === null && s.phase === "in_game") return { state: { ...next, phase: "ready" }, effects: [] };
      return same(next);
    }
    case "refresh": {
      if (s.phase !== "ready" && s.phase !== "later") return same(s);
      if (s.liveGameRef !== null) return { state: { ...s, phase: "in_game", deferredInGame: true }, effects: [] };
      const effects: UpdateEffect[] = [
        { type: "save_drafts" },
        { type: "mark_later", on: false },
        { type: "applied", deferredInGame: s.deferredInGame, waitedMs: s.detectedAt === null ? null : Math.max(0, now - s.detectedAt) },
        s.waiting ? { type: "skip_waiting" } : { type: "reload" },
      ];
      return { state: { ...s, phase: "refreshing" }, effects };
    }
    case "controllerchange":
      // The new worker took over: this tab reloads, unless it plays a live game (it reloads after the game).
      if (s.phase === "refreshing") return { state: s, effects: [{ type: "reload" }] };
      if (s.liveGameRef !== null) return same(s.phase === "idle" ? { ...s, phase: "in_game", source: "sw", deferredInGame: true } : s);
      return same(s);
    case "later":
      if (s.phase !== "ready") return same(s);
      return { state: { ...s, phase: "later" }, effects: [{ type: "mark_later", on: true }, { type: "later_chosen" }] };
    case "reopen":
      return s.phase === "later" ? same({ ...s, phase: "ready" }) : same(s);
    case "hard_navigation":
      // "Later" is applied silently when the tab leaves by a full navigation (never during a game).
      if (s.phase === "later" && s.liveGameRef === null && s.waiting) return { state: s, effects: [{ type: "skip_waiting" }] };
      return same(s);
  }
}

/** The build-id poll: due on `visible` when the last check is older than 30 min (or never ran). */
export function pollDue(lastCheckAt: number | null, now: number): boolean {
  return lastCheckAt === null || now - lastCheckAt >= BUILD_POLL_EVERY_MS;
}

/** A different deployed build (both known; local builds without a commit id say "dev" on both sides). */
export function isNewBuild(serverBuildId: string | null | undefined, bundleBuildId: string): boolean {
  return typeof serverBuildId === "string" && serverBuildId.length > 0 && serverBuildId !== bundleBuildId;
}

/** May this tab reload for a ChunkLoadError now? (one reload per guard window) */
export function chunkReloadAllowed(lastReloadAt: string | null, now: number): boolean {
  const at = lastReloadAt === null ? NaN : Number(lastReloadAt);
  return !Number.isFinite(at) || now - at >= CHUNK_RELOAD_GUARD_MS;
}

/** pwa_update_applied's waited bucket (packages/analytics/src/events/pwa.ts PWA_WAITED_MS_BUCKETS). */
export function waitedBucket(ms: number | null): "lt_10s" | "lt_1m" | "lt_10m" | "lt_1h" | "gte_1h" {
  if (ms === null || ms < 10_000) return "lt_10s";
  if (ms < 60_000) return "lt_1m";
  if (ms < 600_000) return "lt_10m";
  if (ms < 3_600_000) return "lt_1h";
  return "gte_1h";
}

// fix-r29: `pwa_update_shown` once per tab session per waiting update (useUpdate.ts).
/** sessionStorage: the build on which this tab last reported `pwa_update_shown`. */
export const SHOWN_KEY = "rc.pwa.update-shown";

export function shownMarker(buildId: string | undefined): string {
  return buildId || "unknown";
}

/** False when this tab session already reported the update that waits on `buildId`. */
export function updateShownAllowed(stored: string | null, buildId: string | undefined): boolean {
  return stored !== shownMarker(buildId);
}
