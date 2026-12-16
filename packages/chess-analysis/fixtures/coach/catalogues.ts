// The turn's catalogue of a corpus question, as the ask pipeline builds it (typed what-if read by code, the engine's
// line from the fixture): shared by the coverage, composer and route tests.
import { buildGameCatalogue, buildGeneralCatalogue, catalogueWhatIf, type Catalogue } from "../../src/coach/claims";
import { typedWhatIf } from "../../src/coach/whatif";
import { GAME_A_GENERAL, GENERAL_BANK, GENERAL_WEAKNESS, stagingInput, stagingScope, WHATIF_ENGINE, type StagingScopeId } from "./staging";

/** The turn's catalogue as the ask pipeline builds it (typed what-if read by code, the engine's line from the fixture). */
export function questionCatalogue(scope: StagingScopeId, kind: "typed" | "explain", question: string, withProfile = true): Catalogue {
  const { input, ply } = stagingInput(scope);
  const typed = kind === "typed" ? typedWhatIf(question, stagingScope(scope)) : ({ kind: "none" } as const);
  const engine = typed.kind === "legal" ? WHATIF_ENGINE[`${scope} ${typed.uci}`] : undefined;
  const whatIf = catalogueWhatIf(typed, engine ?? null);
  if (input) return buildGameCatalogue(input, { ply, question: { kind, text: question }, whatIf });
  const general = { recentGames: [GAME_A_GENERAL], weakness: withProfile ? GENERAL_WEAKNESS : null, bank: withProfile ? GENERAL_BANK : null };
  return buildGeneralCatalogue(general, { question: { kind, text: question }, askedFen: GAME_A_GENERAL.startFen, userColor: "w", whatIf });
}

