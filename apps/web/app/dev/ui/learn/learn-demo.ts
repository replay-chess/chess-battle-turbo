// Shared helpers of the `/dev/ui/learn/*` demo routes (phase-08 plan §12.3 "Demo routes"): pure functions over the
// real catalogue rows the pages read, so a demo state differs from the real page only in the one thing it forces.
import type { PositionCard } from "@repo/contracts/http/catalog";
import type { LessonPayload } from "@repo/contracts/http/learn";

export const CATALOGUE_DEMO_STATES = ["default", "loading", "error", "empty", "upcoming"] as const;
export type CatalogueDemoState = (typeof CATALOGUE_DEMO_STATES)[number];

/**
 * The legend game states the demo route lights over P2's game demo (`features/game/demo`): the P2 design states a
 * practice game passes through (S3 `V3TryGame`), and the two variants the plan lists (`engine_failed` = P2's
 * `engine_error` variant, `other_tab` = P2's `other_tab` variant, both on a bot game).
 */
export const GAME_DEMO_STATES = [
  "study",
  "your_move",
  "their_move",
  "check",
  "promotion",
  "rejected",
  "over_checkmate_win",
  "over_resign_loss",
  "engine_failed",
  "other_tab",
] as const;
export type GameDemoState = (typeof GAME_DEMO_STATES)[number];

/** P2's design state and variant for a legend demo state. */
export function p2StateOf(state: GameDemoState): { state: Exclude<GameDemoState, "engine_failed" | "other_tab">; variant: "engine_error" | "other_tab" | null } {
  if (state === "engine_failed") return { state: "your_move", variant: "engine_error" };
  if (state === "other_tab") return { state: "your_move", variant: "other_tab" };
  return { state, variant: null };
}

/** The positions the game demo accepts: the practice set and Morphy's detail games (S3, S4). */
export const GAME_DEMO_SLUGS = [
  "kasparov-topalov-1999",
  "byrne-fischer-1956",
  "anderssen-kieseritzky-1851",
  "topalov-shirov-1998",
  "opera-game",
  "morphy-anderssen-1858-game-9",
  "paulsen-morphy-1857",
] as const;

type PositionsPage = { items: PositionCard[]; titles: Record<string, string> };

/** S1 `upcoming`: the second position of the set becomes available two minutes after `now` (the island hides it until then). */
export function upcomingPositions(page: PositionsPage, now: number): PositionsPage {
  const at = new Date(now + 120_000).toISOString();
  return { titles: page.titles, items: page.items.map((p, i) => (i === 1 ? { ...p, availableFrom: at } : p)) };
}

/** 20-character player names (testing X9 `stress=1`). */
export const STRESS_PLAYERS = { w: "Maximilian_Oberhaus2", b: "Alexandra_Kowalczyk9" } as const;

/**
 * S1 `stress=1`: every row's players are 20-character names and every title is cut at the 80-character limit of
 * the contract, so the longest rows the catalogue can hold are drawn.
 */
export function stressPositions(page: PositionsPage): PositionsPage {
  const items = page.items.map((p) => ({
    ...p,
    white: STRESS_PLAYERS.w,
    black: STRESS_PLAYERS.b,
    label: `${STRESS_PLAYERS.w} vs ${STRESS_PLAYERS.b}, ${p.event ?? "Casual game"} ${p.year ?? ""}`.trim().slice(0, 160),
  }));
  const titles = Object.fromEntries(
    items.map((p) => [p.slug, `${STRESS_PLAYERS.w} vs ${STRESS_PLAYERS.b}, ${p.event ?? "Casual game"} ${p.year ?? ""} · ${page.titles[p.slug] ?? ""}`.padEnd(80, "·").slice(0, 80)]),
  );
  return { items, titles };
}

export const LESSON_DEMO_STATES = ["narrating", "guess", "resume"] as const;
export type LessonDemoState = (typeof LESSON_DEMO_STATES)[number];

/** The ply the owner script leaves the Opera lesson at ("leave at move 12", plan §1.2 step 10). */
export const LESSON_RESUME_PLY = 22;

/**
 * The `lesson_progress` view the lesson page would hand the player for a demo state: none (a first visit), resumed one
 * ply before the payload's first checkpoint (the player resumes at the checkpoint in `guess`), or resumed at ply 22.
 */
export function lessonDemoProgress(
  state: LessonDemoState,
  payload: Pick<LessonPayload, "steps" | "contentVersion">,
): { status: "IN_PROGRESS"; lastPly: number; contentVersion: number; checkpoints: Record<string, never> } | null {
  if (state === "narrating") return null;
  const first = payload.steps.find((s) => s.checkpoint !== null);
  const lastPly = state === "guess" && first ? first.ply - 1 : LESSON_RESUME_PLY;
  return { status: "IN_PROGRESS", lastPly, contentVersion: payload.contentVersion, checkpoints: {} };
}
