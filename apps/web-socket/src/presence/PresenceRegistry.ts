// Profile presence in memory (phase-10 plan §7.4, §8.8; D8). No database access.
//
//   online:   userRef → { sockets, activity? }   fed by the connection lifecycle and the session hooks
//   watchers: targetRef → Set<socketId>          sockets that watch with a verified ticket (presence-handlers.ts)
//   bySocket: socketId → Set<targetRef>          for unwatch, the per-socket cap and the disconnect cleanup
//   revoked:  "<watcher|*>><target>" → revokedAt  a block or a profile turning private (app.ts, from the web's
//                                                  `blocks:changed` / `profile:updated {private}`): the live watches go
//                                                  at once and tickets signed before then are refused for their
//                                                  lifetime (verify-1 F2); a ticket signed later (after an unblock or a
//                                                  return to public) works again
//
// A user is online while ≥ 1 socket is connected; after the last one closes the user stays online for the grace (P2's
// 30 s), so a reload or a flaky network never flickers the dot. `presence:state` frames go only to watching sockets and
// are coalesced to ≤ 1 per target per PRESENCE_STATE_MIN_GAP_MS (the last state wins). Memory ≈ 200 B per online user.
import { PRESENCE_TICKET_TTL_SEC } from "@repo/domain/presence/ticket";
import {
  PRESENCE_STATE_MIN_GAP_MS,
  PRESENCE_WATCH_MAX_PER_SOCKET,
  type PresenceActivity,
  type PresenceState,
} from "@repo/contracts/socket/presence";

/** P2's disconnect grace (plan §7.4: "after P2's 30 s grace"). */
export const PRESENCE_OFFLINE_GRACE_MS = 30_000;

type Timer = ReturnType<typeof setTimeout>;

export interface PresenceDeps {
  now(): number;
  /** Delivers one frame to one socket (app.ts: `io.to(socketId).emit("presence:state", state)`). */
  send(socketId: string, state: PresenceState): void;
  graceMs?: number;
  minGapMs?: number;
  setTimer?(fn: () => void, ms: number): Timer;
  clearTimer?(t: Timer): void;
}

type Entry = { sockets: Set<string>; activity: PresenceActivity | null; offlineTimer: Timer | null };
type Coalesce = { lastAt: number; timer: Timer | null };

export class PresenceRegistry {
  private readonly online = new Map<string, Entry>();
  private readonly watchers = new Map<string, Set<string>>();
  private readonly bySocket = new Map<string, Set<string>>();
  private readonly coalesce = new Map<string, Coalesce>();
  /** gameRef → the players' refs and the activity it gives them (kept while the game is live). */
  private readonly games = new Map<string, { players: string[]; activity: PresenceActivity }>();
  /** Revocations (see the header), pruned once their tickets can no longer be valid. */
  private readonly revoked = new Map<string, number>();
  private readonly graceMs: number;
  private readonly minGapMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => Timer;
  private readonly clearTimer: (t: Timer) => void;

  constructor(private readonly deps: PresenceDeps) {
    this.graceMs = deps.graceMs ?? PRESENCE_OFFLINE_GRACE_MS;
    this.minGapMs = deps.minGapMs ?? PRESENCE_STATE_MIN_GAP_MS;
    this.setTimer =
      deps.setTimer ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        (t as { unref?: () => void }).unref?.();
        return t;
      });
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t));
  }

  /** The state a watcher sees for a user. */
  stateOf(userRef: string): PresenceState {
    const entry = this.online.get(userRef);
    if (!entry) return { userRef, online: false };
    return entry.activity ? { userRef, online: true, activity: entry.activity } : { userRef, online: true };
  }

  isOnline(userRef: string): boolean {
    return this.online.has(userRef);
  }

  // ── Connection lifecycle ──────────────────────────────────────────────────────────────────────────────────────
  connected(userRef: string, socketId: string): void {
    let entry = this.online.get(userRef);
    const wasOnline = entry !== undefined;
    if (!entry) {
      // A player who (re)connects while their live game runs gets that game back as their activity.
      let activity: PresenceActivity | null = null;
      for (const game of this.games.values()) if (game.players.includes(userRef)) activity = game.activity;
      entry = { sockets: new Set(), activity, offlineTimer: null };
      this.online.set(userRef, entry);
    }
    if (entry.offlineTimer) {
      this.clearTimer(entry.offlineTimer);
      entry.offlineTimer = null;
    }
    entry.sockets.add(socketId);
    if (!wasOnline) this.changed(userRef);
  }

  /** The socket closed: its watches go, and its user goes offline after the grace when it was the last socket. */
  disconnected(userRef: string, socketId: string): void {
    this.dropSocket(socketId);
    const entry = this.online.get(userRef);
    if (!entry) return;
    entry.sockets.delete(socketId);
    if (entry.sockets.size > 0 || entry.offlineTimer) return;
    entry.offlineTimer = this.setTimer(() => {
      const current = this.online.get(userRef);
      if (!current || current.sockets.size > 0) return;
      this.online.delete(userRef);
      this.changed(userRef);
    }, this.graceMs);
  }

  // ── Games (activity) ──────────────────────────────────────────────────────────────────────────────────────────
  /** A live game started (or entered this process): each player's activity is that game. */
  gameStarted(gameRef: string, playerRefs: readonly string[], activity: Omit<PresenceActivity, "kind" | "gameRef">): void {
    const full: PresenceActivity = { kind: "game", gameRef, label: activity.label.slice(0, 32), spectatable: activity.spectatable };
    this.games.set(gameRef, { players: [...playerRefs], activity: full });
    for (const ref of playerRefs) {
      const entry = this.online.get(ref);
      if (!entry) continue;
      entry.activity = full;
      this.changed(ref);
    }
  }

  /** The game ended or left memory: its players' activity clears (if it is still that game). */
  gameEnded(gameRef: string): void {
    const game = this.games.get(gameRef);
    this.games.delete(gameRef);
    for (const ref of game?.players ?? []) {
      const entry = this.online.get(ref);
      if (!entry || entry.activity?.gameRef !== gameRef) continue;
      entry.activity = null;
      this.changed(ref);
    }
  }

  // ── Watches ──────────────────────────────────────────────────────────────────────────────────────────────────
  isWatching(socketId: string, target: string): boolean {
    return this.bySocket.get(socketId)?.has(target) ?? false;
  }

  watchedCount(socketId: string): number {
    return this.bySocket.get(socketId)?.size ?? 0;
  }

  /** Adds watches (the caller verified the tickets and the cap); returns each target's current state. */
  watch(socketId: string, targets: readonly string[]): PresenceState[] {
    let mine = this.bySocket.get(socketId);
    if (!mine) {
      mine = new Set();
      this.bySocket.set(socketId, mine);
    }
    const out: PresenceState[] = [];
    for (const target of targets) {
      if (!mine.has(target) && mine.size >= PRESENCE_WATCH_MAX_PER_SOCKET) break;
      mine.add(target);
      let set = this.watchers.get(target);
      if (!set) {
        set = new Set();
        this.watchers.set(target, set);
      }
      set.add(socketId);
      out.push(this.stateOf(target));
    }
    return out;
  }

  unwatch(socketId: string, targets: readonly string[]): void {
    const mine = this.bySocket.get(socketId);
    for (const target of targets) {
      mine?.delete(target);
      const set = this.watchers.get(target);
      if (!set) continue;
      set.delete(socketId);
      if (set.size === 0) this.dropTarget(target);
    }
    if (mine && mine.size === 0) this.bySocket.delete(socketId);
  }

  /** Every watch of a socket (disconnect). */
  dropSocket(socketId: string): void {
    const mine = this.bySocket.get(socketId);
    if (!mine) return;
    this.unwatch(socketId, [...mine]);
    this.bySocket.delete(socketId);
  }

  // ── Revocation (blocks, private profiles) ───────────────────────────────────────────────────────────────────
  /** A block between `a` and `b` (either direction): no presence between them, both ways. */
  revokePair(a: string, b: string): void {
    this.revoke(a, b);
    this.revoke(b, a);
  }

  /** `target` turned private: every watcher's watch goes. */
  revokeTarget(target: string): void {
    this.revoke(null, target);
  }

  /**
   * True when a ticket for watcher → target expiring at `expSec` was signed before a revocation of that pair (or of
   * the target). A ticket lives PRESENCE_TICKET_TTL_SEC, so one signed at or before `revokedAt` expires by
   * `revokedAt + TTL`; one signed afterwards expires later (the web signs every ticket with the full lifetime).
   */
  ticketRevoked(watcher: string, target: string, expSec: number): boolean {
    const now = this.deps.now();
    for (const key of [`${watcher}>${target}`, `*>${target}`]) {
      const at = this.revoked.get(key);
      if (at === undefined) continue;
      if (now >= at + PRESENCE_TICKET_TTL_SEC * 1000) {
        this.revoked.delete(key);
        continue;
      }
      if (expSec <= Math.floor(at / 1000) + PRESENCE_TICKET_TTL_SEC) return true;
    }
    return false;
  }

  private revoke(watcher: string | null, target: string): void {
    const now = this.deps.now();
    this.revoked.set(`${watcher ?? "*"}>${target}`, now);
    for (const [key, at] of this.revoked) if (now >= at + PRESENCE_TICKET_TTL_SEC * 1000) this.revoked.delete(key);
    const sockets = watcher === null ? [...(this.watchers.get(target) ?? [])] : [...(this.online.get(watcher)?.sockets ?? [])];
    for (const socketId of sockets) if (this.isWatching(socketId, target)) this.unwatch(socketId, [target]);
  }

  /** Every watch held (a socket watching a target counts once): the `presence.watchers` gauge (plan §10.2). */
  totalWatches(): number {
    let n = 0;
    for (const set of this.watchers.values()) n += set.size;
    return n;
  }

  /** Sockets watching a user (tests, metrics). */
  watcherCount(userRef: string): number {
    return this.watchers.get(userRef)?.size ?? 0;
  }

  /** Clears every timer (shutdown). */
  stop(): void {
    for (const entry of this.online.values()) if (entry.offlineTimer) this.clearTimer(entry.offlineTimer);
    for (const c of this.coalesce.values()) if (c.timer) this.clearTimer(c.timer);
    this.coalesce.clear();
  }

  // ── Delivery ─────────────────────────────────────────────────────────────────────────────────────────────────
  private dropTarget(target: string): void {
    this.watchers.delete(target);
    const c = this.coalesce.get(target);
    if (c?.timer) this.clearTimer(c.timer);
    this.coalesce.delete(target);
  }

  /** A user's state changed: deliver now, or once the coalescing gap has passed (the latest state wins). */
  private changed(userRef: string): void {
    if (!this.watchers.has(userRef)) return;
    const now = this.deps.now();
    let c = this.coalesce.get(userRef);
    if (!c) {
      c = { lastAt: Number.NEGATIVE_INFINITY, timer: null };
      this.coalesce.set(userRef, c);
    }
    if (c.timer) return; // a trailing frame is already scheduled; it reads the state when it fires
    const wait = c.lastAt + this.minGapMs - now;
    if (wait <= 0) {
      this.flush(userRef);
      return;
    }
    c.timer = this.setTimer(() => {
      const current = this.coalesce.get(userRef);
      if (current) current.timer = null;
      this.flush(userRef);
    }, wait);
  }

  private flush(userRef: string): void {
    const set = this.watchers.get(userRef);
    if (!set || set.size === 0) return;
    const c = this.coalesce.get(userRef);
    if (c) c.lastAt = this.deps.now();
    const state = this.stateOf(userRef);
    for (const socketId of set) this.deps.send(socketId, state);
  }
}

const TIME_CLASS_LABEL: Record<string, string> = {
  bullet: "Bullet",
  blitz: "Blitz",
  rapid: "Rapid",
  classical: "Classical",
  daily: "Daily",
  untimed: "Untimed",
};

/**
 * A live game as presence activity (§8.8): "Blitz 5+3", spectatable for quick (ONLINE) and tournament games only
 * (friend games are private, api-design Q2). Members-only spectating is the game page's rule.
 */
export function presenceActivityOf(game: {
  mode: string;
  timeClass: string;
  tc: { initialMs: number; incrementMs: number } | null;
}): { label: string; spectatable: boolean } {
  const word = TIME_CLASS_LABEL[String(game.timeClass).toLowerCase()] ?? "Game";
  const clock = game.tc ? ` ${Math.round(game.tc.initialMs / 60_000)}+${Math.round(game.tc.incrementMs / 1000)}` : "";
  return { label: `${word}${clock}`.slice(0, 32), spectatable: game.mode === "ONLINE" || game.mode === "TOURNAMENT" };
}
