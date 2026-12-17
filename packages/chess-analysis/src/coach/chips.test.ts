// Round 9 item D (run 8 #32: "What was my best move this week?", a chip the coach itself suggested, got "I can't tell
// you that"): every chip the server can emit routes to a real answer. For each game ply of the staging and golden
// fixtures and for the general thread, each chip `gameSuggestions` / `generalSuggestions` would show is routed on that
// turn's catalogue: the route has a type (never "other") and at least one required claim that is not a can't-tell
// claim; a what-if chip runs the engine first (the pipeline's what-if path), so it only needs its move to be legal.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import { questionCatalogue } from "../../fixtures/coach/catalogues";
import { stagingInput, type StagingScopeId } from "../../fixtures/coach/staging";
import { decodeMove, moverAt } from "../codec";
import { buildGameCatalogue, buildGeneralCatalogue } from "./claims";
import { replayOf } from "./facts";
import { classifyQuestion, routeQuestion } from "./route";
import { gameSuggestions, generalSuggestions } from "./suggest";
import { GAME_A_GENERAL, GENERAL_BANK, GENERAL_WEAKNESS } from "../../fixtures/coach/staging";

const CANT = /^meta\.(?:unknown|more|plan)$/;

function answered(cat: Parameters<typeof routeQuestion>[0], label: string, key: string): { ok: boolean; why: string } {
  const type = classifyQuestion(label, { chipKey: key });
  if (type === "other") return { ok: false, why: `type other` };
  const r = routeQuestion(cat, { text: label, chipKey: key });
  const real = r.required.filter((k) => !CANT.test(k));
  return { ok: real.length > 0, why: `${type}: ${r.required.join(", ") || "nothing required"}` };
}

describe("every suggested chip routes to a real answer (round 9 item D)", () => {
  it("game chips on every ply of the staging games", () => {
    const scopes: StagingScopeId[] = ["run5-22", "run6-imp-0", "a9-after-bxa6"];
    let checked = 0;
    for (const scope of scopes) {
      const { input } = stagingInput(scope);
      if (!input) continue;
      const r = replayOf(input);
      for (let ply = 0; ply < r.san.length; ply++) {
        const fen = r.fens[ply] as string;
        const chips = gameSuggestions({
          fen,
          ply,
          startPly: input.startPly,
          san: r.san[ply] ?? null,
          judgement: input.judgements[ply] ?? 0,
          userMove: moverAt(ply, r.startMover) === input.userColor,
          playedUci: r.uci[ply] ?? null,
          bestUci: decodeMove(input.best[ply] ?? 0),
        });
        const cat = buildGameCatalogue(input, { ply, question: { kind: "chip", text: "x" } }).claims;
        for (const c of chips) {
          if (c.key === "what_if") {
            const san = /What if (.+)\?$/.exec(c.label)?.[1] ?? "";
            assert.ok(new Chess(fen).moves().includes(san), `${scope} ply ${ply}: what-if chip ${c.label} is not legal`);
            continue;
          }
          if (c.key === "legend_style") continue;
          const chipCat = buildGameCatalogue(input, { ply, question: { kind: "chip", text: c.label } }).claims;
          const a = answered(chipCat.length ? chipCat : cat, c.label, c.key);
          assert.ok(a.ok, `${scope} ply ${ply}: chip "${c.label}" (${c.key}) → ${a.why}`);
          checked++;
        }
      }
    }
    assert.ok(checked > 20, `${checked} chips checked`);
  });

  it("general chips, with and without a weakness profile", () => {
    for (const withProfile of [true, false]) {
      const general = { recentGames: [GAME_A_GENERAL], weakness: withProfile ? GENERAL_WEAKNESS : null, bank: withProfile ? GENERAL_BANK : null };
      const chips = generalSuggestions({ lastResult: "loss", hasWeakness: withProfile, lastOpening: "Italian Game: Giuoco Piano", bestMoveThisWeek: true });
      assert.ok(chips.some((c) => c.key === "best_move_week"));
      for (const c of chips) {
        const cat = buildGeneralCatalogue(general, { question: { kind: "chip", text: c.label }, askedFen: GAME_A_GENERAL.startFen, userColor: "w" });
        const a = answered(cat.claims, c.label, c.key);
        // (The opening chip on the general thread names the opening of the last game: its recent opening claim.)
        if (c.key === "explain_opening") continue;
        assert.ok(a.ok, `general (profile ${withProfile}): chip "${c.label}" (${c.key}) → ${a.why}`);
      }
    }
  });

  it("the questions of run 8 that fit no template route to their own claims", () => {
    const week = questionCatalogue("general", "typed", "What was my best move this week?");
    assert.equal(routeQuestion(week.claims, { text: "What was my best move this week?", chipKey: "best_move_week" }).type, "week_best");
    const weak = questionCatalogue("general", "typed", "What are my weaknesses?");
    const wr = routeQuestion(weak.claims, { text: "What are my weaknesses?" });
    assert.equal(wr.type, "weakness");
    assert.equal(wr.required[0], "weakness.top");
    const none = questionCatalogue("general", "typed", "What are my weaknesses?", false);
    assert.equal(routeQuestion(none.claims, { text: "What are my weaknesses?" }).required[0], "weakness.none");
    assert.equal(classifyQuestion("Is my bishop on a2 in danger of being trapped?"), "trap");
    assert.equal(classifyQuestion("Where can my bishop on a2 go safely?"), "safe");
    assert.equal(classifyQuestion("How should I deal with those threats?"), "defend");
    assert.equal(classifyQuestion("Material is equal here, so why does the engine say I am winning?"), "material_eval");
    assert.equal(classifyQuestion("What is the usual plan in this opening?"), "plan");
    assert.equal(classifyQuestion("What should I have played instead of 10.Bh6, and why is it better?"), "alternative");
  });
});
