// The turn's catalogue of a corpus question, as the ask pipeline builds it (typed what-if read by code, the engine's
// line from the fixture): shared by the coverage, composer and route tests.
import { buildGameCatalogue, buildGeneralCatalogue, catalogueWhatIf, type Catalogue } from "../../src/coach/claims";
import { typedWhatIf } from "../../src/coach/whatif";
import { replayOf } from "../../src/coach/facts";
import { answerPly } from "../../src/coach/route";
import { GAME_A_GENERAL, GENERAL_BANK, GENERAL_WEAKNESS, stagingInput, stagingScope, WHATIF_ENGINE, type StagingScopeId } from "./staging";

/** The turn's catalogue as the ask pipeline builds it (typed what-if read by code, the engine's line from the fixture). */
export function questionCatalogue(scope: StagingScopeId, kind: "typed" | "explain", question: string, withProfile = true): Catalogue {
  const { input } = stagingInput(scope);
  const ply = questionPly(scope, question);
  const boardPly = stagingInput(scope).ply;
  const typed = kind === "typed" ? typedWhatIf(question, stagingScope(scope)) : ({ kind: "none" } as const);
  const engine = typed.kind === "legal" ? WHATIF_ENGINE[`${scope} ${typed.uci}`] : undefined;
  const whatIf = catalogueWhatIf(typed, engine ?? null);
  if (input) return buildGameCatalogue(input, { ply, question: { kind, text: question }, whatIf, boardPly });
  const general = { recentGames: [GAME_A_GENERAL], weakness: withProfile ? GENERAL_WEAKNESS : null, bank: withProfile ? GENERAL_BANK : null };
  return buildGeneralCatalogue(general, { question: { kind, text: question }, askedFen: GAME_A_GENERAL.startFen, userColor: "w", whatIf });
}


/** The ply the answer is about (round 8: a question naming a move elsewhere in the game moves there, as the pipeline). */
export function questionPly(scope: StagingScopeId, question: string): number {
  const { input, ply } = stagingInput(scope);
  return input ? answerPly(replayOf(input).san, input.startPly, question, ply) : ply;
}
