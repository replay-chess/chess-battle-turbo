import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlayerPublic } from "@repo/contracts/http/players";
import { applyAccess, publicProjection, viewerProjection, type ProjectionTarget } from "./visibility";

const pub: ProjectionTarget = { ref: "ctarget000000000000000001", visibility: "PUBLIC", isActive: true };
const priv: ProjectionTarget = { ...pub, visibility: "PRIVATE" };
const member = { ref: "cviewer0000000000000000001", member: true };
const nonMember = { ref: "cviewer0000000000000000001", member: false };
const self = { ref: pub.ref, member: true };
const blockedByTarget = { viewerBlockedTarget: false, targetBlockedViewer: true };
const viewerBlocked = { viewerBlockedTarget: true, targetBlockedViewer: false };

describe("publicProjection (§8.7)", () => {
  it("takes the target only: no viewer argument exists", () => {
    assert.equal(publicProjection.length, 1);
    // @ts-expect-error publicProjection takes no viewer (D1: public routes never depend on the caller).
    publicProjection(pub, member);
  });

  it("PUBLIC → full, PRIVATE → limited, Replay games only, noindex", () => {
    assert.deepEqual(publicProjection(pub), { found: true, access: "full", robots: "noindex", sources: "replay" });
    assert.deepEqual(publicProjection(priv), { found: true, access: "limited", robots: "noindex", sources: "replay" });
  });

  it("inactive or deleted target → 404", () => {
    assert.deepEqual(publicProjection({ ...pub, isActive: false }), { found: false });
    assert.deepEqual(publicProjection({ ...priv, deleted: true }), { found: false });
  });
});

describe("viewerProjection (§8.7 table)", () => {
  it("self: full, all sources, both visibilities", () => {
    for (const t of [pub, priv]) {
      const v = viewerProjection(self, t);
      assert.ok(v.found);
      assert.equal(v.relation, "self");
      assert.equal(v.access, "full");
      assert.equal(v.sources, "all");
      assert.equal(v.canChallenge, false);
      assert.equal(v.presence, false);
    }
  });

  it("member × PUBLIC: full + presence + h2h + Challenge", () => {
    assert.deepEqual(viewerProjection(member, pub), {
      found: true,
      relation: "member",
      access: "full",
      sources: "replay",
      canChallenge: true,
      blocked: false,
      presence: true,
      h2h: true,
      challengeCta: "challenge",
    });
  });

  it("member × PRIVATE: limited, Challenge shown, no presence, no h2h", () => {
    assert.deepEqual(viewerProjection(member, priv), {
      found: true,
      relation: "member",
      access: "limited",
      sources: "replay",
      canChallenge: true,
      blocked: false,
      presence: false,
      h2h: false,
      challengeCta: "challenge",
    });
  });

  it("non-member: full or limited by visibility, CTA → pricing, never presence or Challenge", () => {
    const a = viewerProjection(nonMember, pub);
    const b = viewerProjection(nonMember, priv);
    assert.ok(a.found && b.found);
    assert.equal(a.access, "full");
    assert.equal(b.access, "limited");
    for (const v of [a, b]) {
      assert.equal(v.relation, "non_member");
      assert.equal(v.canChallenge, false);
      assert.equal(v.presence, false);
      assert.equal(v.h2h, false);
      assert.equal(v.challengeCta, "pricing");
    }
  });

  it("target blocked the viewer: limited, no Challenge, no presence, no h2h, block not reported", () => {
    for (const t of [pub, priv]) {
      assert.deepEqual(viewerProjection(member, t, blockedByTarget), {
        found: true,
        relation: "member",
        access: "limited",
        sources: "replay",
        canChallenge: false,
        blocked: false,
        presence: false,
        h2h: false,
        challengeCta: null,
      });
    }
    const nm = viewerProjection(nonMember, pub, blockedByTarget);
    assert.ok(nm.found);
    assert.equal(nm.access, "limited");
    assert.equal(nm.blocked, false);
  });

  it("a blocked-by-target viewer gets the private rendering: the same output as a private target with a block either way", () => {
    // §4.2: the private card hides Challenge whenever a block exists either way, so the blocked-by-target output is
    // identical to a private target's under any block, and differs from an unblocked private target only by the
    // Challenge button (which the plan hides for every block).
    const blockedPublic = viewerProjection(member, pub, blockedByTarget);
    assert.deepEqual(blockedPublic, viewerProjection(member, priv, blockedByTarget));
    const plainPrivate = viewerProjection(member, priv);
    assert.ok(blockedPublic.found && plainPrivate.found);
    const withoutChallenge = (p: object) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== "canChallenge" && k !== "challengeCta"));
    assert.deepEqual(withoutChallenge(blockedPublic), withoutChallenge(plainPrivate));
  });

  it("viewer blocked the target: full, Challenge hidden, menu shows Unblock, no presence or h2h", () => {
    assert.deepEqual(viewerProjection(member, pub, viewerBlocked), {
      found: true,
      relation: "member",
      access: "full",
      sources: "replay",
      canChallenge: false,
      blocked: true,
      presence: false,
      h2h: false,
      challengeCta: null,
    });
  });

  it("inactive or deleted target → not found for every viewer", () => {
    for (const viewer of [self, member, nonMember]) {
      assert.deepEqual(viewerProjection(viewer, { ...pub, isActive: false }), { found: false });
    }
  });
});

describe("applyAccess", () => {
  const body: PlayerPublic = {
    player: {
      username: "knightowl_88",
      displayName: "Knight Owl",
      initials: "KO",
      avatarUrl: null,
      headline: { label: "Blitz", rating: 1184 },
      bio: "Club player.",
      countryCode: "IN",
      joinedAt: "2024-08-01T00:00:00.000Z",
      visibility: "private",
      ratings: { blitz: { rating: 1184, peak: 1231, games: 40, provisional: false } },
      gamesTotal: 412,
      linked: [{ provider: "chesscom", username: "knightowl", rating: 1179 }],
      ref: pub.ref,
    },
    access: "full",
    overview: {
      defaultPool: "blitz",
      ratingHistory: null,
      recentGames: [],
      strengths: null,
      strengthsProgress: { analysed: 3, needed: 20 },
      milestones: [],
    },
    states: { newUser: false, notLinked: false },
  };

  it("limited drops bio, gamesTotal and overview and keeps name, rating, linked chips", () => {
    const limited = applyAccess(body, "limited");
    assert.equal(limited.access, "limited");
    assert.equal(limited.player.bio, null);
    assert.equal(limited.player.gamesTotal, null);
    assert.equal(limited.overview, null);
    assert.equal(limited.player.displayName, "Knight Owl");
    assert.deepEqual(limited.player.ratings, body.player.ratings);
    assert.deepEqual(limited.player.linked, body.player.linked);
  });

  it("full keeps everything", () => {
    assert.deepEqual(applyAccess(body, "full"), body);
  });
});
