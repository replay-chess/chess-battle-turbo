// The v3 landing's fixed content (phase-11 plan S1 "Content"; boards V3Landing, V3iPhoneLanding, V3iPadLanding). A
// curated static example, never a live query (pub §2.1). Pure data: server components and the dev demo read it.

/** The hero position: move 19 of the example game, White to move, Black's bishop on f5 undefended. */
export const HERO_FEN = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";
export const HERO_BOARD_LABEL = "Your game against pawnstorm22, move 19. White to move; Black's bishop on f5 is undefended.";

export const HERO = {
  eyebrow: "Chess coaching from your own games",
  h1Top: "Stop Repeating",
  h1Bottom: "The Same Mistakes",
  lead: "ReplayChess analyses every game you play on Chess.com, finds the mistakes you keep making, and turns them into puzzles you solve until they stick.",
  leadPhone: "Your Chess.com games, analysed. Your recurring mistakes, turned into daily puzzles.",
  gameLabel: "Your game · vs pawnstorm22 · Rapid",
  moveLabel: "Move 19 · White to move",
  question: "What did you miss here?",
  questionPhone: "What did you miss on move 19?",
  phoneMeta: "Your game · White to move",
  tabletLabel: "Your game · move 19",
  explain: "The coach asks before it explains, then saves it as a puzzle.",
  tabletExplain: "Black's bishop on f5 has no defender. The coach asks before it explains, then saves the mistake as a puzzle.",
} as const;

export type LandingStep = { n: string; title: string; body: string; bodyShort: string };

/** "How it works" (desktop texts; the iPad board shortens them). */
export const STEPS: readonly LandingStep[] = [
  {
    n: "01",
    title: "Link Chess.com",
    body: "Connect your account once. New games import and get analysed on their own.",
    bodyShort: "Your games import and get analysed on their own.",
  },
  {
    n: "02",
    title: "Learn From Every Game",
    body: "The coach finds the two or three moments that decided each game and explains them in plain words.",
    bodyShort: "The moments that decided it, in plain words.",
  },
  {
    n: "03",
    title: "See Your Patterns",
    body: "Your Weakness Profile shows the mistakes you make again and again, from loose pieces to rushed endgames.",
    bodyShort: "The mistakes you make again and again.",
  },
  {
    n: "04",
    title: "Solve Your Own Puzzles",
    body: "Every mistake becomes a puzzle, brought back on a schedule until you get it right without thinking.",
    bodyShort: "Built from your mistakes, a few minutes a day.",
  },
];

export const COACH = {
  label: "Learn from your mistakes",
  h2: "Every sentence is checked against the board before you read it.",
  body: "Every review is built from your own games. The coach finds the moments that decided each one, asks what you would play, then explains, and files the mistake for your next puzzle set.",
  moment: "Moment 1 of 3 · move 19",
} as const;

/**
 * The price section's lead. The board says "an unlimited coach"; the coach has a fair-use cap (plan S1 copy notes,
 * D22), so the landing never calls it unlimited.
 */
export const PRICE_LEAD =
  "Game analysis, your Weakness Profile, puzzles from your mistakes and a coach for any move. One plan, one free trial per person; a card is needed at checkout.";
