// GET /api/socket-token with the P9 `r` claim (phase-09 plan 7.7, 12.2; interface check 0.11): minted ONLY while
// `play-hub-v3` is on for the viewer, because the deployed P2 socket refuses unknown claims; with it off the token is
// byte-for-byte P2's. The claim is the viewer's effective rating per pool [rating, rd, games]; the token still verifies
// with the socket's own verifySocketToken. The Postgres half (the claim equals player_ratings, or the seed rule) is
// socket-token.int.test.ts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { parseSocketKeyRing, verifySocketToken, SocketTokenClaims } from "@repo/contracts/socket/token";
import type { EffectiveRating } from "@repo/game-core/rating/seed";
import type { RouteHandler } from "@/lib/api/route";
import { ratingClaimOf, socketRatingClaim } from "@/lib/socket-token";
import { FIXED_NOW, installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";

const KEY = randomBytes(32).toString("base64");
const SAVED: Record<string, string | undefined> = {};
const SET = {
  NEXT_PUBLIC_APP_ENV: "test",
  ALLOW_TEST_HOOKS: "1",
  SOCKET_TOKEN_SECRET: `t1:${KEY}`,
  POSTHOG_FEATURE_FLAGS_KEY: undefined,
  FLAGS_OVERRIDE: undefined,
};

function eff(pool: EffectiveRating["pool"], rating: number, rd: number, games: number, source: EffectiveRating["source"]): EffectiveRating {
  return { pool, rating, rd, volatility: 0.06, games, peak: null, seededFrom: null, updatedAt: null, source };
}
const RATINGS = [eff("BULLET", 1102.4, 88.6, 3, "row"), eff("BLITZ", 1184.5, 62.2, 42, "row"), eff("RAPID", 1320, 250, 0, "seed")];

describe("GET /api/socket-token: the r claim follows play-hub-v3", () => {
  let GET: RouteHandler;

  before(async () => {
    for (const [k, v] of Object.entries(SET)) {
      SAVED[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    ({ GET } = (await import("@/app/api/socket-token/route")) as unknown as { GET: RouteHandler });
  });

  after(() => {
    for (const [k, v] of Object.entries(SAVED)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function mint(flags: string | undefined, ratings: readonly EffectiveRating[] | null = RATINGS) {
    if (flags === undefined) delete process.env.FLAGS_OVERRIDE;
    else process.env.FLAGS_OVERRIDE = flags;
    const viewer = { ...viewerFixture({ ref: "cviewer00000000000000000000" }), ...(ratings ? { ratings } : {}) };
    const t = installTestDeps({ userId: "user_1", viewer });
    try {
      const res = await GET(request("/api/socket-token"), noParams());
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const body = (await res.json()) as { data: { token: string; expiresAt: number } };
      const claims = verifySocketToken(body.data.token, parseSocketKeyRing(`t1:${KEY}`), FIXED_NOW, "test");
      assert.ok(claims, "the token verifies with the socket's own function");
      return { claims, raw: JSON.parse(Buffer.from(body.data.token.split(".")[0]!, "base64url").toString("utf8")) as Record<string, unknown> };
    } finally {
      t.restore();
    }
  }

  it("flag off (the default): no r claim, the P2 claim set exactly", async () => {
    const { claims, raw } = await mint(undefined);
    assert.equal(claims.r, undefined);
    assert.deepEqual(Object.keys(raw).sort(), ["ent", "env", "exp", "iat", "kid", "name", "role", "sub", "v"]);
    const off = await mint("play-hub-v3:off");
    assert.equal(off.claims.r, undefined);
    // What the deployed P2 socket accepts: the same strict schema without the P9 key.
    assert.equal(SocketTokenClaims.omit({ r: true }).strict().safeParse(off.raw).success, true);
  });

  it("flag on: r = [rating, rd, games] per pool from the viewer's effective ratings (rounded)", async () => {
    const { claims } = await mint("play-hub-v3:on");
    assert.deepEqual(claims.r, { bullet: [1102, 89, 3], blitz: [1185, 62, 42], rapid: [1320, 250, 0] });
    // A P2 socket would refuse this token: the reason the claim waits for the flag (interface check 0.11).
    const { raw } = await mint("play-hub-v3:on");
    assert.equal(SocketTokenClaims.omit({ r: true }).strict().safeParse(raw).success, false);
  });

  it("flag on but a viewer without ratings (a hand-built record): no r", async () => {
    const { claims } = await mint("play-hub-v3:on", null);
    assert.equal(claims.r, undefined);
  });

  it("ratingClaimOf clamps into the claim's bounds; socketRatingClaim uses the caller's flags without a read", async () => {
    assert.deepEqual(ratingClaimOf([eff("BLITZ", 3999.6, 1200, 7, "row")]), { blitz: [4000, 1000, 7] });
    const viewer = { ...viewerFixture(), ratings: RATINGS };
    assert.equal(await socketRatingClaim(viewer, { "play-hub-v3": false }), null);
    assert.deepEqual(await socketRatingClaim(viewer, { "play-hub-v3": true }), ratingClaimOf(RATINGS));
  });
});
