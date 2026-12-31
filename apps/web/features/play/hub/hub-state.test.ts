// The hub's selection rules (phase-09 plan §4.1 "Route" table, §8.5, §8.11): URL → prefs → constants, the parser's
// edge cases, the per-tab colour defaults, the URL it writes, the prefs leaves and the bodies its CTA sends.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BOT_STRENGTHS, PLAY_TABS, TC_PRESET_KEYS } from "@repo/contracts/http/preferences";
import { ChallengeCreateBody } from "@repo/contracts/http/challenges";
import { GameCreateBody } from "@repo/contracts/http/games";
import { parseQueueParams, queueHref } from "../queue/queue-machine";
import { PLAY_BOT_STRENGTHS, PLAY_COLORS, PLAY_TABS as EVENT_TABS, PLAY_TC_PRESETS } from "@repo/analytics/events/play";
import {
  applyChange,
  botGameBody,
  challengeBody,
  defaultColor,
  friendRatedEligible,
  friendSharePath,
  HUB_BOT_STEPS,
  HUB_COLORS,
  HUB_TABS,
  hubSearch,
  initialOverrides,
  onlineHref,
  parseHubParams,
  parseOpponent,
  parseTc,
  prefsPatchOf,
  previewSide,
  resolveSelection,
  shownRatingPool,
  tabOfDigit,
  TC_CHIPS,
  type HubContext,
} from "./hub-state";

const P = [
  { slug: "opera-game-1858", fen: "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10", heroSide: "w" as const },
  { slug: "byrne-fischer-1956", fen: "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17", heroSide: "b" as const },
];
const CTX: HubContext = { positions: P, legendPoolOn: true, blitzRating: null };

describe("hub-state: the client-safe mirrors match the contracts", () => {
  it("tabs, presets, strengths and colours equal the contract and analytics enums", () => {
    assert.deepEqual([...HUB_TABS], [...PLAY_TABS]);
    assert.deepEqual([...HUB_TABS], [...EVENT_TABS]);
    assert.deepEqual([...TC_CHIPS], [...TC_PRESET_KEYS]);
    assert.deepEqual([...TC_CHIPS], [...PLAY_TC_PRESETS]);
    assert.deepEqual([...HUB_BOT_STEPS], [...BOT_STRENGTHS]);
    assert.deepEqual([...HUB_BOT_STEPS], [...PLAY_BOT_STRENGTHS]);
    assert.deepEqual([...HUB_COLORS], [...PLAY_COLORS]);
  });
});

describe("hub-state: parsing the URL", () => {
  it("reads tc as 5+3, 5%2B3 decoded, or the hand-typed `5 3`; unknown presets fall back", () => {
    assert.equal(parseTc("5+3"), "5+3");
    assert.equal(parseTc(new URLSearchParams("tc=5%2B3").get("tc")), "5+3");
    assert.equal(parseTc(new URLSearchParams("tc=5+3").get("tc")), "5+3"); // decodes to "5 3"
    assert.equal(parseTc("15 10"), "15+10");
    assert.equal(parseTc("4+2"), null);
    assert.equal(parseTc(""), null);
  });

  it("sanitises the opponent: @ dropped, lower-cased, the pattern or nothing", () => {
    assert.equal(parseOpponent("@Martin_K"), "martin_k");
    assert.equal(parseOpponent("martin_k"), "martin_k");
    assert.equal(parseOpponent("<script>alert(1)</script>"), null);
    assert.equal(parseOpponent("ab"), null);
    assert.equal(parseOpponent("a".repeat(21)), null);
    assert.equal(parseOpponent("@@martin"), null);
  });

  it("an opponent implies the Friend tab; unknown values are dropped without an error", () => {
    assert.deepEqual(parseHubParams({ opponent: "@martin_k" }), { opponent: "martin_k", tab: "friend" });
    assert.deepEqual(parseHubParams({ opponent: "@martin_k", tab: "bot" }), { opponent: "martin_k", tab: "bot" });
    assert.deepEqual(parseHubParams({ tab: "chess", tc: "7+7", color: "green", strength: "1300", from: "x", rated: "yes", pos: "middle", position: "Bad Slug!" }), {});
    assert.deepEqual(parseHubParams(new URLSearchParams("tab=bot&strength=1600&rated=0&from=legend&pos=start&position=opera-game-1858")), {
      tab: "bot",
      strength: 1600,
      rated: false,
      from: "legend",
      pos: "start",
      position: "opera-game-1858",
    });
  });

  it("the URL's colour belongs to the tab the page opens on (URL tab, else prefs.lastTab, else Online)", () => {
    assert.deepEqual(initialOverrides({ color: "black" }, {}).colors, { online: "black" });
    assert.deepEqual(initialOverrides({ color: "black" }, { lastTab: "bot" }).colors, { bot: "black" });
    assert.deepEqual(initialOverrides({ color: "black", tab: "friend" }, { lastTab: "bot" }).colors, { friend: "black" });
  });
});

describe("hub-state: URL → prefs → constants", () => {
  it("the defaults: Online, 5+3, the first practice position, strength 1200, Friend from the start and rated", () => {
    const s = resolveSelection({}, {}, CTX);
    assert.equal(s.tab, "online");
    assert.equal(s.tc, "5+3");
    assert.equal(s.pool, "BLITZ");
    assert.equal(s.position?.slug, "opera-game-1858");
    assert.equal(s.strength, 1200);
    assert.equal(s.friendStart, "start");
    assert.equal(s.friendRated, true);
    assert.equal(s.onlinePos, "legend");
    assert.equal(s.color, "random");
    assert.equal(s.opponent, null);
  });

  it("prefs beat the constants and the URL beats the prefs", () => {
    const prefs = { lastTab: "bot" as const, tc: "3+2" as const, botStrength: 1600 as const, friendStart: "legend" as const, friendRated: false, onlinePosition: "start" as const, colorBot: "black" as const };
    const a = resolveSelection({}, prefs, CTX);
    assert.deepEqual([a.tab, a.tc, a.strength, a.friendStart, a.friendRated, a.onlinePos, a.color], ["bot", "3+2", 1600, "legend", false, "start", "black"]);
    const b = resolveSelection({ tab: "bot", tc: "10+0", strength: 400, colors: { bot: "white" } }, prefs, CTX);
    assert.deepEqual([b.tab, b.tc, b.pool, b.strength, b.color], ["bot", "10+0", "RAPID", 400, "white"]);
  });

  it("the strength default is the ladder step nearest a known Blitz rating (ties go down), else 1200", () => {
    assert.equal(resolveSelection({}, {}, { ...CTX, blitzRating: 1590 }).strength, 1600);
    assert.equal(resolveSelection({}, {}, { ...CTX, blitzRating: 1000 }).strength, 800);
    assert.equal(resolveSelection({}, {}, { ...CTX, blitzRating: 2600 }).strength, 2000);
    assert.equal(resolveSelection({}, { botStrength: 400 }, { ...CTX, blitzRating: 1590 }).strength, 400);
  });

  it("colour defaults per tab (D10): Legend the hero side, Bot and Friend White; prefs for Bot; Online always Random (fix-r25)", () => {
    assert.equal(defaultColor("legend", {}, P[1]!), "black");
    assert.equal(defaultColor("legend", {}, null), "white");
    assert.equal(defaultColor("bot", {}, null), "white");
    assert.equal(defaultColor("friend", { colorBot: "black" }, null), "white");
    assert.equal(defaultColor("online", {}, null), "random");
    assert.equal(defaultColor("online", { colorOnline: "white" }, null), "random", "a stored Online colour is no longer read");
    // Neither a stored preference nor a `color=` in the URL changes the Online tab's colour.
    assert.equal(resolveSelection({ tab: "online", colors: { online: "black" } }, { colorOnline: "white" }, CTX).color, "random");
    assert.equal(resolveSelection(initialOverrides({ tab: "online", color: "white" }, {}), {}, CTX).color, "random");
    assert.equal(hubSearch({ tab: "online", tc: "3+2", colors: { online: "black" } }, "online"), "?tab=online&tc=3%2B2");
    const s = resolveSelection({ tab: "legend", position: "byrne-fischer-1956" }, {}, CTX);
    assert.equal(s.color, "black");
    assert.equal(previewSide(s.color), "b");
    assert.equal(previewSide("random"), "w");
  });

  it("the legend option is forced off without a usable pool; Friend from a legend needs a position", () => {
    assert.equal(resolveSelection({ pos: "legend" }, { onlinePosition: "legend" }, { ...CTX, legendPoolOn: false }).onlinePos, "start");
    const none = { positions: [], legendPoolOn: false, blitzRating: null };
    const s = resolveSelection({ from: "legend", position: "opera-game-1858" }, {}, none);
    assert.equal(s.position, null);
    assert.equal(s.friendStart, "start");
    assert.equal(resolveSelection({ position: "not-in-the-list" }, {}, CTX).position?.slug, "opera-game-1858");
  });
});

describe("hub-state: changes, the URL and the remembered leaves", () => {
  it("a colour change belongs to the current tab; other tabs keep their own", () => {
    let over = applyChange({}, "bot", { key: "color", value: "black" });
    over = applyChange(over, "online", { key: "color", value: "white" });
    assert.deepEqual(over.colors, { bot: "black", online: "white" });
    assert.equal(resolveSelection({ ...over, tab: "friend" }, {}, CTX).color, "white");
    assert.equal(resolveSelection({ ...over, tab: "bot" }, {}, CTX).color, "black");
  });

  it("writes only the chosen keys, in a fixed order, `+` encoded, the shown tab's colour", () => {
    assert.equal(hubSearch({}, "online"), "");
    const over = { tab: "bot" as const, tc: "5+3" as const, colors: { bot: "black" as const, online: "white" as const }, strength: 1600 as const };
    assert.equal(hubSearch(over, "bot"), "?tab=bot&tc=5%2B3&color=black&strength=1600");
    assert.equal(hubSearch({ tab: "friend", opponent: "martin_k", rated: false, from: "legend", position: "opera-game-1858" }, "friend"), "?tab=friend&position=opera-game-1858&from=legend&rated=0&opponent=martin_k");
    // what the parser reads back is what was written
    const back = parseHubParams(new URLSearchParams(hubSearch(over, "bot").slice(1)));
    assert.deepEqual(back, { tab: "bot", tc: "5+3", color: "black", strength: 1600 });
  });

  it("remembers tab, tc, strength, start, rated, position mode and the Bot colour; never the position, opponent or an Online colour", () => {
    assert.deepEqual(prefsPatchOf("bot", { key: "tab", value: "legend" }), { lastTab: "legend" });
    assert.deepEqual(prefsPatchOf("bot", { key: "tc", value: "3+0" }), { tc: "3+0" });
    assert.deepEqual(prefsPatchOf("bot", { key: "strength", value: 1600 }), { botStrength: 1600 });
    assert.deepEqual(prefsPatchOf("friend", { key: "from", value: "legend" }), { friendStart: "legend" });
    assert.deepEqual(prefsPatchOf("friend", { key: "rated", value: false }), { friendRated: false });
    assert.deepEqual(prefsPatchOf("online", { key: "pos", value: "start" }), { onlinePosition: "start" });
    assert.deepEqual(prefsPatchOf("bot", { key: "color", value: "black" }), { colorBot: "black" });
    assert.equal(prefsPatchOf("online", { key: "color", value: "white" }), null);
    assert.equal(prefsPatchOf("legend", { key: "color", value: "white" }), null);
    assert.equal(prefsPatchOf("friend", { key: "color", value: "white" }), null);
    assert.equal(prefsPatchOf("legend", { key: "position", value: "opera-game-1858" }), null);
  });

  it("digits 1–4 are Legend, Bot, Friend, Online", () => {
    assert.deepEqual([1, 2, 3, 4, 5].map(tabOfDigit), ["legend", "bot", "friend", "online", null]);
  });
});

describe("hub-state: what the CTA sends", () => {
  it("Bot: a valid PLAY-1 body from the standard start with the slider's strength", () => {
    const body = botGameBody({ color: "random", strength: 1600, tc: "3+2" });
    assert.deepEqual(body, { mode: "BOT", start: { kind: "initial" }, color: "random", botElo: 1600, tc: { initialSeconds: 180, incrementSeconds: 2 }, reason: "new" });
    assert.equal(GameCreateBody.safeParse(body).success, true);
  });

  it("Friend: start or legend, rated only when eligible (the legend slug is in the balanced pool)", () => {
    const rated = new Set(["opera-game-1858"]);
    const start = challengeBody({ friendStart: "start", position: P[0]!, tc: "5+3", color: "black", friendRated: true }, rated);
    assert.deepEqual(start, { startFrom: "start", tc: "5+3", color: "black", rated: true });
    assert.equal(ChallengeCreateBody.safeParse(start).success, true);
    const legend = challengeBody({ friendStart: "legend", position: P[1]!, tc: "5+3", color: "white", friendRated: true }, rated);
    assert.deepEqual(legend, { startFrom: "legend", positionSlug: "byrne-fischer-1956", tc: "5+3", color: "white", rated: false });
    assert.equal(ChallengeCreateBody.safeParse(legend).success, true);
    assert.equal(friendRatedEligible({ friendStart: "legend", position: P[0]! }, rated), true);
    assert.equal(friendRatedEligible({ friendStart: "legend", position: P[1]! }, rated), false);
    assert.equal(challengeBody({ friendStart: "start", position: null, tc: "1+0", color: "white", friendRated: false }, rated).rated, false);
  });

  it("Online: the queue URL with the same keys `/play/online` parses; the share path repeats the opponent", () => {
    const href = onlineHref({ tc: "5+3", onlinePos: "legend" });
    assert.equal(href, "/play/online?tc=5%2B3&pos=legend", "no colour: Online is always random (fix-r25)");
    assert.equal(parseTc(new URL(href, "https://x").searchParams.get("tc")), "5+3");
    // The hub keeps its own builder (no queue-machine code in /play's bundle) but agrees with the queue's (WP-E's ask).
    for (const pos of ["start", "legend"] as const) {
      const mine = onlineHref({ tc: "3+2", onlinePos: pos });
      assert.equal(mine, queueHref({ tc: "3+2", pos }));
      assert.deepEqual(parseQueueParams(new URL(mine, "https://x").searchParams), { tc: "3+2", pos });
    }
    assert.equal(friendSharePath("8KQ2XM7P", null), "/play/friend/8KQ2XM7P");
    assert.equal(friendSharePath("8KQ2XM7P", "martin_k"), "/play/friend/8KQ2XM7P?to=martin_k");
  });
});

// regression: staging 2026-12-04 m15 — the Legend tab's chip read the selected chip's pool ("2711?", Rapid 15+10) for a
// 5+3 position played at Blitz ("2800" in the game).
describe("shownRatingPool", () => {
  const positions = [{ slug: "opera-game", tc: "5+3" as const }, { slug: "no-clock", tc: null }];
  const legend = (slug: string) => ({ tab: "legend" as const, pool: "RAPID" as const, position: { slug } as never });
  it("the Legend tab with the practice route: the position's own clock's pool", () => {
    assert.equal(shownRatingPool(legend("opera-game"), positions, true), "BLITZ");
  });
  it("otherwise the selected time control's pool", () => {
    assert.equal(shownRatingPool(legend("opera-game"), positions, false), "RAPID", "learn-v3 off: the hub's clock is used");
    assert.equal(shownRatingPool(legend("no-clock"), positions, true), "RAPID");
    assert.equal(shownRatingPool({ tab: "online", pool: "BULLET", position: null }, positions, true), "BULLET");
  });
});

