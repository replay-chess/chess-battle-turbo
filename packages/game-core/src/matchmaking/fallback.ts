// Bot fallback after a queue timeout, and the hub's strength steps (phase-09 plan 8.11). The fallback offers a bot at
// the hub step nearest the player's pool rating (ties → the lower step), in the colour the player asked for (random
// resolved by the caller's random source), from the same start (the legend position of the day, or the standard
// start), on the same preset. Every step is a row of P2's ladder (`bot/strength.ts`, 400…2200 by 200).

import type { TcPreset } from "../rules/timeClass";
import type { ColorPref, Side } from "./types";

export const HUB_BOT_STEPS = [400, 800, 1200, 1600, 2000] as const;
export type HubBotStep = (typeof HUB_BOT_STEPS)[number];

/** The hub step nearest `rating`; a tie goes to the lower step. */
export function nearestLadderStep(rating: number): HubBotStep {
  let best: HubBotStep = HUB_BOT_STEPS[0];
  for (const step of HUB_BOT_STEPS) {
    if (Math.abs(step - rating) < Math.abs(best - rating)) best = step;
  }
  return best;
}

/** Design `strCap`, without the rating clause. */
export const STRENGTH_CAPTIONS: Readonly<Record<HubBotStep, string>> = Object.freeze({
  400: "Learning the moves. Leaves pieces hanging.",
  800: "Knows the basics, misses two-move tactics.",
  1200: "Knows tactics, slips under pressure.",
  1600: "Solid club player. Punishes loose pieces.",
  2000: "Strong. Plays near engine level in sharp positions.",
});

/** Within this many points of the player's rating the caption adds "Close to your rating." */
export const CLOSE_TO_RATING = 200;

/** The caption of the step nearest `elo`, plus "Close to your rating." when |elo − rating| ≤ 200. */
export function strengthCaption(elo: number, rating: number | null): string {
  const base = STRENGTH_CAPTIONS[nearestLadderStep(elo)];
  return rating !== null && Math.abs(elo - rating) <= CLOSE_TO_RATING ? `${base} Close to your rating.` : base;
}

/** Bot personas (only 1200 is designed; the others are drafts for the owner, D18). */
export const BOT_PERSONAS: Readonly<Record<HubBotStep, { title: string; quote: string }>> = Object.freeze({
  400: { title: "New bot", quote: "“I'm still learning how the knight moves.”" },
  800: { title: "Casual bot", quote: "“I like simple plans. Watch your loose pieces.”" },
  1200: { title: "Club bot", quote: "“I know my tactics. I get nervous when you attack.”" },
  1600: { title: "Strong club bot", quote: "“Leave a piece hanging and I'll take it.”" },
  2000: { title: "Expert bot", quote: "“Bring your best preparation.”" },
});

/** "Club bot · “I know my tactics. I get nervous when you attack.”" */
export function personaLine(step: HubBotStep): string {
  const p = BOT_PERSONAS[step];
  return `${p.title} · ${p.quote}`;
}

export interface FallbackBot {
  botElo: HubBotStep;
  color: Side;
  preset: TcPreset;
  /** The legend position of the day (by slug), or the standard start. */
  start: { kind: "initial" } | { kind: "legend"; slug: string };
}

/** The bot game offered after a timeout. `random()` in [0, 1) resolves a `random` colour preference. */
export function fallbackBot(input: {
  rating: number;
  color: ColorPref;
  preset: TcPreset;
  legendSlug: string | null;
  random: () => number;
}): FallbackBot {
  const color: Side = input.color === "random" ? (input.random() < 0.5 ? "w" : "b") : input.color;
  return {
    botElo: nearestLadderStep(input.rating),
    color,
    preset: input.preset,
    start: input.legendSlug ? { kind: "legend", slug: input.legendSlug } : { kind: "initial" },
  };
}
