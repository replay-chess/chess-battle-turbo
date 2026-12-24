// The standings mirror (phase-12 plan §8.5, §12.1 StandingsMirror row): load and buffered joins, version order with
// the 300 ms gap wait, the lost-finish reload, ranks equal to the D12-13 comparator, prevRank.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TournamentScore } from "@repo/db/live";
import type { ParticipantRecord, ParticipantsLoad } from "@repo/db/tournaments";
import { compareStanding } from "@repo/domain/tournaments";
import { createMemoryMetrics, SILENT_LOGGER } from "../../src/ports";
import { StandingsMirror, type StandingsDelta } from "../../src/tournaments/StandingsMirror";
import { user } from "../helpers";
import { FakeClock, participant, settle } from "./support";

function setup(rows: ParticipantRecord[], version = 0) {
  const clock = new FakeClock();
  const deltas: StandingsDelta[] = [];
  const metrics = createMemoryMetrics();
  const db = { rows, version, loads: 0, gate: null as Promise<void> | null };
  const load = async (): Promise<ParticipantsLoad> => {
    db.loads++;
    if (db.gate) await db.gate;
    return { version: db.version, participantCount: db.rows.length, rows: db.rows.map((r) => ({ ...r })) };
  };
  const mirror = new StandingsMirror({
    clock,
    gapWaitMs: 300,
    metrics,
    log: SILENT_LOGGER,
    load,
    loadOne: async (ref) => ({ version: db.version, participantCount: db.rows.length, rows: db.rows.filter((r) => r.userRef === ref) }),
    onDelta: (d) => deltas.push(d),
  });
  return { clock, deltas, metrics, db, mirror };
}

const players = Array.from({ length: 6 }, (_, i) => user(`p${i}`));

function rows(): ParticipantRecord[] {
  return players.map((u, i) => participant(u, { joinOrder: i + 1 }));
}

/** A finish block for white `a` vs black `b` with their new totals. */
function block(version: number, a: ParticipantRecord, b: ParticipantRecord): TournamentScore {
  const row = (r: ParticipantRecord) => ({
    userId: r.userId!,
    joinOrder: r.joinOrder,
    score: r.score,
    games: r.games,
    w: r.w,
    d: r.d,
    l: r.l,
    streak: r.streak,
    fire: r.fire,
    whiteCount: r.whiteCount,
    blackCount: r.blackCount,
    lastOpponentId: null,
  });
  return {
    tournamentId: 1n,
    slug: "arena",
    version,
    endsAt: null,
    participantCount: 6,
    awards: [
      { userId: a.userId!, color: "w", points: 2, onFire: false },
      { userId: b.userId!, color: "b", points: 0, onFire: false },
    ],
    rows: [row(a), row(b)],
  };
}

const won = (r: ParticipantRecord, pts = 2): ParticipantRecord => ({ ...r, score: r.score + pts, games: r.games + 1, w: r.w + 1, streak: r.streak + 1 });
const lost = (r: ParticipantRecord): ParticipantRecord => ({ ...r, games: r.games + 1, l: r.l + 1, streak: 0 });

describe("StandingsMirror", () => {
  test("load once; joins during the load are buffered and de-duplicated by ref (the loaded row wins)", async () => {
    const base = rows();
    const { mirror, db } = setup(base.slice(0, 4), 3);
    let open!: () => void;
    db.gate = new Promise((r) => (open = r));
    const loading = mirror.ensureLoaded();
    const late = players[5]!;
    mirror.applyJoin({ ref: late.ref, username: null, displayName: late.name, avatarUrl: null, rating: 1500, joinOrder: 6 });
    mirror.applyJoin({ ref: players[0]!.ref, username: null, displayName: "dup", avatarUrl: null, rating: 1500, joinOrder: 1 });
    open();
    await loading;
    await mirror.ensureLoaded();
    assert.equal(db.loads, 1, "loaded once");
    assert.equal(mirror.size, 5);
    assert.equal(mirror.row(players[0]!.ref)!.displayName, players[0]!.name, "the loaded row wins over a duplicate join");
    assert.equal(mirror.version, 3);
    assert.equal(mirror.rankOf(late.ref), 5, "joinOrder 6 ranks last at 0 points");
  });

  test("N+1 after N; a held N+2 is released when N+1 arrives; prevRank and ranks follow the comparator", async () => {
    const { mirror, deltas, metrics } = setup(rows(), 0);
    await mirror.ensureLoaded();
    const r = new Map(rows().map((x) => [x.userRef!, x]));
    const [a, b, c, d] = players.map((p) => r.get(p.ref)!);
    const a1 = won(a!);
    const b1 = lost(b!);
    const c1 = won(c!);
    const d1 = lost(d!);
    // v2 arrives first (two finishes committed out of order on two connections).
    const second = mirror.applyScore(block(2, c1, d1));
    await settle();
    assert.equal(deltas.length, 0, "held");
    const first = mirror.applyScore(block(1, a1, b1));
    await Promise.all([first, second]);
    assert.deepEqual(deltas.map((x) => x.version), [1, 2], "emitted in version order");
    assert.equal(metrics.counts.get("ws.tournament.delta_reordered"), 1);
    // After v1: a 2 pts (rank 1); b lost: 1 game, 0 pts, ranks after every 0-game player.
    assert.deepEqual(deltas[0]!.rows.map((x) => [x.player.ref, x.prevRank, x.rank]), [
      [a!.userRef, 1, 1],
      [b!.userRef, 2, 6],
    ]);
    // After v2: c also 2 pts with 1 game but joined after a → rank 2; d loses → after b by joinOrder.
    assert.deepEqual(deltas[1]!.rows.map((x) => [x.player.ref, x.prevRank, x.rank]), [
      [c!.userRef, 2, 2],
      [d!.userRef, 3, 6],
    ]);
    const expected = [...mirror.list()].sort((x, y) =>
      compareStanding({ score: x.score, gamesPlayed: x.games, joinOrder: x.joinOrder }, { score: y.score, gamesPlayed: y.games, joinOrder: y.joinOrder }),
    );
    assert.deepEqual(mirror.list().map((x) => x.key), expected.map((x) => x.key));
    assert.equal(deltas[1]!.of, 6);
  });

  test("a missing version → reload after 300 ms (and the delta at the version read)", async () => {
    const base = rows();
    const { mirror, deltas, db, clock, metrics } = setup(base, 0);
    await mirror.ensureLoaded();
    const [a, b] = base;
    // The database moved to version 2 (v1's response is lost forever).
    db.rows = base.map((x) => (x === a ? won(won(x)) : x === b ? lost(lost(x)) : x));
    db.version = 2;
    const pending = mirror.applyScore(block(2, won(won(a!)), lost(lost(b!))));
    await clock.advance(299);
    assert.equal(db.loads, 1, "still waiting for v1");
    await clock.advance(1);
    await pending;
    await settle();
    assert.equal(db.loads, 2, "reloaded");
    assert.equal(metrics.counts.get("ws.tournament.mirror_reload{reason=gap}"), 1);
    assert.equal(mirror.version, 2);
    assert.equal(mirror.row(a!.userRef!)!.score, 4);
    assert.deepEqual(deltas.map((x) => x.version), [2]);
    assert.equal(deltas[0]!.rows[0]!.rank, 1);
  });

  test("a lost finish response (finished: false): reload and a delta for that game's players", async () => {
    const base = rows();
    const { mirror, deltas, db } = setup(base, 4);
    await mirror.ensureLoaded();
    const [a, b] = base;
    db.rows = base.map((x) => (x === a ? won(x) : x === b ? lost(x) : x));
    db.version = 5;
    await mirror.lostFinish([a!.userRef!, b!.userRef!]);
    assert.equal(mirror.version, 5);
    assert.deepEqual(deltas.map((x) => [x.version, x.rows.map((r) => r.player.ref)]), [[5, [a!.userRef, b!.userRef]]]);
    assert.equal(deltas[0]!.rows[0]!.prevRank, 1);
    assert.equal(deltas[0]!.rows[0]!.score, 2);
  });

  test("a stale block (≤ the loaded version) is not applied twice", async () => {
    const base = rows();
    const { mirror, deltas } = setup(base.map((x, i) => (i === 0 ? won(x) : x)), 7);
    await mirror.ensureLoaded();
    const ranks = await mirror.applyScore(block(7, won(base[0]!), lost(base[1]!)));
    assert.ok(ranks);
    assert.equal(deltas.length, 0);
    assert.equal(mirror.row(base[1]!.userRef!)!.games, 0, "the loaded snapshot stays");
  });

  test("a deleted participant ranks with the snapshot name and no ref; a leave removes a row", async () => {
    const base = rows();
    base[2] = { ...base[2]!, userId: null, userRef: null, name: null, displayName: null, score: 9, games: 3 };
    const { mirror } = setup(base, 0);
    await mirror.ensureLoaded();
    const top = mirror.list()[0]!;
    assert.deepEqual([top.userRef, top.displayName, mirror.standingRow(top).player.ref], [null, "Deleted player", null]);
    mirror.applyLeave(players[5]!.ref);
    assert.equal(mirror.size, 5);
  });
});

// fix-r16 item 1: an invite-only arena's room is for its participants and admins (the web's access rule).
test("canWatch: a public arena for everyone; an invite-only one for participants and admins only", async () => {
  const clock = new FakeClock();
  const list = rows();
  let inviteOnly = false;
  let reads = 0;
  const mirror = new StandingsMirror({
    clock,
    gapWaitMs: 300,
    metrics: createMemoryMetrics(),
    log: SILENT_LOGGER,
    load: async () => ({ version: 0, participantCount: list.length, rows: list, inviteOnly }),
    loadOne: async (ref) => {
      reads++;
      return { version: 0, participantCount: list.length, rows: list.filter((r) => r.userRef === ref), inviteOnly };
    },
    onDelta: () => {},
  });
  assert.equal(await mirror.canWatch("outsider", false), true, "public: anyone");
  assert.equal(await mirror.canWatch("someone-else", false), true);
  assert.equal(reads, 1, "the visibility is read once");

  inviteOnly = true;
  const priv = new StandingsMirror({
    clock,
    gapWaitMs: 300,
    metrics: createMemoryMetrics(),
    log: SILENT_LOGGER,
    load: async () => ({ version: 0, participantCount: list.length, rows: list, inviteOnly: true }),
    loadOne: async (ref) => ({ version: 0, participantCount: list.length, rows: list.filter((r) => r.userRef === ref), inviteOnly: true }),
    onDelta: () => {},
  });
  assert.equal(await priv.canWatch("outsider", false), false, "invite-only: not a participant");
  assert.equal(await priv.canWatch(list[0]!.userRef!, false), true, "a participant");
  assert.equal(await priv.canWatch("outsider", true), true, "an admin");
  await priv.ensureLoaded();
  assert.equal(await priv.canWatch(list[1]!.userRef!, false), true, "a known participant after the load");
  assert.equal(await priv.canWatch("outsider", false), false);
});
