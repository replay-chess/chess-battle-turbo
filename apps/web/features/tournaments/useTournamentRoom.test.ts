// useTournamentRoom against a fake realtime (phase-12 plan §5.4, §5.5; build plan P12-E1): the watch runs on every
// (re)connect and resyncs the top board, the live count and the arena state; a version gap after a reconnect refetches
// the standings at `minVersion` (one request, after the spread); room events patch the cache (joins, leaves, deltas,
// ending soon, game start/end); strip mode listens to three events only; the cleanup unwatches, unsubscribes and
// releases the hold; Find Match takes the critical `arena_search` hold until the search ends. The QueryClient is real;
// the only fake is the socket (the realtime connection) and `fetch` for the one standings refetch.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import type { MyTournamentState, StandingRow, TournamentSnapshot } from "@repo/contracts/http/tournaments";
import { StandingsData } from "@repo/contracts/http/tournaments";
import {
  BLACK_REF,
  personFixture,
  standingRowFixture,
  tournamentEventFixtures,
  tournamentWatchAckFixture,
  TOURNAMENT_GAME_REF,
  TOURNAMENT_SLUG,
  WHITE_REF,
} from "@repo/contracts/socket/fixtures/tournament";
import type { AckError, CommandAck, CommandName, CommandPayload } from "@repo/contracts/socket/commands";
import { qk } from "@/lib/api/keys";
import { isCriticalHold, type Hold } from "@/lib/realtime/connection";
import { arenaEntry, dispatchArena, useArenaStore } from "./arenaStore";
import { snapshotFixture } from "./fixtures";
import type { ParticipantsCache } from "./queries";
import { standingsCacheOf, type StandingsCache } from "./standings";
import {
  arenaLive,
  arenaRoomKey,
  cancelSearch,
  findMatch,
  ROOM_EVENTS,
  subscribeTournamentRoom,
  useArenaLiveStore,
  type RealtimeLike,
} from "./useTournamentRoom";

const slug = TOURNAMENT_SLUG;
const events = tournamentEventFixtures();

class FakeRealtime implements RealtimeLike {
  holds = new Map<Hold, number>();
  rooms = new Map<string, { join: () => Promise<void>; leave: () => void }>();
  handlers = new Map<string, Set<(p: unknown) => void>>();
  sent: { name: string; payload: unknown }[] = [];
  live = true;
  answers: Partial<Record<CommandName, (payload: unknown) => unknown>> = {};

  acquire(hold: Hold) {
    this.holds.set(hold, (this.holds.get(hold) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const n = (this.holds.get(hold) ?? 1) - 1;
      if (n <= 0) this.holds.delete(hold);
      else this.holds.set(hold, n);
    };
  }
  room(key: string, join: () => Promise<void>, leave: () => void) {
    this.rooms.set(key, { join, leave });
    if (this.live) void join();
    return () => {
      this.rooms.delete(key);
      if (this.live) leave();
    };
  }
  on<P>(event: string, fn: (p: P) => void) {
    const set = this.handlers.get(event) ?? new Set();
    this.handlers.set(event, set);
    set.add(fn as (p: unknown) => void);
    return () => void set.delete(fn as (p: unknown) => void);
  }
  async command<N extends CommandName>(name: N, payload: CommandPayload<N>): Promise<CommandAck<N>> {
    this.sent.push({ name, payload });
    if (!this.live) throw new Error("not_connected");
    const answer = this.answers[name];
    return (answer ? answer(payload) : { ok: true }) as CommandAck<N>;
  }
  isLive() {
    return this.live;
  }
  emit(event: string, payload: unknown) {
    for (const fn of this.handlers.get(event) ?? []) fn(payload);
  }
  /** A reconnect: every room's join runs again. */
  async reconnect() {
    for (const r of this.rooms.values()) await r.join();
  }
  listenerCount() {
    return [...this.handlers.values()].reduce((n, s) => n + s.size, 0);
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const deps = (extra: Partial<Parameters<typeof subscribeTournamentRoom>[4]> = {}) => ({
  now: () => 1_793_565_012_345,
  sleep: async () => {},
  random: () => 0.5,
  ...extra,
});

function rowsOf(n: number): StandingRow[] {
  return Array.from({ length: n }, (_, i) => ({ ...standingRowFixture(i + 1), player: personFixture(`cm${String(i).padStart(3, "0")}standingsref000000000x`), prevRank: null }));
}

let qc: QueryClient;
let rt: FakeRealtime;
const realFetch = globalThis.fetch;

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  rt = new FakeRealtime();
  rt.answers["tournament:watch"] = () => tournamentWatchAckFixture();
  useArenaStore.getState().reset();
  useArenaLiveStore.getState().reset();
  qc.setQueryData<TournamentSnapshot>(qk.tournaments.detail(slug), snapshotFixture("live"));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  qc.clear();
});

describe("subscribeTournamentRoom", () => {
  it("watches on subscribe and applies the ack: top board, live count, the viewer's search", async () => {
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: WHITE_REF }, deps());
    await flush();
    assert.deepEqual(rt.sent[0], { name: "tournament:watch", payload: { slug } });
    assert.equal(rt.holds.get("lobby"), 1);
    assert.ok(rt.rooms.has(arenaRoomKey(slug)));
    const live = arenaLive(slug);
    assert.equal(live.topBoard?.gameRef, TOURNAMENT_GAME_REF);
    assert.equal(live.liveCount, 12);
    assert.equal(qc.getQueryData<TournamentSnapshot>(qk.tournaments.detail(slug))?.tournament.liveGames, 12);
    assert.equal(arenaEntry(slug).state, "searching", "the ack says this viewer searches (another tab)");
    stop();
    await flush();
    assert.deepEqual(rt.sent.at(-1), { name: "tournament:unwatch", payload: { slug } });
    assert.equal(rt.holds.size, 0, "the hold is released");
    assert.equal(rt.listenerCount(), 0, "every handler is off");
  });

  it("a not_found watch ack (cancelled while the page loaded) invalidates the snapshot, nothing else (regression: watch-races-cancel)", async () => {
    rt.answers["tournament:watch"] = () => ({ ok: false, code: "not_found" }) as AckError;
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: WHITE_REF }, deps());
    await flush();
    assert.equal(qc.getQueryState(qk.tournaments.detail(slug))?.isInvalidated, true, "the page refetches its snapshot");
    assert.equal(arenaEntry(slug).state, "idle");
    assert.equal(arenaLive(slug).topBoard, null);
    stop();
  });

  it("another refused watch (rate limited) leaves the snapshot alone", async () => {
    rt.answers["tournament:watch"] = () => ({ ok: false, code: "rate_limited" }) as AckError;
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: WHITE_REF }, deps());
    await flush();
    assert.equal(qc.getQueryState(qk.tournaments.detail(slug))?.isInvalidated, false);
    stop();
  });

  it("a reconnect with a newer standings version refetches once at minVersion, after the spread", async () => {
    qc.setQueryData<StandingsCache>(qk.tournaments.standings(slug), standingsCacheOf({ version: 110, total: 31, rows: rowsOf(3) }, 3));
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      const data = StandingsData.parse({ version: 117, total: 31, rows: rowsOf(5) });
      return new Response(JSON.stringify({ data, meta: { nextCursor: "5" } }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const slept: number[] = [];
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: null }, deps({ sleep: async (ms) => void slept.push(ms) }));
    await flush();
    await flush();
    assert.deepEqual(slept, [1000], "random 0.5 × 2000 ms");
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /\/api\/tournaments\/sunday-fischer-cup-7q2\/standings\?minVersion=117$/);
    const cache = qc.getQueryData<StandingsCache>(qk.tournaments.standings(slug));
    assert.equal(cache?.pages[0]?.version, 117);
    assert.equal(cache?.pages[0]?.rows.length, 5);
    // a second reconnect at the same version does not fetch again
    await rt.reconnect();
    await flush();
    assert.equal(urls.length, 1);
    stop();
  });

  it("re-emits find_match when the server lost the pool entry, keeping the on-screen since", async () => {
    rt.answers["tournament:watch"] = () => ({ ...tournamentWatchAckFixture(), me: { searching: null, inGameRef: null } });
    rt.answers["tournament:find_match"] = () => ({ ok: true, since: 1_793_565_099_000 });
    dispatchArena(slug, { type: "find", now: 1_793_565_000_000 });
    dispatchArena(slug, { type: "find_ok", since: 1_793_565_000_010 });
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: WHITE_REF }, deps());
    await flush();
    await flush();
    assert.ok(rt.sent.some((s) => s.name === "tournament:find_match"));
    assert.deepEqual([arenaEntry(slug).state, arenaEntry(slug).since], ["searching", 1_793_565_000_010]);
    stop();
    dispatchArena(slug, { type: "cancel" });
  });

  it("player_joined / player_left patch the lobby list, the counts and the JUST JOINED marks", async () => {
    qc.setQueryData<ParticipantsCache>(qk.tournaments.participants(slug, ""), { pages: [{ rows: [], nextCursor: null }], pageParams: [undefined] });
    qc.setQueryData<MyTournamentState>(qk.tournaments.me(slug), { participant: true, isHost: false, canLeave: true, seed: 9, of: 30, row: null, state: "idle", currentGameRef: null, inviteUrl: null, accessCode: null, entitled: true });
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: null }, deps());
    rt.emit("tournament:player_joined", events["tournament:player_joined"]);
    rt.emit("tournament:player_joined", events["tournament:player_joined"]); // a duplicate emit
    const list = qc.getQueryData<ParticipantsCache>(qk.tournaments.participants(slug, ""));
    assert.equal(list?.pages[0]?.rows.length, 1, "one row, de-duplicated by ref");
    assert.equal(qc.getQueryData<TournamentSnapshot>(qk.tournaments.detail(slug))?.tournament.players, 31);
    assert.equal(qc.getQueryData<MyTournamentState>(qk.tournaments.me(slug))?.of, 31);
    assert.ok(arenaLive(slug).justJoined[WHITE_REF]);
    rt.emit("tournament:player_left", events["tournament:player_left"]);
    assert.equal(qc.getQueryData<ParticipantsCache>(qk.tournaments.participants(slug, ""))?.pages[0]?.rows.length, 0);
    assert.equal(qc.getQueryData<TournamentSnapshot>(qk.tournaments.detail(slug))?.tournament.players, 30);
    // another tournament's frame is ignored
    rt.emit("tournament:player_left", { ...events["tournament:player_left"], slug: "tal-attack-night-x4p", count: 2 });
    assert.equal(qc.getQueryData<TournamentSnapshot>(qk.tournaments.detail(slug))?.tournament.players, 30);
    stop();
  });

  it("a newcomer takes its seed and every loaded row from that seed moves down one; a leaver's rows below move up (verify-1-cycle-2 UI 3)", async () => {
    const person = (ref: string, name: string) => ({ ...events["tournament:player_joined"].player, ref, username: name, displayName: name });
    const rows = [
      { player: person("cmxa0000000000000000000a1", "you_a"), seed: 1, joinedAt: new Date(0).toISOString(), tags: [] },
      { player: person("cmxa0000000000000000000a2", "lucena_now"), seed: 2, joinedAt: new Date(0).toISOString(), tags: [] },
      { player: person("cmxa0000000000000000000a3", "endgame_ellie"), seed: 3, joinedAt: new Date(0).toISOString(), tags: [] },
      { player: person("cmxa0000000000000000000a4", "philidor_pos"), seed: 4, joinedAt: new Date(0).toISOString(), tags: [] },
    ];
    qc.setQueryData<ParticipantsCache>(qk.tournaments.participants(slug, ""), { pages: [{ rows, nextCursor: null }], pageParams: [undefined] });
    qc.setQueryData<MyTournamentState>(qk.tournaments.me(slug), { participant: true, isHost: false, canLeave: true, seed: 3, of: 4, row: null, state: "idle", currentGameRef: null, inviteUrl: null, accessCode: null, entitled: true });
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: "cmxa0000000000000000000a3" }, deps());
    // B (1500) joins: the server seeds them 2nd (rating at join, descending).
    const joined = { ...events["tournament:player_joined"], player: person("cmxa0000000000000000000b1", "player_b"), seed: 2, count: 5 };
    rt.emit("tournament:player_joined", joined);
    const list = () => qc.getQueryData<ParticipantsCache>(qk.tournaments.participants(slug, ""))!.pages[0]!.rows.map((r) => [r.player.username, r.seed]);
    assert.deepEqual(list(), [["you_a", 1], ["player_b", 2], ["lucena_now", 3], ["endgame_ellie", 4], ["philidor_pos", 5]]);
    assert.equal(qc.getQueryData<MyTournamentState>(qk.tournaments.me(slug))?.seed, 4, "the viewer (endgame_ellie) is seed 4 of 5 now");
    rt.emit("tournament:player_left", { ...events["tournament:player_left"], playerRef: "cmxa0000000000000000000a2", count: 4 });
    assert.deepEqual(list(), [["you_a", 1], ["player_b", 2], ["endgame_ellie", 3], ["philidor_pos", 4]]);
    assert.equal(qc.getQueryData<MyTournamentState>(qk.tournaments.me(slug))?.seed, 3);
    stop();
  });

  it("a late entry into a live arena: the loaded standings take the new count and are marked for a refetch (verify-1 UI 5)", async () => {
    qc.setQueryData<StandingsCache>(qk.tournaments.standings(slug), standingsCacheOf({ version: 40, total: 30, rows: rowsOf(12) }, 12));
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: null }, deps());
    rt.emit("tournament:player_joined", events["tournament:player_joined"]);
    const cache = qc.getQueryData<StandingsCache>(qk.tournaments.standings(slug));
    assert.equal(cache?.pages[0]?.total, 31, "STANDINGS · 31 PLAYERS at once");
    assert.equal(qc.getQueryState(qk.tournaments.standings(slug))?.isInvalidated, true, "the list refetches to show the new row");
    stop();
  });

  it("standings_delta: applies N+1, moves the viewer's own row, ignores a duplicate", async () => {
    const rows = rowsOf(12);
    qc.setQueryData<StandingsCache>(qk.tournaments.standings(slug), standingsCacheOf({ version: 116, total: 31, rows }, 12));
    const mine = rows[11]!;
    qc.setQueryData<MyTournamentState>(qk.tournaments.me(slug), { participant: true, isHost: false, canLeave: false, seed: 4, of: 31, row: mine, state: "idle", currentGameRef: null, inviteUrl: null, accessCode: null, entitled: true });
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "strip", myRef: mine.player.ref }, deps());
    const delta = { slug, version: 117, of: 31, rows: [{ ...mine, rank: 2, prevRank: 12, score: 30 }, { ...rows[1]!, rank: 3, prevRank: 2 }], at: 1 };
    rt.emit("tournament:standings_delta", delta);
    const cache = qc.getQueryData<StandingsCache>(qk.tournaments.standings(slug));
    assert.equal(cache?.pages[0]?.version, 117);
    assert.equal(cache?.pages[0]?.rows[1]?.player.ref, mine.player.ref);
    assert.equal(qc.getQueryData<MyTournamentState>(qk.tournaments.me(slug))?.row?.rank, 2);
    rt.emit("tournament:standings_delta", delta);
    assert.equal(qc.getQueryData<StandingsCache>(qk.tournaments.standings(slug)), cache, "the duplicate is ignored");
    stop();
  });

  it("strip mode listens to three events only; arena mode to the whole list", () => {
    const stopStrip = subscribeTournamentRoom(rt, qc, slug, { mode: "strip", myRef: null }, deps());
    assert.deepEqual([...rt.handlers.entries()].filter(([, s]) => s.size).map(([e]) => e).sort(), [...ROOM_EVENTS.strip].sort());
    stopStrip();
    const stopArena = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: null }, deps());
    assert.deepEqual([...rt.handlers.entries()].filter(([, s]) => s.size).map(([e]) => e).sort(), [...ROOM_EVENTS.arena].sort());
    stopArena();
  });

  it("game_started for the viewer → in_game; game_ended → idle and `me` refetched; ending_soon patches endsAt", async () => {
    qc.setQueryData<MyTournamentState>(qk.tournaments.me(slug), { participant: true, isHost: false, canLeave: false, seed: 4, of: 24, row: null, state: "in_game", currentGameRef: TOURNAMENT_GAME_REF, inviteUrl: null, accessCode: null, entitled: true });
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: WHITE_REF }, deps());
    await flush();
    dispatchArena(slug, { type: "cancel" });
    rt.emit("tournament:game_started", events["tournament:game_started"]);
    assert.deepEqual([arenaEntry(slug).state, arenaEntry(slug).gameRef], ["in_game", TOURNAMENT_GAME_REF]);
    assert.equal(arenaLive(slug).liveCount, 12);
    rt.emit("tournament:game_ended", events["tournament:game_ended"]);
    assert.equal(arenaEntry(slug).state, "idle");
    assert.equal(qc.getQueryState(qk.tournaments.me(slug))?.isInvalidated, true, "`me` is refetched on next use");
    assert.equal(arenaLive(slug).liveCount, 11);
    rt.emit("tournament:ending_soon", events["tournament:ending_soon"]);
    const endsAt = qc.getQueryData<TournamentSnapshot>(qk.tournaments.detail(slug))?.tournament.endsAt;
    assert.equal(endsAt, new Date(events["tournament:ending_soon"].endsAt).toISOString());
    stop();
  });

  it("ended navigates (arena mode), cancelled ends a search and leaves; updated{delayed} reports the new start", async () => {
    const seen: string[] = [];
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: WHITE_REF }, deps({
      onEnded: (_e, inGame) => seen.push(`ended:${inGame}`),
      onCancelled: (e) => seen.push(`cancelled:${e.reason}`),
      onDelayed: (at) => seen.push(`delayed:${at}`),
    }));
    await flush();
    rt.emit("tournament:updated", events["tournament:updated"]);
    rt.emit("tournament:ended", events["tournament:ended"]);
    rt.emit("tournament:cancelled", events["tournament:cancelled"]);
    assert.deepEqual(seen, [`delayed:${events["tournament:updated"].startsAt}`, "ended:false", "cancelled:not_enough_players"]);
    assert.equal(arenaEntry(slug).state, "idle", "the search the watch ack restored is ended by the cancel");
    stop();
  });

  it("the top_board event replaces the board and the live count", () => {
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: null }, deps());
    const e = { ...events["tournament:top_board"], moveNo: 23, liveCount: 9 };
    rt.emit("tournament:top_board", e);
    assert.equal(arenaLive(slug).topBoard?.moveNo, 23);
    assert.equal(arenaLive(slug).liveCount, 9);
    assert.equal((arenaLive(slug).topBoard as unknown as { slug?: string }).slug, undefined, "the room fields are stripped");
    stop();
  });

  it("does nothing on a negative or missing watch ack, and joins again after a reconnect", async () => {
    rt.answers["tournament:watch"] = () => ({ ok: false, code: "not_found" }) satisfies AckError;
    const stop = subscribeTournamentRoom(rt, qc, slug, { mode: "arena", myRef: null }, deps());
    await flush();
    assert.equal(arenaLive(slug).topBoardKnown, false);
    rt.answers["tournament:watch"] = () => tournamentWatchAckFixture();
    await rt.reconnect();
    assert.equal(arenaLive(slug).topBoardKnown, true);
    assert.equal(rt.sent.filter((s) => s.name === "tournament:watch").length, 2);
    stop();
  });
});

describe("Find Match / Cancel", () => {
  it("takes the critical arena_search hold for the search and releases it when the search ends", async () => {
    assert.equal(isCriticalHold("arena_search"), true);
    assert.equal(isCriticalHold("lobby"), false);
    rt.answers["tournament:find_match"] = () => ({ ok: true, since: 1_793_565_000_000 });
    const out = await findMatch(rt, slug, () => 1_793_564_999_000);
    assert.deepEqual(out, { ok: true, since: 1_793_565_000_000 });
    assert.equal(rt.holds.get("arena_search"), 1);
    await cancelSearch(rt, slug);
    assert.deepEqual(rt.sent.at(-1), { name: "tournament:cancel_search", payload: { slug } });
    assert.equal(rt.holds.has("arena_search"), false);
    assert.equal(arenaEntry(slug).state, "idle");
  });

  it("a negative ack reverts the card and hands back the code (not_member with its 402 reason)", async () => {
    rt.answers["tournament:find_match"] = () => ({ ok: false, code: "not_member", reason: "trial_used" });
    const out = await findMatch(rt, slug, () => 1);
    assert.deepEqual(out, { ok: false, code: "not_member", reason: "trial_used", gameRef: undefined, retryAfterMs: undefined });
    assert.equal(arenaEntry(slug).state, "idle");
    assert.equal(rt.holds.has("arena_search"), false);
  });

  it("no connection: reverts with not_connected", async () => {
    rt.live = false;
    const out = await findMatch(rt, slug, () => 1);
    assert.equal(out.ok, false);
    assert.equal(arenaEntry(slug).state, "idle");
  });

  it("pairing releases the hold too (the search is over)", async () => {
    rt.answers["tournament:find_match"] = () => ({ ok: true, since: 5 });
    await findMatch(rt, slug, () => 1);
    assert.equal(rt.holds.get("arena_search"), 1);
    dispatchArena(slug, { type: "paired", gameRef: TOURNAMENT_GAME_REF, color: "b", opponent: personFixture(BLACK_REF), positionLabel: "x", receivedAt: 10 });
    assert.equal(rt.holds.has("arena_search"), false);
  });
});
