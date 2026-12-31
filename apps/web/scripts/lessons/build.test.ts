// J7 lesson build (phase-08 plan 8.6, 12.1): runs over EVERY content/lessons/*.json (each must build with no issue),
// then the Opera Game specifics (15 steps, plies 19–33, checkpoints 25/31/33, brilliant on 31, duration 240 s) and the
// refusals (a checkpoint on the opponent's ply, an illegal alsoAccept, a SAN in the prose that is not a move, a missing
// [Source], headers that do not match, an unconfirmed theme). An unchanged lesson diffs to nothing (contentVersion kept).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildLesson, countClaimIssues, defaultDurationSec, forcedClaimIssues, lessonDiff, pinClaimIssues, pinnedSquares, publishGate, readLessonFiles, sanLegal, sanTokens } from "./build";

const files = readLessonFiles();
const opera = files.find((f) => f.file === "morphy-opera-game.json")!;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe("every lesson file", () => {
  it("there is at least one lesson, and every one builds with no issue and a [Source]", () => {
    assert.ok(files.length >= 1);
    for (const f of files) {
      const b = buildLesson(f.raw, f.pgn);
      assert.deepEqual(b.issues, [], f.file);
      assert.match(f.pgn ?? "", /^\[Source "[^"]+"\]/m, f.file);
      for (const s of b.steps.filter((x) => x.checkpoint)) {
        assert.equal(s.ply % 2 === 1 ? "w" : "b", b.columns!.legendColor, `${f.file}: checkpoint ${s.ply} on the legend's side`);
      }
    }
  });
});

describe("the Opera Game", () => {
  const b = buildLesson(opera.raw, opera.pgn);
  it("has 15 computed steps, plies 19–33, ending in mate", () => {
    assert.equal(b.steps.length, 15);
    assert.deepEqual([b.steps[0]!.ply, b.steps.at(-1)!.ply], [19, 33]);
    assert.equal(b.steps[0]!.san, "Nxb5");
    assert.equal(b.steps.at(-1)!.fenAfter, "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17");
  });
  it("checkpoints 25, 31, 33 = Rxd7, Qb8+, Rd8#, brilliant on 31, with the design's prompts", () => {
    const cps = b.steps.filter((s) => s.checkpoint);
    assert.deepEqual(cps.map((s) => [s.ply, s.san, s.badge]), [[25, "Rxd7", "best"], [31, "Qb8+", "brilliant"], [33, "Rd8#", "best"]]);
    assert.equal(cps[0]!.prompt, "Your turn. Black defends d7 four times. What did Morphy play?");
    assert.equal(cps.every((s) => s.narration === null), true);
    assert.equal(b.steps.filter((s) => !s.checkpoint).every((s) => s.narration !== null), true);
  });
  it("metadata: legend order 2, path order 1, play it out from ply 18 on opera-game, 240 s, themes confirmed (fork is not)", () => {
    const c = b.columns!;
    assert.deepEqual([c.legendOrder, c.pathOrder, c.playItOutPly, b.refs.positionSlug, b.refs.legendSlug], [2, 1, 18, "opera-game", "paul-morphy"]);
    assert.equal(c.durationSec, 240);
    assert.equal(defaultDurationSec(15, 3), 240);
    assert.deepEqual(c.themes, ["sacrifice", "pin", "mate"]);
    assert.equal(b.confirmedThemes.includes("fork"), false);
  });
  it("an unchanged lesson diffs to nothing, a changed narration to steps", () => {
    const stored = { ...b.columns!, legendId: 1n, chessPositionId: 2n } as Record<string, unknown> & { legendId: bigint; chessPositionId: bigint };
    assert.deepEqual(lessonDiff({ columns: b.columns!, steps: b.steps, legendId: 1n, chessPositionId: 2n }, stored, b.steps.map((s) => ({ ...s }))), []);
    const edited = b.steps.map((s) => (s.ply === 19 ? { ...s, narration: "x" } : { ...s }));
    assert.deepEqual(lessonDiff({ columns: b.columns!, steps: b.steps, legendId: 1n, chessPositionId: 2n }, stored, edited), ["steps"]);
    assert.deepEqual(lessonDiff({ columns: b.columns!, steps: b.steps, legendId: 1n, chessPositionId: 2n }, null, []), ["(new lesson)"]);
  });
});

describe("refusals", () => {
  const raw = opera.raw as Record<string, unknown> & { checkpoints: Record<string, unknown>[]; narration: Record<string, string> };
  it("a checkpoint on the opponent's ply", () => {
    const r = clone(raw);
    r.checkpoints[0]!.ply = 26;
    assert.ok(buildLesson(r, opera.pgn).issues.includes("checkpoint ply 26 is not a move by w"));
  });
  it("an illegal alsoAccept and the legend's own move as alsoAccept", () => {
    const r = clone(raw);
    r.checkpoints[0]!.alsoAccept = ["a1a8", "d1d7"];
    const issues = buildLesson(r, opera.pgn).issues;
    assert.ok(issues.includes("alsoAccept a1a8 is not legal at ply 25"));
    assert.ok(issues.includes("alsoAccept d1d7 is the legend's own move at ply 25"));
  });
  it("a SAN in the prose that is not a legal move there; squares are not moves", () => {
    const r = clone(raw);
    r.narration["19"] = "Morphy plays Qh5 here.";
    assert.ok(buildLesson(r, opera.pgn).issues.some((i) => i.startsWith('narration 19: "Qh5"')));
    assert.deepEqual(sanTokens("Black has guarded d7 twice. Rxd7, then Qb8+!! and 17.Rd8# or 5…exd4."), ["Rxd7", "Qb8+", "Rd8#", "exd4"]);
    assert.deepEqual(sanTokens("1.e4 takes the centre; then 6.cxd4 and O-O."), ["cxd4", "O-O", "e4"]);
    assert.equal(sanLegal("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "Nf3"), true);
  });
  it("a score without [Source], headers that do not match, a missing score", () => {
    const noSource = opera.pgn!.replace(/^\[Source .*\n/m, "");
    assert.ok(buildLesson(raw, noSource).issues.includes("the score has no [Source] header"));
    const r = clone(raw);
    r.blackName = "Somebody Else";
    assert.ok(buildLesson(r, opera.pgn).issues.some((i) => i.startsWith("[Black ")));
    assert.deepEqual(buildLesson(raw, null).issues, ["no score at content/lessons/sources/morphy-opera-game.pgn"]);
  });
  it("an unconfirmed theme and an out-of-range lesson", () => {
    const r = clone(raw);
    r.themes = ["fork"];
    assert.ok(buildLesson(r, opera.pgn).issues.includes('theme "fork" is not confirmed by tagThemes() on any checkpoint'));
    const s = clone(raw);
    s.endPly = 40;
    assert.match(buildLesson(s, opera.pgn).issues[0]!, /endPly \(40\) ≤ plies \(33\)/);
  });
  it("an opening mention must be an openings.name", () => {
    const r = clone(raw);
    r.mentions = ["Philidor Defense"];
    r.story = `${String(r.story)} It began as a Philidor Defense.`;
    assert.deepEqual(buildLesson(r, opera.pgn, { knownOpeningNames: new Set(["Philidor Defense"]) }).issues, []);
    assert.ok(buildLesson(r, opera.pgn, { knownOpeningNames: new Set() }).issues.includes('"Philidor Defense" is not an openings.name'));
  });
});

describe("--publish gate", () => {
  it("asks the deployed web when --health-url is given, whatever the host", () => {
    assert.equal(publishGate("https://dev.example.test/api/health", "ep-x.us-east-1.aws.neon.tech"), "health");
    assert.equal(publishGate("http://localhost:3805/api/health", "127.0.0.1"), "health");
  });
  it("a loopback database (CI, stage A) publishes without --health-url", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]", "LOCALHOST"]) assert.equal(publishGate(undefined, host), "loopback");
  });
  it("any other host without --health-url is refused", () => {
    for (const host of ["ep-x.us-east-1.aws.neon.tech", "db.internal", "10.0.0.5", "127.0.0.2"]) {
      assert.throws(() => publishGate(undefined, host), /needs --health-url/);
    }
  });
});

// fix-r6 (staging 6065f6db m9: "Black has guarded d7 twice" where d7 is defended four times): counting claims in the
// prose are checked against the position they describe, and every published lesson passes.
describe("counting claims", () => {
  // After 12…Rd8 of the Opera Game (ply 24): d7 is defended by Ke8, Qe7, Nf6 and Rd8, attacked by Bb5 and Rd1.
  const AFTER_24 = "3rkb1r/p2nqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 3 13";
  it("flags a wrong count, passes the right one", () => {
    assert.equal(countClaimIssues("Your turn. Black has guarded d7 twice. What did Morphy play?", AFTER_24).length, 1);
    assert.match(countClaimIssues("Black has guarded d7 twice.", AFTER_24)[0]!, /4 time\(s\)/);
    assert.deepEqual(countClaimIssues("Your turn. Black defends d7 four times. What did Morphy play?", AFTER_24), []);
    assert.deepEqual(countClaimIssues("White attacks d7 twice.", AFTER_24), []);
    assert.equal(countClaimIssues("d7 is attacked three times.", AFTER_24).length, 1);
    assert.equal(countClaimIssues("Black guards d7 a second time.", AFTER_24).length, 1);
    assert.deepEqual(countClaimIssues("Black guards d7 a fourth time.", AFTER_24), []);
  });
  it("'only the <piece>' and 'only one piece' name the one guard", () => {
    // After 15…Nxd7 (ply 30): d8 is guarded by Black's king only (the knight on d7 does not reach it), by White's Bg5.
    const AFTER_30 = "4k2r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 0 16";
    assert.equal(countClaimIssues("Now only the knight guards d8.", AFTER_30).length, 1);
    assert.deepEqual(countClaimIssues("Only one black piece guards d8.", AFTER_30), []);
    assert.deepEqual(countClaimIssues("Only the king guards d8.", AFTER_30), []);
  });
  it("every lesson file's prose agrees with its positions", () => {
    for (const f of files) {
      const built = buildLesson(f.raw, f.pgn);
      assert.deepEqual(built.issues.filter((i) => /time\(s\)/.test(i)), [], f.file);
    }
  });
});

// fix-r7 (staging run 9: the deployed Opera text still said "Black guards d7 a second time", "the knight has to
// recapture" with Ke7, Kd8 and Qxd7 legal, and "Now only the knight guards d8"; the correctText said "d8 is no longer
// guarded" while Black's king guarded it): forcing words, pins, zero guards and the wider "only …" forms.
describe("fix-r7 claims", () => {
  const AFTER_24 = "3rkb1r/p2nqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 3 13";
  const AFTER_28 = "4kb1r/p2r1ppp/4qn2/1B2p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 2 15"; // 14…Qe6
  const AFTER_29 = "4kb1r/p2B1ppp/4qn2/4p1B1/4P3/1Q6/PPP2PPP/2KR4 b k - 0 15"; // 15.Bxd7+: Ke7, Kd8, Qxd7, Nxd7
  const AFTER_31 = "1Q2kb1r/p2n1ppp/4q3/4p1B1/4P3/8/PPP2PPP/2KR4 b k - 1 16"; // 16.Qb8+: Nxb8 only
  const AFTER_32 = "1n2kb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2KR4 w k - 0 17";
  it("'has to' / 'forced' / 'must' need exactly one legal move before or after the ply", () => {
    assert.equal(forcedClaimIssues("Bishop takes with check, and the knight has to recapture.", [AFTER_28, AFTER_29]).length, 1);
    assert.match(forcedClaimIssues("The knight has to recapture.", [AFTER_28, AFTER_29])[0]!, /47 \/ 4 legal moves/);
    assert.deepEqual(forcedClaimIssues("Forced. The knight takes the queen.", [AFTER_31, AFTER_32]), []);
    assert.deepEqual(forcedClaimIssues("A check that the knight must answer.", [AFTER_28, AFTER_31]), []);
    assert.equal(forcedClaimIssues("Black is forced to take.", [AFTER_29]).length, 1);
    assert.deepEqual(forcedClaimIssues("Black takes back with the knight, though Ke7, Kd8 and Qxd7 were also legal.", [AFTER_28, AFTER_29]), []);
  });
  it("'a second time', 'the second defender of', 'only the <piece> on <sq>', 'is guarded only by', 'no longer guarded'", () => {
    assert.equal(countClaimIssues("Black guards d7 a second time.", AFTER_24).length, 1);
    assert.equal(countClaimIssues("The rook defends d7 for a second time.", AFTER_24).length, 1);
    assert.equal(countClaimIssues("The rook is the second defender of d7.", AFTER_24).length, 1);
    assert.deepEqual(countClaimIssues("The rook is the fourth defender of d7.", AFTER_24), []);
    const AFTER_30 = "4k2r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 0 16";
    assert.equal(countClaimIssues("Now only the knight guards d8.", AFTER_30).length, 1);
    assert.equal(countClaimIssues("Only the black knight on d7 guards d8.", AFTER_30).length, 1);
    assert.deepEqual(countClaimIssues("Only the black king guards d8.", AFTER_30), []);
    assert.deepEqual(countClaimIssues("Only the king on e8 guards d8.", AFTER_30), []);
    assert.equal(countClaimIssues("d8 is guarded only by the knight.", AFTER_30).length, 1);
    assert.deepEqual(countClaimIssues("d8 is guarded only by the king.", AFTER_30), []);
    assert.equal(countClaimIssues("Correct, because d8 is no longer guarded: Rd8 is mate.", AFTER_32).length, 1);
    assert.equal(countClaimIssues("Nothing guards d8.", AFTER_32).length, 1);
  });
  it("pin claims: the named piece, or the piece the ply moved ('It is pinned'), must be pinned to its king", () => {
    const AFTER_22 = "r3kb1r/p2nqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/R3K2R w KQkq - 2 12"; // 11…Nbd7
    assert.deepEqual(pinnedSquares(AFTER_22), ["d7"]);
    assert.deepEqual(pinClaimIssues("Black blocks with the knight. It is pinned to the king.", AFTER_22, "d7"), []);
    assert.equal(pinClaimIssues("The knight on f6 is pinned.", AFTER_22, "d7").length, 1);
    assert.equal(pinClaimIssues("The white bishop is pinned.", AFTER_22, "d7").length, 1);
    assert.deepEqual(pinClaimIssues("A piece that blocks on d7 will be pinned.", AFTER_22, "d7"), [], "a future pin is not a claim about this position");
  });
  it("the Opera Game's prose passes every check, and its old lines fail them", () => {
    assert.deepEqual(buildLesson(opera.raw, opera.pgn).issues, []);
    const old = clone(opera.raw) as { narration: Record<string, string>; checkpoints: { ply: number; correctText: string }[] };
    old.narration["24"] = "Black guards d7 a second time.";
    old.narration["29"] = "Bishop takes with check, and the knight has to recapture.";
    old.narration["30"] = "Now only the knight guards d8.";
    old.checkpoints.find((c) => c.ply === 33)!.correctText = "Correct, because d8 is no longer guarded: Rd8 is mate.";
    const issues = buildLesson(old, opera.pgn).issues;
    for (const ply of ["narration 24", "narration 29", "narration 30", "correctText 33"]) {
      assert.ok(issues.some((i) => i.startsWith(ply)), `${ply} is flagged: ${issues.join(" | ")}`);
    }
  });
});
