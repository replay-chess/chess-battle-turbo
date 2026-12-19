// Tournament copy (phase-12 plan §12.1 `copy.test.ts`, §4.0 "Copy rules"): button labels Title Case (the P1 rule, the
// same checker as lib/shell/copy.test.ts), the plan's shipped labels, no exclamation marks, no `replaychess.com`
// anywhere in the tournament screens, the streak line per streak value, and the formatters' exact output.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  arenaMeLine,
  bestGameLine,
  ordinal,
  placesLine,
  podiumLabel,
  positionCaption,
  resultStatsLine,
  startLabel,
  startsInLabel,
  streakLine,
  topBoardLabel,
  TOURNAMENT_BUTTONS,
  TOURNAMENT_COPY,
  TOURNAMENT_HEADINGS,
  whenLabel,
} from "./copy";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const MINOR = new Set(["a", "an", "the", "to", "of", "for", "and", "or", "in", "on", "at"]);

function isTitleCase(text: string): boolean {
  const words = text.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return words.every((word, i) =>
    word.split("-").every((part, j) => {
      const letters = part.replace(/^[^\p{L}]+/u, "");
      if (!letters) return true;
      if (i > 0 && j === 0 && MINOR.has(letters.toLowerCase()) && letters === letters.toLowerCase()) return true;
      return /^\p{Lu}/u.test(letters);
    }),
  );
}

/** Every string a value holds (functions are called with sample arguments). */
function strings(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (typeof v === "function") return [String((v as (...a: unknown[]) => unknown)("vera_b", 12, "0:07"))];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (v && typeof v === "object") return Object.values(v).flatMap(strings);
  return [];
}

describe("labels", () => {
  it("every button label is Title Case", () => {
    for (const [k, label] of Object.entries(TOURNAMENT_BUTTONS)) assert.ok(isTitleCase(label), `${k}: "${label}"`);
  });

  it("ships the plan's labels (the boards' sentence-case buttons become Title Case)", () => {
    const labels = new Set<string>(Object.values(TOURNAMENT_BUTTONS));
    for (const l of ["Find Match", "Enter Arena", "Back to Arena", "Go to Game", "Join Tournament", "Open Lobby", "See Results", "Start Now"]) {
      assert.ok(labels.has(l), l);
    }
    assert.match(TOURNAMENT_BUTTONS.renewToJoin, /^Renew to Join · \$\d+(\.\d\d)? a Month$/);
    assert.equal(TOURNAMENT_BUTTONS.trialAndJoin, "Start 7-Day Free Trial and Join");
  });

  it("no exclamation marks and no placeholder domain in any copy", () => {
    for (const s of strings([TOURNAMENT_BUTTONS, TOURNAMENT_COPY, TOURNAMENT_HEADINGS])) {
      assert.ok(!s.includes("!") || s.includes("!!"), `"${s}"`); // chess notation (…Be6!!) is allowed
      assert.ok(!/!(?!!)/.test(s.replace(/!!/g, "")), `"${s}"`);
    }
  });

  it("no replaychess.com in any tournament source file", () => {
    const files = (readdirSync(DIR, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|css)$/.test(f) && !f.endsWith(".test.ts"));
    assert.ok(files.length > 10, "the scan sees the feature's files");
    for (const f of files) assert.ok(!readFileSync(path.join(DIR, f), "utf8").includes("replaychess.com"), f);
  });
});

describe("streak line (§4.4 idle)", () => {
  it("per streak value", () => {
    assert.equal(streakLine(0, false), "Win 2, draw 1. Two wins in a row double the next.");
    assert.equal(streakLine(1, false), "Win 2, draw 1. You’re on a win, so another makes it 2× next game.");
    assert.equal(streakLine(2, true), "You’re on a streak: your next win counts double.");
    assert.equal(streakLine(5, true), "You’re on a streak: your next win counts double.");
  });
});

describe("formatters", () => {
  it("ordinals", () => {
    assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th"]);
  });
  it("countdowns: h m over an hour, mm:ss under, Started at 0", () => {
    assert.equal(startsInLabel(2 * 3_600_000 + 14 * 60_000 + 5_000), "2h 14m");
    assert.equal(startsInLabel(4 * 60_000 + 12_000), "4:12");
    assert.equal(startsInLabel(0), "Started");
    assert.equal(startsInLabel(-5), "Started");
  });
  it("places, me line, stats", () => {
    assert.equal(placesLine(18, 32), "18 of 32 players · 14 places left");
    assert.equal(placesLine(32, 32), "32 of 32 players · no places left");
    assert.equal(placesLine(31, 32), "31 of 32 players · 1 place left");
    assert.equal(placesLine(5, null), "5 players");
    assert.equal(arenaMeLine(3, 14, 6), "YOU: 3RD · 14 PTS · 6 GAMES");
    assert.equal(resultStatsLine({ score: 14, games: 6, w: 4, d: 1, l: 1, ratingDelta: 11 }, "blitz"), "14 PTS · 6 GAMES · 4W 1D 1L · BLITZ +11");
    assert.equal(resultStatsLine({ score: 2, games: 1, w: 1, d: 0, l: 0, ratingDelta: -4 }, "rapid"), "2 PTS · 1 GAME · 1W 0D 0L · RAPID −4");
  });
  it("accessible names", () => {
    assert.equal(podiumLabel(1, "vera_b", 21), "1st, vera_b, 21 points");
    assert.equal(topBoardLabel("vera_b", "hypermodern_g", 10, ["e4", "e5"]), "Top board, vera_b against hypermodern_g, move 10, last move e4 to e5");
    assert.equal(positionCaption("Byrne vs Fischer, New York 1956", "b"), "BYRNE VS FISCHER, NEW YORK 1956 · BLACK TO MOVE");
  });
  it("best game line", () => {
    assert.equal(
      bestGameLine({ headline: "Rxd4", opponent: "tal_fan_77" }, 3, 6),
      "Your best game: Rxd4 against tal_fan_77. The coach flagged 3 moments across your 6 games.",
    );
    assert.equal(bestGameLine(null, null, 6), "");
    // A reviewed game with nothing flagged says so in words (verify-1-cycle-2 UI 6), never "0 moments".
    assert.equal(bestGameLine(null, 0, 1), "The coach flagged no moments across your game.");
  });
  it("time labels in the viewer's zone", () => {
    const now = Date.UTC(2026, 9, 30, 18, 41);
    assert.equal(startLabel("2026-10-30T19:00:00.000Z", now, "UTC"), "Today 19:00");
    assert.equal(startLabel("2026-10-31T19:00:00.000Z", now, "UTC"), "Tomorrow 19:00");
    assert.equal(startLabel("2026-11-07T20:00:00.000Z", now, "UTC"), "Sat 7 Nov · 20:00");
    assert.equal(startLabel("2026-10-30T23:30:00.000Z", now, "Asia/Kolkata"), "Today 05:00", "it is already 31 Oct in Kolkata");
    assert.equal(startLabel("2026-10-30T23:30:00.000Z", now, "UTC"), "Today 23:30");
    assert.equal(whenLabel({ phase: "live", startsAt: "2026-10-30T18:00:00.000Z", endsAt: "2026-10-30T19:00:00.000Z", finishedAt: null }, now, "UTC"), "Live · ends 19:00");
    assert.equal(whenLabel({ phase: "finished", startsAt: "2026-10-25T18:00:00.000Z", endsAt: null, finishedAt: "2026-10-25T19:09:00.000Z" }, now, "UTC"), "Finished 25 Oct");
  });
});
