// The socket scripts: contracts, chess, clocks, and a small client that plays each one by the rules of README section 6.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Chess } from "chess.js";
import type { Script, Step } from "../src/socket";
import { socketProblems } from "../src/writer";
import { find, get, indexOf, NAMES, none, readJson, type Answer, type Json, type Obj } from "./support/read";

const START = 1_798_137_000_000;
const SCRIPTS = NAMES.flatMap((n) => indexOf(n).sockets.map((s) => ({ scenario: n, entry: s, script: readJson<Script>(`${n}/${s.file}`) })));
const DEFAULT = SCRIPTS.filter((s) => s.scenario === "member-default").map((s) => s.script);

test("the stories asked for exist", () => {
  assert.deepEqual(DEFAULT.map((s) => s.name), ["friend-game-checkmate", "queue-match-found", "queue-no-opponent", "opponent-disconnects-returns", "opponent-abandons", "draw-offer", "rematch", "arena-pairing", "review-progress", "live-middlegame", "spectate"]);
  const events = (name: string) => DEFAULT.find((s) => s.name === name)?.steps.flatMap((s) => (s.do === "emit" ? [s.event] : [])) ?? [];
  assert.ok(events("friend-game-checkmate").includes("game:ended"));
  assert.ok(events("queue-match-found").includes("queue:matched"));
  assert.ok(events("queue-no-opponent").includes("queue:timeout"));
  assert.equal(events("opponent-disconnects-returns").filter((e) => e === "presence:update").length, 2);
  for (const e of ["draw:offered", "draw:declined"]) assert.ok(events("draw-offer").includes(e), e);
  assert.ok(events("rematch").includes("rematch:started"));
  for (const e of ["tournament:paired", "tournament:standings_delta", "game:result"]) assert.ok(events("arena-pairing").includes(e), e);
  for (const e of ["analysis:queued", "analysis:progress", "analysis:writing", "analysis:done"]) assert.ok(events("review-progress").includes(e), e);
});

test("every event, ack and command matches the socket contracts", () => {
  none(SCRIPTS.flatMap(({ scenario, script }) => socketProblems(script).map((p) => `${scenario}/${script.name}: ${p}`)), "problems");
});

test("times never go back, and each delay is the distance to the step before", () => {
  const problems: string[] = [];
  for (const { script } of SCRIPTS) {
    let before = 0;
    script.steps.forEach((s, i) => {
      if (s.t < before) problems.push(`${script.name} step ${i}: t goes back`);
      if (s.do !== "wait" && s.afterMs !== s.t - before) problems.push(`${script.name} step ${i}: afterMs ${s.afterMs}, distance ${s.t - before}`);
      before = s.t;
    });
    assert.equal(script.hello.serverNow, START);
  }
  none(problems, "problems with times");
});

const equal = (want: Json, got: Json): boolean => JSON.stringify(want) === JSON.stringify(got);
/** README: the first step of which script does this command start? */
const starts = (scripts: readonly Script[], command: string, payload: Obj): Script | undefined =>
  scripts.find((s) => {
    const first = s.steps[0];
    return s.start === "command" && first?.do === "wait" && first.command === command && Object.entries(first.payload).every(([k, v]) => equal(v as Json, payload[k] as Json));
  });

test("a command starts exactly one script", () => {
  const firsts = DEFAULT.filter((s) => s.start === "command").map((s) => ({ s, first: s.steps[0] as Extract<Step, { do: "wait" }> }));
  for (const { s, first } of firsts) {
    assert.equal(first.do, "wait");
    assert.equal(starts(DEFAULT, first.command, first.payload as Obj)?.name, s.name);
    assert.equal(firsts.filter((o) => o.first.command === first.command && equal(o.first.payload as Json, first.payload as Json)).length, 1, s.name);
  }
});

test("playing a script gives one real game: moves, sequence, clocks, result, and the HTTP side", () => {
  const problems: string[] = [];
  let moves = 0;
  for (const script of DEFAULT) {
    const say = (i: number, text: string) => problems.push(`${script.name} step ${i}: ${text}`);
    let game: { ref: string; chess: Chess; ply: number; seq: number; me: string } | null = null;
    let asked: Extract<Step, { do: "wait" }> | null = null;
    script.steps.forEach((step, i) => {
      if (step.do === "wait") {
        asked = step;
        const p = step.payload as { ref?: string; ply?: number; uci?: string };
        if (step.command === "game:move" && game) {
          if (p.ply !== game.ply) say(i, `expects ply ${p.ply}, the game is at ${game.ply}`);
          if (game.chess.turn() !== game.me) say(i, "the member moves for the opponent");
        }
        return;
      }
      const v = step.payload as Obj;
      if (step.do === "ack") {
        if (v.ok !== true) say(i, "a refused command in a story");
        if (asked?.command === "game:join") {
          const s = v.state as Obj & { seq: number; startPly: number };
          const chess = new Chess(String(s.startFen));
          const played = String(s.moves).split(" ").filter(Boolean);
          for (const uci of played) chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] ?? "q" });
          if (chess.fen() !== s.fen) say(i, "the state has another position than its moves");
          game = { ref: String(s.ref), chess, ply: s.startPly + played.length, seq: s.seq, me: String(v.color) };
          // The same state over HTTP, and the finished game where the story ends one.
          const http = get("member-default", `/api/games/${game.ref}`).snapshot as Obj;
          for (const key of ["ref", "startFen", "moves", "fen", "header", "tc", "rated", "mode"]) if (!equal(http[key] as Json, s[key] as Json)) say(i, `GET /api/games has another ${key}`);
        }
        return;
      }
      if (!game || (v.ref !== undefined && v.ref !== game.ref)) return;
      if (typeof v.seq === "number") {
        if (v.seq !== game.seq + 1) say(i, `seq ${v.seq} after ${game.seq}`);
        game.seq = v.seq;
      }
      if (step.event === "move:applied") {
        moves++;
        const uci = String(v.uci);
        if (v.by !== game.chess.turn()) say(i, `${String(v.by)} moves, ${game.chess.turn()} is to move`);
        const m = game.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] ?? "q" });
        if (m.san !== v.san) say(i, `${String(v.san)} is ${m.san}`);
        game.ply++;
        if (v.ply !== game.ply) say(i, `ply ${String(v.ply)}, expected ${game.ply}`);
        if (Boolean(v.check) !== game.chess.inCheck()) say(i, "check flag");
        const clocks = v.clocks as { w: number; b: number };
        if (clocks.w <= 0 || clocks.b <= 0) say(i, "a clock is empty");
      }
      if (step.event === "game:ended") {
        if (v.finalFen !== game.chess.fen()) say(i, "finalFen is not the position on the board");
        if (v.method === "checkmate" && !game.chess.isCheckmate()) say(i, "no mate on the board");
        if (v.method === "checkmate" && v.winner === game.chess.turn()) say(i, "the mated side wins");
        const review = get("member-default", `/api/review/${game.ref}`);
        const result = v.winner === "w" ? "1-0" : v.winner === "b" ? "0-1" : "1/2-1/2";
        if ((review.game as Obj).result !== result) say(i, `the review says ${String((review.game as Obj).result)}, the game ${result}`);
        if (!equal(review.you as Json, game.me as Json)) say(i, "the review shows the other side");
      }
    });
  }
  none(problems, "problems in stories");
  assert.ok(moves > 80, `only ${moves} moves`);
});

test("progress deltas put together are the finished review", () => {
  const all = SCRIPTS.flatMap(({ script }) => (script.steps.some((s) => s.do === "emit" && s.event === "analysis:progress") ? [script] : []));
  assert.ok(all.length >= 2);
  for (const script of all) {
    const frames = script.steps.flatMap((s) => (s.do === "emit" && s.event === "analysis:progress" ? [s.payload as { gameRef: string; from: number; gradedPlies: number; totalPlies: number; evals: number[]; best: string; j: string }] : []));
    let at = 0;
    for (const f of frames) {
      assert.equal(f.from, at, script.name);
      assert.ok(f.gradedPlies - f.from <= 8);
      at = f.gradedPlies;
    }
    assert.equal(at, frames[0]?.totalPlies);
    const evals = frames.flatMap((f) => f.evals);
    assert.equal(evals.length, at + 1);
    const review = get("member-default", `/api/review/${frames[0]?.gameRef}`).analysis as { evals: number[]; j: string; gradedPlies: number };
    // The review of the running game holds the beginning; the friend game's is finished.
    assert.deepEqual(evals.slice(0, review.evals.length), review.evals, script.name);
    assert.equal(frames.map((f) => f.j).join("").slice(0, review.j.length), review.j);
  }
});

test("every script opens a screen that has its data", () => {
  for (const { script, scenario } of SCRIPTS) {
    const [, area, id] = script.open.split("/");
    const path = area === "game" ? `/api/games/${id}` : area === "review" ? `/api/review/${id}` : area === "tournaments" ? `/api/tournaments/${id}` : "/api/play/hub";
    const found = find(scenario, { method: "GET", path });
    assert.ok(found && readJson<Answer>(found.file).status === 200, `${script.name}: ${path}`);
  }
});
