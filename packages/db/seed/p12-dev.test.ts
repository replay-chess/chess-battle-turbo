// Pure parts of the P12 dev seed (phase-12 plan §6.9). The seed itself writes a local Postgres through the product's
// statements; its run, and the rows it leaves, are recorded in the P12-A2 hand-back. Here: the data tables against
// the scoring and phase rules of DOM `@repo/domain/tournaments` (loaded by file URL, as the seed loads it), and the
// mover's games replayed move by move.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Chess } from "chess.js";
import { checkAuditEntry } from "../src/audit";
import {
  BYRNE_FISCHER_SANS,
  CATALOGUE,
  DRAFT_FALLBACK_PLIES,
  DRAFT_MOMENTS,
  FISCHER_MOMENTS,
  MEMBER,
  P12_DEV_AUDIT,
  P12_DEV_LEGENDS,
  P12_DEV_PERSONAS,
  P12_DEV_PLAYERS,
  P12_DEV_REPORTS,
  P12_DEV_TOURNAMENTS,
  SYNTHETIC_PLY,
  TRIAL,
  auditRequestId,
  clocksFor,
  fenAfter,
  findSequence,
  initialsOf,
  loadTournamentDomain,
  opponentNeeds,
  pgnMoves,
  playGame,
  playOpening,
  seedEmail,
  syntheticTotals,
  timesOf,
  tournamentRef,
  type TournamentDomain,
  type TournamentSpec,
} from "./p12-dev";
import { SHARED_LETTER_EMAIL } from "./writer";

type PhaseFns = {
  derivePhase(t: { status: string; lobbyOpensAt: Date | null; endsAt: Date | null; startsAt?: Date | null }, now: Date): string;
  joinStateOf(t: { status: string; lobbyOpensAt: Date | null; endsAt: Date | null; startsAt: Date; lateJoinUntil: Date | null;
    participantCount: number; maxParticipants: number | null }, now: Date): string;
};

const NOW = new Date("2026-12-03T18:00:00.000Z");
let dom: TournamentDomain & PhaseFns;
const spec = (key: string): TournamentSpec => P12_DEV_TOURNAMENTS.find((s) => s.key === key)!;
const NAMES = new Set(P12_DEV_PLAYERS.map((p) => p.name));

before(async () => {
  dom = (await loadTournamentDomain()) as TournamentDomain & PhaseFns;
});

describe("P12 dev seed: users", () => {
  it("30 distinct synthetic players with valid usernames and board initials; personas apart", () => {
    assert.equal(P12_DEV_PLAYERS.length, 30);
    assert.equal(NAMES.size, 30);
    const all = [...P12_DEV_PLAYERS, ...Object.values(P12_DEV_PERSONAS)];
    for (const p of all) {
      assert.match(p.name, /^[A-Za-z0-9_]{3,20}$/, p.name);
      assert.match(p.initials, /^[A-Z]{2}$/, p.name);
      assert.ok(p.rating >= 800 && p.rating <= 2500);
    }
    for (const p of Object.values(P12_DEV_PERSONAS)) assert.ok(!NAMES.has(p.name), `${p.name} is a persona, not one of the 30`);
    assert.equal(P12_DEV_PERSONAS.member.name, "knightowl_88");
  });

  it("e-mails are synthetic (.invalid, excluded from the user-count tripwire) and never a shared e2e letter", () => {
    for (const p of [...P12_DEV_PLAYERS, ...Object.values(P12_DEV_PERSONAS)]) {
      const email = seedEmail(p.name);
      assert.match(email, /^seed\+[a-z0-9_]+\.p12@test\.invalid$/);
      assert.doesNotMatch(email, SHARED_LETTER_EMAIL);
    }
  });

  it("initialsOf takes the first letters of the first two words", () => {
    assert.equal(initialsOf("vera_b"), "VB");
    assert.equal(initialsOf("Deleted player"), "DP");
    assert.equal(initialsOf("knightrider"), "KN");
    assert.equal(initialsOf("e4_enjoyer"), "EE");
  });
});

describe("P12 dev seed: the §6.9 tournaments", () => {
  it("nine tournaments with the plan's slugs, valid clocks, durations and caps", () => {
    const expected: Record<string, [string, string]> = {
      friday: ["friday-opera-arena", "ACTIVE"],
      sunday: ["sunday-fischer-cup", "LOBBY"],
      tal: ["tal-attack-night", "LOBBY"],
      endgame: ["endgame-evening-bh3", "LOBBY"],
      invite: ["invite-only-duel", "LOBBY"],
      late: ["late-entry-closed", "ACTIVE"],
      october: ["october-kasparov-open", "COMPLETED"],
      morphy: ["morphy-blitz-12", "COMPLETED"],
      cancelled: ["cancelled-arena", "CANCELLED"],
    };
    assert.deepEqual(P12_DEV_TOURNAMENTS.map((s) => s.key).sort(), Object.keys(expected).sort());
    for (const s of P12_DEV_TOURNAMENTS) {
      const [prefix, status] = expected[s.key]!;
      const slug = dom.slugFor(s.name, tournamentRef(s.key));
      assert.match(slug, new RegExp(`^${prefix}-[0-9a-hjkmnp-tv-z]{3}$`), s.key);
      assert.equal(dom.slugFor(s.name, tournamentRef(s.key)), slug, "deterministic: the seed is idempotent by slug");
      assert.equal(s.status, status);
      assert.ok(dom.TOURNAMENT_CLOCKS[s.clock], s.clock);
      assert.ok([30, 60, 90].includes(s.durationMinutes));
      assert.ok(s.entrants.length <= s.maxParticipants && s.maxParticipants <= 64, s.key);
      const who = s.entrants.map((x) => x.who);
      assert.equal(new Set(who).size, who.length, `${s.key}: an entrant twice`);
      for (const w of who) assert.ok(NAMES.has(w) || w === MEMBER || w === TRIAL, `${s.key}: unknown ${w}`);
      if (s.host) assert.ok(who.includes(s.host), `${s.key}: the host plays`);
    }
    assert.equal(new Set(P12_DEV_TOURNAMENTS.map((s) => tournamentRef(s.key))).size, 9);
  });

  it("player counts and personas are the plan's: 24 live (member in), 18/32 lobby (trial in, member not), 31 and 22 finished", () => {
    const n = (k: string) => spec(k).entrants.length;
    assert.deepEqual([n("friday"), n("sunday"), n("tal"), n("endgame"), n("invite"), n("october"), n("morphy")], [24, 18, 9, 4, 2, 31, 22]);
    const has = (k: string, w: string) => spec(k).entrants.some((x) => x.who === w);
    assert.ok(has("friday", MEMBER) && has("october", MEMBER) && has("morphy", MEMBER));
    assert.ok(has("sunday", TRIAL) && !has("sunday", MEMBER));
    assert.equal(spec("sunday").host, "vera_b");
    assert.equal(spec("sunday").positions.length, 5);
    assert.equal(spec("invite").visibility, "INVITE");
    assert.equal(spec("invite").maxParticipants, 2);
    assert.equal(spec("friday").liveGames!.length, 9);
    const live = spec("friday").liveGames!.flatMap(([w, b]) => [w, b]);
    assert.equal(new Set(live).size, 18, "nobody plays two live games");
    assert.ok(!live.includes(MEMBER), "the member persona is idle");
    for (const w of live) assert.ok(has("friday", w));
  });

  it("each state is the board state the plan names (DOM derivePhase / joinStateOf at the seed's times)", () => {
    const state = (k: string) => {
      const s = spec(k);
      const tm = timesOf(s, NOW, dom);
      const row = { status: s.status, lobbyOpensAt: tm.lobbyOpensAt, endsAt: tm.endsAt, startsAt: tm.scheduledStartAt, lateJoinUntil: tm.lateJoinUntil,
        participantCount: s.entrants.length, maxParticipants: s.maxParticipants };
      return [dom.derivePhase(row, NOW), dom.joinStateOf(row, NOW)];
    };
    assert.deepEqual(state("friday"), ["live", "late_entry"]);
    assert.deepEqual(state("sunday"), ["lobby", "open"]);
    assert.deepEqual(state("tal"), ["upcoming", "open"]);
    assert.deepEqual(state("endgame"), ["lobby", "starting_soon"]);
    assert.deepEqual(state("invite"), ["upcoming", "full"]);
    assert.deepEqual(state("late"), ["live", "closed"]);
    assert.deepEqual(state("october"), ["finished", "closed"]);
    assert.deepEqual(state("morphy"), ["finished", "closed"]);
    assert.deepEqual(state("cancelled"), ["cancelled", "cancelled"]);
    const f = timesOf(spec("friday"), NOW, dom);
    assert.equal(f.endsAt!.getTime() - NOW.getTime(), 19 * 60_000, "ends in 19 min");
    assert.equal(NOW.getTime() - f.startedAt!.getTime(), 41 * 60_000, "started 41 min ago");
    const l = timesOf(spec("late"), NOW, dom);
    assert.equal(NOW.getTime() - l.lateJoinUntil.getTime(), 5 * 60_000, "late entry closed 5 min ago");
    const o = timesOf(spec("october"), NOW, dom);
    assert.ok(Math.abs(NOW.getTime() - o.completedAt!.getTime() - 8 * 24 * 3_600_000) < 5 * 60_000, "finished 8 days ago");
    const s = timesOf(spec("sunday"), NOW, dom);
    assert.equal(s.scheduledStartAt.getTime() - NOW.getTime(), 45 * 60_000);
  });

  it("the member's games give the boards' numbers: live 14 pts / 6 games / streak 1; finished 14 pts, 4W 1D 1L", () => {
    const fold = (k: string) =>
      dom.scoreSequence(spec(k).memberGames!.map((g) => ({ outcome: g.outcome, plyCount: Math.max(g.minPly ?? 30, 30) })), dom.DEFAULT_SCORING).totals;
    const fri = fold("friday");
    assert.deepEqual([fri.score, fri.gamesPlayed, fri.streak, fri.fire], [14, 6, 1, false]);
    const oct = fold("october");
    assert.deepEqual([oct.score, oct.wins, oct.draws, oct.losses], [14, 4, 1, 1]);
    // The draw is at least 20 plies from the start position: an early draw would score 0 (plan §8.1).
    assert.ok(spec("october").memberGames!.filter((g) => g.outcome === "draw").every((g) => (g.minPly ?? 0) >= 20));
  });

  it("every row-only target has a result sequence, consistent with the member's games against that player", () => {
    for (const s of P12_DEV_TOURNAMENTS) {
      const needs = opponentNeeds(s.memberGames ?? []);
      for (const en of s.entrants) {
        if (en.who === MEMBER || !en.totals) continue;
        const need = needs.get(en.who);
        const seq = findSequence(en.totals, dom, need, `${s.key}:${en.who}`);
        assert.ok(seq, `${s.key} ${en.who} ${JSON.stringify(en.totals)}`);
        const tot = syntheticTotals(dom, en.totals, need, `${s.key}:${en.who}`);
        assert.equal(tot.score, en.totals.score);
        assert.equal(tot.gamesPlayed, en.totals.games);
        if (en.totals.streak !== undefined) assert.equal(tot.streak, en.totals.streak, `${s.key} ${en.who}`);
        assert.equal(tot.fire, tot.streak >= 2);
        if (need) assert.ok(tot.wins >= need.w && tot.draws >= need.d && tot.losses >= need.l, `${s.key} ${en.who}`);
      }
    }
    assert.equal(findSequence({ score: 99, games: 3 }, dom), null);
    assert.deepEqual(findSequence({ score: 0, games: 0 }, dom), []);
  });

  it("standings: vera_b leads the live arena on fire, the member is 3rd; 3rd of 31 in the finished one", () => {
    const standings = (k: string) => {
      const s = spec(k);
      const needs = opponentNeeds(s.memberGames ?? []);
      const memberTotals = s.memberGames
        ? dom.scoreSequence(s.memberGames.map((g) => ({ outcome: g.outcome, plyCount: SYNTHETIC_PLY })), dom.DEFAULT_SCORING).totals
        : null;
      return dom.rankStandings(
        s.entrants.map((en, i) => {
          const tot = en.who === MEMBER && memberTotals ? memberTotals : syntheticTotals(dom, en.totals, needs.get(en.who), `${s.key}:${en.who}`);
          return { who: en.who, score: tot.score, gamesPlayed: tot.gamesPlayed, joinOrder: i + 1, fire: tot.fire };
        }),
      );
    };
    const fri = standings("friday");
    assert.deepEqual(fri.slice(0, 3).map((r) => [r.who, r.score]), [["vera_b", 19], ["hypermodern_g", 16], [MEMBER, 14]]);
    assert.equal(fri[0]!.fire, true);
    const oct = standings("october");
    assert.equal(oct.length, 31);
    assert.deepEqual(oct.slice(0, 3).map((r) => [r.who, r.score]), [["vera_b", 21], ["lucena_now", 17], [MEMBER, 14]]);
    const mor = standings("morphy");
    assert.equal(mor.find((r) => r.who === MEMBER)!.gamesPlayed, 0, "results no_games");
  });
});

describe("P12 dev seed: positions", () => {
  it("the Fischer moments replay from the Game of the Century; move 17 is the catalogue position", () => {
    const fens = FISCHER_MOMENTS.map((m) => fenAfter(BYRNE_FISCHER_SANS, m.ply));
    assert.equal(new Set(fens).size, 5);
    for (const f of fens) assert.equal(f.split(" ")[1], "b", "Black (Fischer) to move");
    assert.equal(fenAfter(BYRNE_FISCHER_SANS, 33), CATALOGUE.byrne.fen);
    const end = new Chess();
    for (const san of BYRNE_FISCHER_SANS) end.move(san);
    assert.ok(end.isCheckmate(), "41…Rc2#");
  });

  it("pgnMoves reads a catalogue PGN with a SetUp FEN (Topalov–Shirov)", () => {
    const pgn = `[Event "Linares"]\n[SetUp "1"]\n[FEN "${CATALOGUE.shirov.fen}"]\n\n47...Bh3 48.gxh3 Kf5 49.Kf2 Ke4 50.Bxf6 d4 51.Be7 Kd3 52.Bc5 Kc4 53.Be7 Kb3 0-1`;
    const { sans, startFen } = pgnMoves(pgn);
    assert.equal(startFen, CATALOGUE.shirov.fen);
    assert.deepEqual(sans.slice(0, 3), ["Bh3", "gxh3", "Kf5"]);
    assert.equal(sans.length, 13);
    assert.equal(fenAfter(sans, 13, startFen), "8/4B3/6p1/8/p2p3P/1k5P/5K2/8 w - - 6 54", "after 53…Kb3 (0-1)");
  });

  it("12 draft moments, and enough Byrne–Fischer fallbacks to replace every one", () => {
    assert.equal(DRAFT_MOMENTS.length, 12);
    assert.ok(DRAFT_FALLBACK_PLIES.length >= DRAFT_MOMENTS.length);
    const fallbacks = DRAFT_FALLBACK_PLIES.map((p) => fenAfter(BYRNE_FISCHER_SANS, p));
    assert.equal(new Set(fallbacks).size, DRAFT_FALLBACK_PLIES.length);
    for (const f of fallbacks) assert.ok(!FISCHER_MOMENTS.some((m) => fenAfter(BYRNE_FISCHER_SANS, m.ply) === f), "a draft is not a tournament position");
  });

  it("the board FENs are legal positions", () => {
    for (const c of Object.values(CATALOGUE)) assert.doesNotThrow(() => new Chess(c.fen), c.slug);
  });
});

describe("P12 dev seed: the mover", () => {
  const replay = (fen: string, uci: readonly string[]) => {
    const c = new Chess(fen);
    for (const u of uci) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4) || undefined });
    return c;
  };

  it("plays the asked result from every tournament position, legally, with positive clocks (deterministic)", () => {
    for (const key of ["opera", "kasparov", "immortal"] as const) {
      const fen = CATALOGUE[key].fen;
      for (const winner of ["w", "b"] as const) {
        const g = playGame({ fen, outcome: { winner }, seed: `t:${key}:${winner}`, initialSeconds: 300, incrementSeconds: 3 });
        assert.equal(g.winner, winner);
        assert.ok(g.uci.length >= 24 || g.method === "checkmate", `${key} ${winner}: ${g.uci.length} plies`);
        const c = replay(fen, g.uci);
        assert.equal(c.fen(), g.finalFen);
        if (g.method === "checkmate") assert.ok(c.isCheckmate() && c.turn() !== winner);
        else assert.equal(g.method, "resignation");
        assert.equal(g.clocksMs.length, g.uci.length);
        assert.ok(g.clocksMs.every((ms) => ms > 0));
        assert.deepEqual(playGame({ fen, outcome: { winner }, seed: `t:${key}:${winner}`, initialSeconds: 300, incrementSeconds: 3 }).uci, g.uci);
      }
    }
  });

  it("a draw is a real threefold repetition after at least 20 plies (it scores; plan §8.1)", () => {
    const g = playGame({ fen: CATALOGUE.kasparov.fen, outcome: { draw: true }, seed: "t:draw", minPly: 24, initialSeconds: 300, incrementSeconds: 3 });
    assert.equal(g.method, "threefold");
    assert.equal(g.winner, null);
    assert.ok(g.uci.length >= 24);
    assert.ok(replay(CATALOGUE.kasparov.fen, g.uci).isThreefoldRepetition());
  });

  it("live checkpoints: the first plies of a game that has not ended", () => {
    const o = playOpening(CATALOGUE.opera.fen, 9, "t:live");
    assert.equal(o.uci.length, 9);
    const c = replay(CATALOGUE.opera.fen, o.uci);
    assert.equal(c.fen(), o.finalFen);
    assert.ok(!c.isGameOver());
  });

  it("clocks: increment added after each move, never below a second", () => {
    let i = 0;
    const c = clocksFor(4, "w", 300, 3, () => [0.5, 0.1, 0.9, 0][i++ % 4]!);
    assert.deepEqual(c.clocksMs, [300_000 - 4000 + 3000, 300_000 - 1600 + 3000, 299_000 - 6400 + 3000, 301_400 - 1000 + 3000]);
    assert.equal(c.whiteTimeMs, c.clocksMs[2]);
    assert.equal(c.blackTimeMs, c.clocksMs[3]);
    const low = clocksFor(3, "w", 1, 0, () => 1);
    assert.ok(low.clocksMs.every((ms) => ms >= 1000 || ms === 0));
  });
});

describe("P12 dev seed: admin rows", () => {
  it("20 audit rows across the six activity kinds, unique request ids, strict PII rules", () => {
    assert.equal(P12_DEV_AUDIT.length, 20);
    assert.deepEqual([...new Set(P12_DEV_AUDIT.map((a) => a.entry.category))].sort(), ["ACCOUNT", "BILLING", "CONTENT", "MODERATION", "SYSTEM", "TOURNAMENT"]);
    assert.equal(new Set(P12_DEV_AUDIT.map((a) => auditRequestId(a.n))).size, 20);
    for (const a of P12_DEV_AUDIT) {
      const { actor: _actor, ...entry } = a.entry;
      assert.doesNotThrow(() => checkAuditEntry({ ...entry, requestId: auditRequestId(a.n), targetId: "slug-or-ref" }, true), a.entry.action);
      assert.match(auditRequestId(a.n), /^seed-p12-\d{2}$/);
      if (a.slugKey) assert.ok(P12_DEV_TOURNAMENTS.some((s) => s.key === a.slugKey));
    }
  });

  it("3 OPEN reports (position, user, game) and 3 legends without portraits", () => {
    assert.deepEqual(P12_DEV_REPORTS.map((r) => r.targetType), ["POSITION", "USER", "GAME"]);
    for (const r of P12_DEV_REPORTS) assert.ok(NAMES.has(r.reporter) || r.reporter === MEMBER);
    assert.equal(P12_DEV_LEGENDS.length, 3);
    for (const l of P12_DEV_LEGENDS) {
      assert.ok(!("profilePhotoUrl" in l));
      assert.ok(l.shortDescription.length <= 500);
      assert.ok(["romantic", "classical", "soviet", "modern"].includes(l.eraKey));
    }
  });
});
