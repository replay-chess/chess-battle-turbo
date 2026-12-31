// Design boards of the P8 screens per device family (docs/qa/design-states.json, phase 8), for the @state / @demo tags
// of the Learn device specs. Each test of those specs belongs to one family and skips on the others, so its tags name
// exactly the boards that ran (the P2/P3/P5 pattern).
import type { DeviceFamily } from "../game/families";

export const LEARN_FAMILIES: DeviceFamily[] = ["desktop", "iphone", "android", "ipad-portrait", "ipad-landscape"];

/** The practice set's games and their board suffix (S3 `V3TryGame{KT,BF,AK,TS}`). */
export const PRACTICE_GAMES = [
  { slug: "kasparov-topalov-1999", key: "KT" },
  { slug: "byrne-fischer-1956", key: "BF" },
  { slug: "anderssen-kieseritzky-1851", key: "AK" },
  { slug: "topalov-shirov-1998", key: "TS" },
] as const;

/**
 * Morphy's playable games on his legend page (S4 `V3LegendGameOpera`, a desktop board). Morphy–Anderssen 1858 and
 * Paulsen–Morphy 1857 (`V3LegendGameAnderssen`, `V3LegendGamePaulsen`) stay inactive until the owner verifies them
 * against a trusted PGN (B11 refuses without a `source`): `/play/legend/<slug>` is 404 for them by design.
 */
export const MORPHY_GAMES = [{ slug: "opera-game", board: "V3LegendGameOpera" }] as const;

const TRY_GAME: Record<DeviceFamily, string> = {
  desktop: "V3TryGame",
  iphone: "V3iPhoneTryGame",
  android: "V3AndroidTryGame",
  "ipad-portrait": "V3iPadPTryGame",
  "ipad-landscape": "V3iPadLTryGame",
};

const LESSON: Record<DeviceFamily, string[]> = {
  desktop: ["V3LessonPlayer", "V3LessonGuess"],
  iphone: ["V3iPhoneLesson"],
  android: ["V3AndroidLesson"],
  "ipad-portrait": ["V3iPadPLesson"],
  "ipad-landscape": ["V3iPadLLesson"],
};

/** S2 position detail: a desktop board, an iPhone board and one iPad (portrait) board; none for Android or iPad L. */
const POSITION: Record<DeviceFamily, string[]> = {
  desktop: ["V3TryPosition"],
  iphone: ["V3iPhoneTryPosition"],
  android: [],
  "ipad-portrait": ["V3iPadTryPosition"],
  "ipad-landscape": [],
};

type Kind = "state" | "demo";
const tag = (kind: Kind, board: string, state: string) => `@${kind}:${board}.${state}`;

/** S3: the generic game board in `state` (desktop: study/your_move/…; device boards: their one `default`). */
export function tryGameTags(family: DeviceFamily, kind: Kind, state: string, game?: (typeof PRACTICE_GAMES)[number]["key"]): string[] {
  const base = TRY_GAME[family];
  const out = family === "desktop" ? [tag(kind, base, state)] : [tag(kind, base, "default")];
  if (game) out.push(tag(kind, `${base}${game}`, "default"));
  return out;
}

export function lessonTags(family: DeviceFamily, kind: Kind, state: "narrating" | "guess"): string[] {
  // The desktop guess board is drawn by the player in either phase (its enum is the player's): both boards, both states.
  return LESSON[family].map((b) => tag(kind, b, state));
}

export function positionTags(family: DeviceFamily, kind: Kind, state: "default" | "loading" | "not_found"): string[] {
  return POSITION[family].map((b) => tag(kind, b, state));
}

/** Desktop-only boards (catalogues, guides, details): tagged on the desktop family only. */
export function desktopTags(family: DeviceFamily, kind: Kind, ...boardStates: string[]): string[] {
  return family === "desktop" ? boardStates.map((bs) => `@${kind}:${bs}`) : [];
}
