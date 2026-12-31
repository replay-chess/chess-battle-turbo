// P9 lights-up of Home (phase-09 plan 4.9): the week tile's rating sentence and the Play links of the v3 hub.
import assert from "node:assert/strict";
import { test } from "node:test";
import { homeFixture } from "@repo/contracts/http/fixtures/p05";
import { HomeData } from "@repo/contracts/http/home";
import { HOME_LINKS, homeLinks, weekRatingSentence } from "./copy";

test("the week sentence adds the V3Home board's period; nothing without a week line", () => {
  assert.equal(weekRatingSentence({ headline: "Blitz 1184", week: "Blitz 1176 → 1184 since Monday" }), "Blitz 1176 → 1184 since Monday.");
  assert.equal(weekRatingSentence({ headline: "Blitz 1184?", week: null }), null);
  assert.equal(weekRatingSentence(null), null);
  assert.equal(weekRatingSentence(undefined), null);
});

test("Play links: today's with the flag off; Quick Match opens the v3 Online tab at 5+3 with it on", () => {
  assert.equal(homeLinks(false), HOME_LINKS);
  const v3 = homeLinks(true);
  assert.equal(v3.quickMatch, "/play?tab=online&tc=5%2B3&src=home");
  assert.equal(new URLSearchParams(v3.quickMatch.split("?")[1]).get("tc"), "5+3");
  assert.equal(v3.playFriend, "/play?tab=friend&src=home");
  assert.equal(v3.playBot, "/play?tab=bot&src=home");
  assert.equal(v3.newGame, "/play?src=home");
  assert.equal(v3.games, HOME_LINKS.games);
});

test("a P9 payload with a rating label still parses as HomeData, and a P5 payload without one too", () => {
  const p5 = homeFixture("populated");
  assert.equal(HomeData.safeParse(p5).success, true);
  const p9 = { ...p5, stats: { ...p5.stats, ratingLabel: { headline: "Blitz 1184?", week: "Blitz 1176 → 1184 since Monday" } } };
  const parsed = HomeData.parse(p9);
  assert.equal(weekRatingSentence(parsed.stats.ratingLabel), "Blitz 1176 → 1184 since Monday.");
});
