// What the stores get: sizes, order, words. The source is docs/native/store/screenshots.md; README.md lists the three
// places where this file differs from it and why.

export type Appearance = "light" | "dark";
export type PlatformId = "ios" | "android";
export type Frame = "phone" | "tablet" | "none";

export interface Device {
  id: string;
  /** Pixels of the raw screenshot, which are also the pixels of the finished picture. */
  width: number;
  height: number;
  /** Points or dp across the screen; pixels per point is width / points. */
  points: number;
  /** Radius of the display corner in points; `none` draws a plain card with this radius. */
  corner: number;
  frame: Frame;
  /** "store" is the designed picture, "raw" the app's screen alone (Google's rule for tablets). */
  layout: "store" | "raw";
  shots: number[];
  /** Upper limit of one file in bytes. Google publishes 8 MB; Apple publishes none, so 10 MB is our own ceiling. */
  maxBytes: number;
  what: string;
}

const ALL = [1, 2, 3, 4, 5, 6, 7, 8];
const NO_OPENING = [1, 2, 3, 4, 5, 6, 7];
const MB = 1024 * 1024;

export const DEVICES: Record<PlatformId, Device[]> = {
  ios: [
    { id: "iphone-large", width: 1320, height: 2868, points: 440, corner: 62, frame: "phone", layout: "store", shots: ALL, maxBytes: 10 * MB, what: "iPhone 17 or 18 Pro Max" },
    { id: "iphone-medium", width: 1206, height: 2622, points: 402, corner: 62, frame: "phone", layout: "store", shots: ALL, maxBytes: 10 * MB, what: "iPhone 17 or 18 Pro (the size Apple requires)" },
    { id: "ipad-13", width: 2064, height: 2752, points: 1032, corner: 30, frame: "tablet", layout: "store", shots: NO_OPENING, maxBytes: 10 * MB, what: "iPad Pro 13-inch (M5), portrait" },
  ],
  android: [
    { id: "phone", width: 1080, height: 1920, points: 411, corner: 16, frame: "none", layout: "store", shots: ALL, maxBytes: 8 * MB, what: "emulator, wm size 1080x1920, wm density 420" },
    { id: "tablet-7", width: 1080, height: 1920, points: 600, corner: 0, frame: "none", layout: "raw", shots: NO_OPENING, maxBytes: 8 * MB, what: "emulator, wm size 1080x1920, wm density 288" },
    { id: "tablet-10", width: 2560, height: 1440, points: 1280, corner: 0, frame: "none", layout: "raw", shots: NO_OPENING, maxBytes: 8 * MB, what: "emulator, wm size 2560x1440, wm density 320, landscape" },
  ],
};

export interface Shot {
  n: number;
  id: string;
  caption: string;
  /** Line breaks for tall pictures (phones) and for the wide one (iPad). */
  tall: string[];
  wide: string[];
  /** The small line that says what needs a purchase (Apple 2.3.2). Null: works without an account. */
  note: string | null;
  /** Appearance of the app in the raw shot. */
  screen: Appearance;
  /** Ground of the finished picture. The eight pictures are one rank of a board: dark, light, dark, … */
  ground: Appearance;
  /** File art_<art>_<ground>.png. size, wideSize: width of the visible object as a share of the picture's width.
   *  foot: where it touches the ground, as a share of its visible height. stands: right end of that foot,
   *  as a share of its visible width; the foot stays on the straight part of the device's edge. */
  art: { id: string; size: number; wideSize: number; foot?: number; stands?: number };
  alt: string;
  /** Where the app has to be for the raw shot, with fixture scenario SCENARIO. */
  route: string;
}

const MEMBER = "Needs the Coaching membership";

/** From packages/native-fixtures: the game that is lost by 19.Qd2, and the live game that waits for a move. */
export const SCENARIO = "screenshots";
const GAME = "cmuiis3aktoq8d299j90i4r67";
const LIVE = "cmtbait8rmurmdru1jnnrkb5e";

export const SHOTS: Shot[] = [
  {
    n: 1, id: "review", caption: "Learn From Your Own Games", tall: ["Learn From", "Your Own", "Games"], wide: ["Learn From", "Your Own Games"],
    note: MEMBER, screen: "light", ground: "dark", art: { id: "store-knight", size: 0.24, wideSize: 0.16, stands: 0.97 },
    alt: "Review of a lost game with the accuracy of both players, a graph with one clear drop and a list of three key moments.",
    route: `/review/${GAME}`,
  },
  {
    n: 2, id: "moment", caption: "See the Moment It Turned", tall: ["See the", "Moment", "It Turned"], wide: ["See the Moment", "It Turned"],
    note: MEMBER, screen: "light", ground: "light", art: { id: "store-fall", size: 0.29, wideSize: 0.2, stands: 0.64 },
    alt: "Chessboard at the turning point of a game. The played move has a badge and an arrow shows the better move.",
    route: `/review/${GAME}?m=1`,
  },
  {
    n: 3, id: "coach", caption: "Ask the Coach Why", tall: ["Ask the", "Coach", "Why"], wide: ["Ask the Coach", "Why"],
    note: MEMBER, screen: "dark", ground: "dark", art: { id: "store-coach", size: 0.375, wideSize: 0.28, stands: 0.46 },
    alt: "Conversation with the coach. The player asks why a queen move was a miss and gets a short answer in plain words.",
    route: `/review/${GAME}/coach`,
  },
  {
    n: 4, id: "bank", caption: "Turn Mistakes Into Puzzles", tall: ["Turn Mistakes", "Into", "Puzzles"], wide: ["Turn Mistakes", "Into Puzzles"],
    note: MEMBER, screen: "light", ground: "light", art: { id: "store-bank", size: 0.29, wideSize: 0.2 },
    alt: "Mistake Bank with four puzzles due today, each with a small board from the player's own games.",
    route: "/train/bank",
  },
  {
    n: 5, id: "weakness", caption: "Find the Pattern", tall: ["Find", "the", "Pattern"], wide: ["Find", "the Pattern"],
    note: MEMBER, screen: "light", ground: "dark", art: { id: "store-pattern", size: 0.3, wideSize: 0.28, foot: 0.93 },
    alt: "Weakness Profile with five patterns, the most expensive first, and a button to practise it.",
    route: "/train/weakness",
  },
  {
    n: 6, id: "home", caption: "A Short Plan for Today", tall: ["A Short", "Plan for", "Today"], wide: ["A Short Plan", "for Today"],
    note: MEMBER, screen: "dark", ground: "light", art: { id: "store-plan", size: 0.29, wideSize: 0.21, stands: 0.86 },
    alt: "Home page with the plan for today: a game to review, four due mistakes and a set of puzzles.",
    route: "/home",
  },
  {
    n: 7, id: "game", caption: "Play Bots, Friends or Arenas", tall: ["Play Bots,", "Friends or", "Arenas"], wide: ["Play Bots, Friends", "or Arenas"],
    note: "Online games need Coaching", screen: "light", ground: "dark", art: { id: "store-clock", size: 0.315, wideSize: 0.24 },
    alt: "Live chess game in the middle game with both clocks and the names of the two players.",
    route: `/game/${LIVE}`,
  },
  {
    n: 8, id: "opening", caption: "Look Up Any Opening", tall: ["Look Up", "Any", "Opening"], wide: ["Look Up", "Any Opening"],
    note: null, screen: "dark", ground: "light", art: { id: "store-opening", size: 0.33, wideSize: 0.28 },
    alt: "Page about the Italian Game with a board, the main moves and the most common replies.",
    route: "/openings/italian-game",
  },
];

export const FEATURE = {
  file: "feature-graphic.png", width: 1024, height: 500, maxBytes: 15 * MB, name: "ReplayChess", line: "Learn from your own games",
  alt: "An ivory knight and a tipping black king on a chessboard, with the name ReplayChess above them.",
};

/** One value for both platforms, as asked for the raw shots. screenshots.md has 10:00 for Android. */
export const STATUS_TIME = "9:41";

/** Page colours of the app, from packages/native-design/tokens/tokens.json (color.bg). */
export const APP_BG: Record<Appearance, string> = { light: "#FAF9F6", dark: "#000000" };

/** The grounds of the pictures: the ivory and the near-black of the 3D pieces, and their brass for the feature graphic. */
export const GROUND = {
  dark: { bg: "#161310", text: "#F4ECDD", soft: "#AAA296" },
  light: { bg: "#E6DBC6", text: "#1A1714", soft: "#5D5549" },
  brass: { bg: "#DDB05C", text: "#1A1714", soft: "#4A3B1F" },
} as const;

export const rawNames = (s: Shot): string[] => [`${s.n}-${s.id}-raw.png`, `${s.n}-${s.id}.png`];
export const outName = (s: Shot): string => `${s.n}-${s.id}.png`;
export const shotsOf = (d: Device): Shot[] => SHOTS.filter((s) => d.shots.includes(s.n));
