// A library game graded with the server's own library from the stored engine arrays.
import { existsSync, readFileSync } from "node:fs";
import { gradeAnalysis, type AnalysisResult } from "@repo/chess-analysis/analysis";
import type { Color } from "@repo/chess-analysis/codec";
import { compareWithLegend, type ComparisonFacts } from "@repo/chess-analysis/legend/compare";
import { legendLineFrom, type LegendResult } from "@repo/chess-analysis/legend/slice";
import { evalFor } from "@repo/chess-analysis/codec";
import { winPct } from "@repo/chess-analysis/winpct";
import { LEGEND_PGN } from "./classics";
import type { LibGame } from "./library";
import { isBook } from "./openings";
import { must } from "./util";

type Raw = { evals: number[]; second: number[]; best: number[]; lines: Record<string, { pv: string[]; accept: string[] }> };
const FILE = new URL("../data/analysis.json", import.meta.url);
const RAW = (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}) as Record<string, Raw>;

export type Graded = { raw: Raw; result: AnalysisResult; content: NonNullable<AnalysisResult["reviews"]["w"]>; facts: ComparisonFacts | null; legendLine: { san: string[]; uci: string[]; totalMoves: number } | null };

const memo = new Map<string, Graded>();

const round1 = (x: number) => Math.round(x * 10) / 10;
const evalWin = (value: number, side: Color) => winPct(evalFor(value, side));

export function graded(g: LibGame): Graded {
  const hit = memo.get(g.key);
  if (hit) return hit;
  const raw = must(RAW[g.pool.id], `analysis of ${g.pool.id} (run the analyse script)`);
  let facts: ComparisonFacts | null = null;
  let legendLine: Graded["legendLine"] = null;
  if (g.legend) {
    const pgn = must(LEGEND_PGN[g.legend.slug]);
    const line = must(legendLineFrom(pgn, g.pool.startFen), `legend line ${g.legend.slug}`);
    legendLine = line;
    const legendResult: LegendResult = pgn.trim().endsWith("1-0") ? "white_won" : pgn.trim().endsWith("0-1") ? "black_won" : "draw";
    facts = compareWithLegend({
      startFen: g.pool.startFen,
      startPly: g.pool.startPly,
      moves: g.pool.moves,
      member: g.you,
      legendUci: line.uci,
      historicalName: g.you === "w" ? g.legend.whiteShort : g.legend.blackShort,
      legendResult,
      legendTotalMoves: line.totalMoves,
    });
    // The worker fills this from the two evals after the split; only the played side has one here.
    if (facts.divergencePly !== null && facts.divergenceBy === "user" && !facts.evalAtDivergence) {
      const at = facts.divergencePly;
      facts = { ...facts, evalAtDivergence: { userWin: round1(evalWin(raw.evals[at + 1] as number, g.you)), legendWin: round1(evalWin(raw.evals[at] as number, g.you)) } };
    }
  }
  const result = gradeAnalysis({
    startFen: g.pool.startFen,
    startPly: g.pool.startPly,
    moves: g.pool.moves,
    evals: raw.evals,
    second: raw.second,
    best: raw.best,
    lines: Object.fromEntries(Object.entries(raw.lines).map(([k, v]) => [Number(k), v])),
    isBook,
    members: [
      {
        side: g.you,
        result: g.result,
        ...(facts ? { legend: { facts, year: g.legend?.year ?? null } } : {}),
      },
    ],
  });
  const out: Graded = { raw, result, content: must(result.reviews[g.you]), facts, legendLine };
  memo.set(g.key, out);
  return out;
}
