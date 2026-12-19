// The arena side of a tournament game on the game screen (phase-12 plan §4.6, §4.7, §5.5): the strip's text, the
// result card's tournament line, and two small per-tab stores. Pure data and pure formatters plus plain module stores
// (no zod, no React state libraries): the strip and the card read them through useSyncExternalStore, and
// tournament.test.ts drives them directly.
//
// Where the values come from:
// - `GameState.tournament` (the RSC snapshot, then every socket join/sync ack): `{ slug, name, endsAt, arenaClosed,
//   place, of, points, fire }`. While the game runs `points`/`place` are the viewer's arena place and totals (0 points
//   before the first scored game). For a game that had already ended when the page was rendered, the RSC snapshot carries the
//   game's own `game_players."tournamentPoints"`/`"tournamentFire"` instead (§5.5 "On a reload after the end"), which
//   is what the result card shows.
// - `tournament:standings_delta` / `ending_soon` / `ended` on the arena room (the strip's live place, points and the
//   arena clock), applied here by `applyStripDelta` and friends.
// - `game:result.tournament` (the post-persistence result): this game's points, fire bonus and the rank after it.
import { useSyncExternalStore } from "react";
import type { GameResultTournament, GameTournamentInfo } from "@repo/contracts/socket/game";
import type { StandingRow } from "@repo/contracts/http/tournaments";

export type ArenaInfo = GameTournamentInfo;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const intOrNull = (v: unknown): v is number | null => v === null || isInt(v);

/**
 * The arena block of a game state, or null (not a tournament game, a legacy arena without a slug, a server before P12,
 * or a malformed block). The client's GameState type (game-core) predates the field, so it is read and checked here.
 */
export function tournamentOf(state: unknown): ArenaInfo | null {
  const t = (state as { tournament?: unknown } | null)?.tournament as Partial<ArenaInfo> | null | undefined;
  if (!t || typeof t !== "object") return null;
  if (typeof t.slug !== "string" || !SLUG.test(t.slug) || typeof t.name !== "string") return null;
  if (!isInt(t.endsAt) || typeof t.arenaClosed !== "boolean" || !isInt(t.of) || typeof t.fire !== "boolean") return null;
  if (!intOrNull(t.place) || !intOrNull(t.points)) return null;
  return { slug: t.slug, name: t.name, endsAt: t.endsAt, arenaClosed: t.arenaClosed, place: t.place, of: t.of, points: t.points, fire: t.fire };
}

/** 1 → "1st", 2 → "2nd", 3 → "3rd", 11 → "11th", 22 → "22nd" (the arena screens' rule). */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const last = n % 10;
  return `${n}${last === 1 ? "st" : last === 2 ? "nd" : last === 3 ? "rd" : "th"}`;
}

/** Time left in the arena: "18:42", "1:05:09" over an hour, "0:00" at or after the end (whole seconds, rounded up). */
export function leftLabel(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export const ARENA_COPY = {
  closed: "ARENA CLOSED",
  stillCounts: "THIS GAME STILL COUNTS",
  left: "LEFT",
  youre: "YOU’RE",
  pts: "PTS",
  players: (n: number) => `${n} ${n === 1 ? "PLAYER" : "PLAYERS"}`,
  standings: "Standings",
  standingsLabel: (name: string) => `Standings of ${name}`,
  aborted: "This game was aborted. No points either way.",
  unscored: "This game did not count for the arena.",
  scoring: "Counting the arena points…",
  earlyDraw: "early draw (before move 10)",
  streak: "2× streak",
  closedLine: "the arena has closed",
  waiting: "Waiting for the last games",
} as const;

/** The arena clock state at `now` (the server clock). */
export function arenaClock(info: Pick<ArenaInfo, "endsAt" | "arenaClosed">, now: number): { closed: boolean; leftMs: number } {
  const leftMs = Math.max(0, info.endsAt - now);
  return { closed: info.arenaClosed || leftMs <= 0, leftMs };
}

export type StripText = {
  name: string;
  /** Desktop and iPad landscape: "18:42 LEFT · YOU’RE 3RD · 14 PTS" (each part tagged so phones can drop words). */
  parts: { text: string; phoneText: string }[];
  closed: boolean;
};

/**
 * The strip (§4.6): "Friday Opera Arena" over "18:42 LEFT · YOU’RE 3RD · 14 PTS"; phones read "18:42 · 3RD · 14 PTS".
 * Every participant has a place (0 PTS before a first scored game); only without one (no participant row) the middle
 * reads the field size. After `endsAt`:
 * "ARENA CLOSED · THIS GAME STILL COUNTS".
 */
export function stripText(info: ArenaInfo, now: number): StripText {
  const clock = arenaClock(info, now);
  if (clock.closed) {
    return {
      name: info.name,
      parts: [
        { text: ARENA_COPY.closed, phoneText: ARENA_COPY.closed },
        { text: ARENA_COPY.stillCounts, phoneText: ARENA_COPY.stillCounts },
      ],
      closed: true,
    };
  }
  const left = leftLabel(clock.leftMs);
  const parts: StripText["parts"] = [{ text: `${left} ${ARENA_COPY.left}`, phoneText: left }];
  if (info.place !== null) {
    const place = ordinal(info.place).toUpperCase();
    parts.push({ text: `${ARENA_COPY.youre} ${place}`, phoneText: place });
  } else {
    parts.push({ text: ARENA_COPY.players(info.of), phoneText: ARENA_COPY.players(info.of) });
  }
  if (info.points !== null) parts.push({ text: `${info.points} ${ARENA_COPY.pts}`, phoneText: `${info.points} ${ARENA_COPY.pts}` });
  return { name: info.name, parts, closed: false };
}

// ── The result card's tournament line (§4.7) ─────────────────────────────────────────────────────────────────────────

/** What the card knows about this game's arena result: from `game:result.tournament`, or the reload snapshot. */
export type ArenaResult = {
  points: number;
  /** The fire bonus doubled this game's points. */
  fire: boolean;
  place: number | null;
  of: number;
  endsAt: number;
  arenaClosed: boolean;
};

/** The viewer's side of a `game:result.tournament` block (null for spectators: they see no tournament line). */
export function resultOfEvent(block: GameResultTournament, side: "w" | "b" | null): ArenaResult | null {
  if (!side) return null;
  const s = block.sides[side];
  return { points: s.points, fire: s.fire, place: s.rank, of: block.of, endsAt: block.endsAt, arenaClosed: block.arenaClosed };
}

/** The reload snapshot of a finished game (points/fire are the game's own `game_players` values, §5.5). */
export function resultOfSnapshot(info: ArenaInfo): ArenaResult | null {
  if (info.points === null) return null;
  return { points: info.points, fire: info.fire, place: info.place, of: info.of, endsAt: info.endsAt, arenaClosed: info.arenaClosed };
}

/**
 * "+2 points · 3rd of 24 · 18:42 left in the arena"; "+4 points · 2× streak · …" on fire; "0 points · early draw
 * (before move 10) · …" for a draw before ply 20; "… · the arena has closed" after `endsAt`.
 */
export function resultLine(r: ArenaResult, kind: "win" | "loss" | "draw" | "neutral", now: number): string {
  const parts = [r.points > 0 ? `+${r.points} ${r.points === 1 ? "point" : "points"}` : "0 points"];
  if (r.fire && r.points > 0) parts.push(ARENA_COPY.streak);
  if (kind === "draw" && r.points === 0) parts.push(ARENA_COPY.earlyDraw);
  if (r.place !== null) parts.push(`${ordinal(r.place)} of ${r.of}`);
  const clock = arenaClock(r, now);
  parts.push(clock.closed ? ARENA_COPY.closedLine : `${leftLabel(clock.leftMs)} left in the arena`);
  return parts.join(" · ");
}

// ── The strip's live values (standings deltas, ending soon, ended), per game ─────────────────────────────────────────

export type StripLive = { place: number | null; of: number; points: number | null; fire: boolean; endsAt: number; closed: boolean; finalized: boolean };

/** The strip after one `standings_delta`: the viewer's own row wins; otherwise the rank-shift rule (§5.4). */
export function applyStripDelta(prev: StripLive, e: { of: number; rows: readonly StandingRow[] }, myRef: string | null): StripLive {
  const own = myRef ? e.rows.find((r) => r.player.ref === myRef) : undefined;
  if (own) return { ...prev, of: e.of, place: own.rank, points: own.score, fire: own.fire };
  if (prev.place === null) return prev.of === e.of ? prev : { ...prev, of: e.of };
  let place = prev.place;
  for (const r of e.rows) {
    const before = r.prevRank ?? Number.POSITIVE_INFINITY;
    if (before < prev.place && r.rank >= prev.place) place -= 1;
    else if (before > prev.place && r.rank <= prev.place) place += 1;
  }
  place = Math.max(1, place);
  return place === prev.place && prev.of === e.of ? prev : { ...prev, place, of: e.of };
}

/** The strip's starting values from the state's block. */
export function stripLiveOf(info: ArenaInfo): StripLive {
  return { place: info.place, of: info.of, points: info.points, fire: info.fire, endsAt: info.endsAt, closed: info.arenaClosed, finalized: false };
}

/** The state's block with the live values over it (what the strip renders). */
export function withLive(info: ArenaInfo, live: StripLive | undefined): ArenaInfo {
  if (!live) return info;
  return { ...info, place: live.place, of: live.of, points: live.points, fire: live.fire, endsAt: live.endsAt, arenaClosed: info.arenaClosed || live.closed };
}

// ── Stores (per tab; a reload starts from the RSC snapshot again) ───────────────────────────────────────────────────

type Listener = () => void;
const MAX_GAMES = 8;

function keyedStore<V>() {
  const map = new Map<string, V>();
  const listeners = new Set<Listener>();
  const emit = () => {
    for (const l of listeners) l();
  };
  return {
    get: (k: string) => map.get(k),
    has: (k: string) => map.has(k),
    set(k: string, v: V) {
      map.delete(k);
      map.set(k, v);
      while (map.size > MAX_GAMES) map.delete(map.keys().next().value as string);
      emit();
    },
    clear() {
      map.clear();
      emit();
    },
    subscribe(l: Listener) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
}

/** game ref → this game's arena result (null: the game was not scored). Absent: not known yet. */
const results = keyedStore<ArenaResult | null>();
/** game ref → the strip's live values (absent: the state's block as it is). */
const strips = keyedStore<StripLive>();
/** tournament slug → finalized (`tournament:ended`, or a read that saw the phase `finished`). */
const finalized = keyedStore<true>();

/** Records `game:result.tournament` for the viewer's side (null = the game was not scored). */
export function recordTournamentResult(ref: string, block: unknown, side: "w" | "b" | null): void {
  if (block === null) {
    results.set(ref, null);
    return;
  }
  const b = block as Partial<GameResultTournament> | undefined;
  const s = side ? b?.sides?.[side] : undefined;
  if (!b || !s || !isInt(s.points) || typeof s.fire !== "boolean" || !intOrNull(s.rank) || !isInt(b.of) || !isInt(b.endsAt)) return;
  results.set(ref, resultOfEvent(b as GameResultTournament, side));
}

/**
 * The reload path: a finished game's snapshot values (null: the game was not scored), unless the live `game:result`
 * already recorded this game.
 */
export function seedTournamentResult(ref: string, r: ArenaResult | null): void {
  if (!results.has(ref)) results.set(ref, r);
}

export function tournamentResultOf(ref: string): ArenaResult | null | undefined {
  return results.get(ref);
}

export function useTournamentResult(ref: string): ArenaResult | null | undefined {
  return useSyncExternalStore(
    results.subscribe,
    () => results.get(ref),
    () => undefined,
  );
}

export function setStripLive(ref: string, live: StripLive): void {
  if (strips.get(ref) !== live) strips.set(ref, live);
}

export function stripLiveFor(ref: string): StripLive | undefined {
  return strips.get(ref);
}

export function useStripLive(ref: string): StripLive | undefined {
  return useSyncExternalStore(
    strips.subscribe,
    () => strips.get(ref),
    () => undefined,
  );
}

export function markFinalized(slug: string): void {
  if (!finalized.has(slug)) finalized.set(slug, true);
}

export function useArenaFinalized(slug: string): boolean {
  return useSyncExternalStore(
    finalized.subscribe,
    () => finalized.has(slug),
    () => false,
  );
}

/** Tests only. */
export function clearTournamentStores(): void {
  results.clear();
  strips.clear();
  finalized.clear();
}
