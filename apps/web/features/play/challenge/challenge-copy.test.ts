// The challenge screens' copy (phase-09 plan §4.4–§4.6, §11.4, boards V3ChallengeShare / V3ChallengeAccept): built from
// the contract fixtures, so every reader-visible string the pages and the OG card show is pinned here.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { challengePublicFixture } from "@repo/contracts/http/fixtures/p09";
import {
  joinPageTitle,
  acceptBody,
  acceptEyebrow,
  challengesYou,
  clockLabel,
  elapsedLabel,
  inviteeColourLine,
  inviteeSide,
  opponentHint,
  paywallLine,
  ratingText,
  shareEyebrow,
  shareText,
  tcTitle,
} from "./challenge-copy";

describe("challenge copy", () => {
  const start = challengePublicFixture("open");
  const legend = challengePublicFixture("open", { start: "legend" });

  it("eyebrows, titles and bodies", () => {
    assert.equal(tcTitle(start.tc), "Blitz 5+3");
    // 2026-12-15 staging: the creator's waiting page says rated or casual.
    assert.equal(shareEyebrow(start, null), `Friend game · Blitz 5+3 · ${start.rated ? "rated" : "casual"} · from the start`);
    assert.equal(shareEyebrow({ ...start, rated: true }, "martin_k"), "Friend game · Blitz 5+3 · rated · from the start · for @martin_k");
    assert.equal(shareEyebrow({ ...start, rated: false }, null), "Friend game · Blitz 5+3 · casual · from the start");
    assert.equal(shareEyebrow({ ...legend, rated: false }, null), "Friend game · Blitz 5+3 · casual · from Morphy vs Duke Karl of Brunswick and Count Isouard");
    assert.equal(acceptEyebrow(start), "Challenge · Blitz 5+3 · rated");
    assert.equal(acceptEyebrow({ ...start, rated: false }), "Challenge · Blitz 5+3 · casual");
    assert.equal(challengesYou(start), "martin_k challenges you");
    assert.equal(acceptBody({ ...start, creatorColor: "black" }), "From the standard start. You play White.");
    assert.equal(
      acceptBody({ ...legend, creatorColor: "black" }),
      "From Morphy vs Duke Karl of Brunswick and Count Isouard, Paris Opera 1858. You play White. 30 s to study before the first move.",
    );
    assert.equal(acceptBody(start), "From the standard start. Your colour is decided when you accept.");
  });

  it("colours: the invitee plays the other side; random stays random", () => {
    assert.equal(inviteeSide({ creatorColor: "white" }), "b");
    assert.equal(inviteeSide({ creatorColor: "black" }), "w");
    assert.equal(inviteeSide({ creatorColor: "random" }), null);
    assert.equal(inviteeColourLine({ creatorColor: "white" }), "You play Black");
    assert.equal(inviteeColourLine({ creatorColor: "random" }), "Random, decided when you accept");
  });

  it("clocks, ratings, counters and the share text", () => {
    assert.equal(clockLabel(300), "5:00");
    assert.equal(clockLabel(90), "1:30");
    assert.equal(clockLabel(1800), "30:00");
    assert.equal(ratingText({ rating: 1184, provisional: false }), "1184");
    assert.equal(ratingText({ rating: 1102, provisional: true }), "1102?");
    assert.equal(ratingText({ rating: null, provisional: false }), "");
    assert.equal(elapsedLabel("2026-11-18T09:30:00.000Z", Date.parse("2026-11-18T09:30:42.000Z")), "0:42");
    assert.equal(elapsedLabel("2026-11-18T09:30:00.000Z", Date.parse("2026-11-18T11:31:05.000Z")), "121:05");
    assert.equal(elapsedLabel("2026-11-18T09:30:00.000Z", Date.parse("2026-11-18T09:00:00.000Z")), "0:00");
    assert.equal(shareText("martin_k", start.tc), "martin_k challenges you to a 5+3 game on ReplayChess");
  });

  it("the opponent hint accepts @name, name and %40name, and drops anything else (§11.2)", () => {
    assert.equal(opponentHint("@martin_k"), "martin_k");
    assert.equal(opponentHint("martin_k"), "martin_k");
    assert.equal(opponentHint("%40martin_k"), "martin_k");
    for (const bad of ["<script>", "ab", "a".repeat(21), "%E0%A4%A", "martin k", null, undefined, ""]) {
      assert.equal(opponentHint(bad), null, String(bad));
    }
  });

  it("paywall lines (§4.5, §11.4)", () => {
    assert.equal(paywallLine("trial_available", "martin_k"), "Start your 7-day free trial to accept martin_k's challenge.");
    assert.equal(paywallLine("trial_used", "martin_k"), "Your membership has ended. Renew to play martin_k.");
    assert.equal(paywallLine("expired", "martin_k"), "Your membership has ended. Renew to play martin_k.");
  });
});

// regression: staging 2026-12-04 m3 — a cancelled link's tab still said "<name> challenges you".
describe("joinPageTitle", () => {
  it("names the creator only while the link is open", () => {
    const open = challengePublicFixture("open");
    const name = open.creator.displayName;
    assert.equal(joinPageTitle(open), `${name} challenges you | ReplayChess`);
    assert.equal(joinPageTitle({ ...open, status: "expired" }), "This Link Has Expired | ReplayChess");
    for (const status of ["cancelled", "declined", "unavailable"] as const) {
      const t = joinPageTitle({ ...open, status });
      assert.equal(t, "This Game Doesn’t Exist | ReplayChess", status);
      assert.ok(!t.includes(name), status);
    }
    assert.equal(joinPageTitle({ ...open, status: "accepted" }), "Someone Else Joined First | ReplayChess");
  });
});
