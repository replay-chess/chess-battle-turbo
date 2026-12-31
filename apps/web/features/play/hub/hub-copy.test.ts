// The hub's words and first-paint shaping (phase-09 plan §4.1 copy, §8.11, §5.3 `HubInitial`): names, lines, bars,
// notes, and what crosses into the client (no spoilers, no balanced-only leaks).
import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { legendPoolUsable, positionOfTheDay } from "@repo/game-core/matchmaking/position-of-day";
import { SPOILER_KEYS } from "@/lib/play/legend-play";
import {
  colourLabel,
  CTA_LABELS,
  ctaLoadingLabel,
  initialsOf,
  liveEngineNote,
  liveGameText,
  onlineNote,
  summaryLine,
  opponentBar,
  opponentHintText,
  positionName,
  positionSub,
  searchEmptyTitle,
  shortName,
  strengthText,
  strengthValueText,
  themeLabel,
} from "./hub-copy";
import { fenKey as fenKeyOf } from "@/lib/play/legend-play";
import { buildHubInitial, hubRatings, hubSource, toHubCard, type HubSources } from "./hub-data";
import { HUB_DEMO_POOL, HUB_DEMO_POSITIONS } from "./hub-fixtures";
import { initialOverrides } from "./hub-state";

describe("hub-copy", () => {
  it("CTA labels are Title Case with no exclamation marks", () => {
    assert.deepEqual(Object.values(CTA_LABELS), ["Play This Position", "Play the Bot", "Create Challenge Link", "Find Opponent"]);
    for (const l of Object.values(CTA_LABELS)) assert.ok(!l.includes("!"));
  });

  it("position names use surnames; team names stay whole; the line is event, year and the side to move", () => {
    assert.equal(shortName("Garry Kasparov"), "Kasparov");
    assert.equal(shortName("Brunswick & Isouard"), "Brunswick & Isouard");
    assert.equal(shortName("Morphy"), "Morphy");
    const p = { white: "Paul Morphy", black: "Brunswick & Isouard", event: "Paris", year: 1858, sideToMove: "w" as const };
    assert.equal(positionName(p), "Morphy vs Brunswick & Isouard");
    assert.equal(positionSub(p), "Paris 1858 · White to move");
    assert.equal(positionSub({ ...p, event: null, year: null, sideToMove: "b" }), "Black to move");
    assert.equal(themeLabel(["positional-squeeze"]), "Positional squeeze");
    assert.equal(themeLabel([]), null);
  });

  it("the opponent bar per tab (board V3PlayHub)", () => {
    assert.deepEqual(opponentBar({ tab: "legend", strength: 1200, legendOpponent: "Topalov", opponent: null, rating: 1184 }), { initials: "E", name: "Engine", sub: "plays Topalov’s side" });
    assert.deepEqual(opponentBar({ tab: "bot", strength: 1200, legendOpponent: null, opponent: null, rating: 1184 }), { initials: "B", name: "Club bot", sub: "“I know my tactics. I get nervous when you attack.”" });
    assert.deepEqual(opponentBar({ tab: "friend", strength: 1200, legendOpponent: null, opponent: null, rating: 1184 }), { initials: "?", name: "Your friend", sub: "joins from your link" });
    assert.deepEqual(opponentBar({ tab: "friend", strength: 1200, legendOpponent: null, opponent: "martin_k", rating: 1184 }), { initials: "?", name: "@martin_k", sub: "joins from your link" });
    assert.deepEqual(opponentBar({ tab: "online", strength: 1200, legendOpponent: null, opponent: null, rating: 1184 }), { initials: "?", name: "Opponent", sub: "closest rating first · widens while you wait" });
    // fix-r27: no rating window in the hint, whatever the member's rating is.
    assert.equal(/\d/.test(opponentBar({ tab: "online", strength: 1200, legendOpponent: null, opponent: null, rating: null }).sub), false);
  });

  it("notes, banners and hints", () => {
    // fix-r25: Online is always a random colour (no picker), so the note takes no colour.
    assert.equal(onlineNote("BLITZ"), "Rated · Blitz pool · you play a random colour");
    assert.equal(onlineNote("RAPID"), "Rated · Rapid pool · you play a random colour");
    assert.equal(liveGameText("martin_k"), "You have a game in progress vs martin_k.");
    assert.equal(liveGameText(null), "You have a game in progress.");
    assert.equal(searchEmptyTitle(" zzz "), "No legends match “zzz”");
    assert.equal(opponentHintText("martin_k"), "Send this link to @martin_k. Anyone with the link can accept.");
    assert.equal(colourLabel("random"), "Random colour");
    assert.equal(colourLabel("black"), "You play Black");
    // fix-r27: the phone card says "Rated" for Online (the note under the button is hidden at phone width).
    assert.equal(summaryLine({ tab: "online", group: "Blitz", tc: "5+3", color: "random" }), "Rated · Blitz 5+3 · Random colour");
    assert.equal(summaryLine({ tab: "bot", group: "Blitz", tc: "5+3", color: "white" }), "Blitz 5+3 · You play White");
    assert.equal(initialsOf("knightowl_88"), "KN");
    assert.equal(initialsOf("Knight Owl"), "KO");
    assert.equal(initialsOf("___"), "?");
    assert.equal(initialsOf("Martin Kovacs"), "MK");
  });

  it("strength captions add “Close to your rating.” within 200 points (§8.11)", () => {
    assert.equal(strengthText(1200, 1184), "Knows tactics, slips under pressure. Close to your rating.");
    assert.equal(strengthText(1200, null), "Knows tactics, slips under pressure.");
    assert.equal(strengthText(2000, 1184), "Strong. Plays near engine level in sharp positions.");
    assert.equal(strengthValueText(1200, 1184), "1200, Knows tactics, slips under pressure. Close to your rating.");
  });
});

describe("hub-data", () => {
  const base = (over: Partial<HubSources> = {}): HubSources => ({
    practice: HUB_DEMO_POSITIONS,
    legendPractice: true,
    legendPool: HUB_DEMO_POOL,
    legendPoolFlag: true,
    liveGame: null,
    prefs: { play: {}, version: 0, updatedAt: null },
    viewer: { ref: "u1", name: "knightowl_88", avatarUrl: null, ratings: [{ pool: "BLITZ", rating: 1184, games: 42, source: "row" }], price: null },
    params: {},
    now: new Date("2026-11-18T12:00:00Z"),
    ...over,
  });
  const deps = (params: Record<string, string> = {}) => ({ positionOfTheDay, usable: legendPoolUsable, overrides: initialOverrides(params, {}) });

  it("cards carry no spoiler keys, the names and lines, and both sides' surnames", () => {
    const c = toHubCard(HUB_DEMO_POSITIONS[1]!);
    for (const k of SPOILER_KEYS) assert.ok(!(k in c), k);
    assert.equal(c.name, "Kasparov vs Topalov");
    assert.equal(c.sub, "Wijk aan Zee 1999 · White to move");
    assert.deepEqual([c.whiteName, c.blackName, c.theme], ["Kasparov", "Topalov", "Sacrifice"]);
  });

  it("the position of the day comes from the pool (UTC day) and only while the flag is on and the pool is usable", () => {
    const a = buildHubInitial(base(), deps());
    assert.ok(a.pod && HUB_DEMO_POOL.some((e) => e.slug === a.pod!.slug));
    assert.equal(a.pod!.name, toHubCard(HUB_DEMO_POSITIONS.find((p) => p.slug === a.pod!.slug)!).name);
    assert.equal(buildHubInitial(base({ legendPoolFlag: false }), deps()).pod, null);
    assert.equal(buildHubInitial(base({ legendPool: HUB_DEMO_POOL.slice(0, 2) }), deps()).pod, null);
    assert.deepEqual(a.ratedSlugs, HUB_DEMO_POOL.map((e) => e.slug));
  });

  it("a pool generated in the other slug space still marks its positions rated-eligible and names the pod (by FEN)", () => {
    const refPool = HUB_DEMO_POOL.map((e, i) => ({ ...e, slug: `cmwlpq4ci000${i}sl68rkpyh937`, fen: e.fen.replace(/ \d+ \d+$/, " 0 1") }));
    const a = buildHubInitial(base({ legendPool: refPool }), deps());
    assert.deepEqual(a.ratedSlugs, HUB_DEMO_POOL.map((e) => e.slug));
    assert.ok(a.pod && a.pod.name === toHubCard(HUB_DEMO_POSITIONS.find((p) => fenKeyOf(p.fen) === fenKeyOf(a.pod!.fen))!).name);
    assert.equal(a.legendPractice, true);
    assert.equal(buildHubInitial(base({ legendPractice: false }), deps()).legendPractice, false);
  });

  it("each card carries its own clock as a hub preset (P8 practice games are played at it)", () => {
    assert.equal(toHubCard(HUB_DEMO_POSITIONS[1]!).tc, "5+3");
    assert.equal(toHubCard({ ...HUB_DEMO_POSITIONS[1]!, tc: { initialSeconds: 180, incrementSeconds: 2 } }).tc, "3+2");
    assert.equal(toHubCard({ ...HUB_DEMO_POSITIONS[1]!, tc: { initialSeconds: 420, incrementSeconds: 1 } }).tc, null);
  });

  it("cards scheduled for later never reach the picker", () => {
    const later = { ...HUB_DEMO_POSITIONS[0]!, slug: "later", availableFrom: "2027-01-01T00:00:00.000Z" };
    const a = buildHubInitial(base({ practice: [later, ...HUB_DEMO_POSITIONS] }), deps());
    assert.ok(!a.positions.some((p) => p.slug === "later"));
  });

  it("ratings: known rows and seeds, 1500 unknown defaults; the view source", () => {
    const r = hubRatings([
      { pool: "BLITZ", rating: 1184, games: 42, source: "row" },
      { pool: "RAPID", rating: 1500, games: 0, source: "default" },
      { pool: "BULLET", rating: 1320, games: 0, source: "seed" },
    ]);
    assert.deepEqual(r.BLITZ, { rating: 1184, games: 42, known: true });
    assert.deepEqual(r.RAPID, { rating: 1500, games: 0, known: false });
    assert.deepEqual(r.BULLET, { rating: 1320, games: 0, known: true });
    assert.deepEqual(hubRatings(undefined).BLITZ, { rating: 1500, games: 0, known: false });
    assert.equal(hubSource("home", false), "home");
    assert.equal(hubSource("game_over", true), "game_over");
    assert.equal(hubSource(undefined, true), "deeplink");
    assert.equal(hubSource("evil", false), "nav");
    assert.equal(buildHubInitial(base({ params: { src: "home" } }), deps()).source, "home");
    assert.equal(buildHubInitial(base({ params: { tab: "bot" } }), deps({ tab: "bot" })).source, "deeplink");
  });
});

// fix-r6 (staging m6): the disabled-before-hydration CTA never carries "Creating game…".
test("ctaLoadingLabel: Loading… before hydration, Creating game… after", () => {
  assert.equal(ctaLoadingLabel(true), "Loading…");
  assert.equal(ctaLoadingLabel(false), "Creating game…");
});

// fix-r6 (staging M1): Play the Bot / Play This Position during a live human game says what that game is doing.
test("liveEngineNote names the opponent and the running clock", () => {
  assert.equal(liveEngineNote("TestPool22 E2E"), "You’re still in a game against TestPool22 E2E: its clock keeps running.");
  assert.equal(liveEngineNote(null), "You’re still in a live game: its clock keeps running.");
});
