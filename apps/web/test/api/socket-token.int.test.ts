/**
 * GET /api/socket-token on Postgres (phase-09 plan 7.7, 12.2 socket-token row): the `r` claim of a real viewer (the one
 * viewer statement: player_ratings LATERAL + the linked accounts' RatingsV1 + the onboarding level) equals what
 * @repo/domain/ratings `getEffectiveRatings` reads with its own statement: the stored row, else the seed rule, else
 * 1500 / 350. The members are real: P4's persona writer links Chess.com + Lichess or picks a level; the link's
 * `seed_ratings` effect (lib/accounts/effects.ts) writes the seed rows of a new link; a rated game is created by
 * `createMatchedGame` and finished by `finishGame` with the P9 rating fragment, as the socket does (rated-game.testkit). With `play-hub-v3`
 * off the same viewers get the P2 token without `r`. The token verifies with the socket's verifySocketToken.
 * Skipped unless TEST_DATABASE_URL is set (a local Docker Postgres; never Neon).
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { writeP04Persona, type LedgerKeys } from "@repo/db/seed/p04-personas";
import { parseSocketKeyRing, verifySocketToken } from "@repo/contracts/socket/token";
import { getEffectiveRatings } from "@repo/domain/ratings/getEffectiveRatings";
import type { EffectiveRating } from "@repo/game-core/rating/seed";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { deleteMembersAndGames, playRatedGame, realGameEnds } from "../../scripts/ratings/rated-game.testkit";
import { installTestDeps, noParams, request } from "../helpers/route-harness";

const url = process.env.TEST_DATABASE_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "postgres"]);
const RUN = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const KEY = randomBytes(32).toString("base64");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const LEDGER: LedgerKeys = {
  emailHash: (e) => sha(`p9-token-int\n${e.trim().toLowerCase()}`),
  handleHash: (p, u, v) => `${v ? "v:" : "u:"}${sha(`p9-token-int\n${p}:${u}`)}`,
};
const SAVED: Record<string, string | undefined> = {};

type Member = { id: bigint; googleId: string; email: string; name: string };

describe("socket token r claim (Postgres, real viewers)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  let GET: RouteHandler;
  const m: Record<"linkedSeeded" | "linkedRule" | "level" | "nothing" | "opponent", Member> = {} as never;

  async function user(tag: string): Promise<Member> {
    const n = randomBytes(3).toString("hex");
    const googleId = `user_p9tok_${RUN}_${tag}_${n}`;
    const email = `p9tok-${RUN}-${tag}-${n}@test.invalid`;
    const name = `tok_${tag}`;
    const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
      VALUES (${`c${RUN}${n}${tag}`.slice(0, 25).padEnd(25, "0")}, ${`${RUN}${n}`.slice(-12)}, ${googleId}, ${email}, ${name},
              (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    return { id: rows[0]!.id, googleId, email, name };
  }

  async function viewerOf(member: Member): Promise<Viewer> {
    const { queryViewerRecord, toViewer } = await import("@/lib/auth/viewer");
    const record = await queryViewerRecord(db, member.googleId);
    assert.ok(record);
    return toViewer(record, { now: new Date(), paywallEnabled: false, catalog: {} });
  }

  async function token(member: Member, flag: "on" | "off") {
    process.env.FLAGS_OVERRIDE = `play-hub-v3:${flag}`;
    const now = Date.now();
    const t = installTestDeps({ userId: member.googleId, viewer: await viewerOf(member), clock: now });
    try {
      const res = await GET(request("/api/socket-token"), noParams());
      assert.equal(res.status, 200);
      const body = (await res.json()) as { data: { token: string } };
      const claims = verifySocketToken(body.data.token, parseSocketKeyRing(`t1:${KEY}`), now, "test");
      assert.ok(claims, "verifies with the socket's verifySocketToken");
      return claims;
    } finally {
      t.restore();
    }
  }

  const tuple = (e: EffectiveRating) => [Math.round(e.rating), Math.round(e.rd), e.games];

  async function expectedClaim(member: Member) {
    const eff = (await getEffectiveRatings(db, [member.id])).get(member.id)!;
    return { bullet: tuple(eff.pools.BULLET), blitz: tuple(eff.pools.BLITZ), rapid: tuple(eff.pools.RAPID) };
  }

  before(async () => {
    assert.ok(LOCAL.has(new URL(url!).hostname), "a local Postgres only");
    for (const [k, v] of Object.entries({ NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", SOCKET_TOKEN_SECRET: `t1:${KEY}`, DATABASE_URL: url })) {
      SAVED[k] = process.env[k];
      process.env[k] = v;
    }
    SAVED.FLAGS_OVERRIDE = process.env.FLAGS_OVERRIDE;
    SAVED.POSTHOG_FEATURE_FLAGS_KEY = process.env.POSTHOG_FEATURE_FLAGS_KEY;
    delete process.env.POSTHOG_FEATURE_FLAGS_KEY;
    db = new PrismaClient({ datasourceUrl: url });
    ({ GET } = (await import("@/app/api/socket-token/route")) as unknown as { GET: RouteHandler });

    for (const k of ["linkedSeeded", "linkedRule", "level", "nothing", "opponent"] as const) m[k] = await user(k);
    await writeP04Persona(db, m.linkedSeeded.email, "connected-both", { now: new Date(), ledger: LEDGER });
    await writeP04Persona(db, m.linkedRule.email, "connected-both", { now: new Date(), ledger: LEDGER });
    await writeP04Persona(db, m.level.email, "connected-none-member", { now: new Date(), ledger: LEDGER });
    // The new link's after() effect (lib/accounts/effects.ts `seed_ratings`) for one of the two linked members.
    const { runLinkEffects } = await import("@/lib/accounts/effects");
    const t = installTestDeps({});
    try {
      await runLinkEffects([{ kind: "seed_ratings" }], { viewer: { id: m.linkedSeeded.id, ref: "x" }, requestId: "req_p9tok", now: new Date() });
    } finally {
      t.restore();
    }

    // One rated Blitz game of the seeded member (White wins a real game) against an opponent with nothing known.
    const end = (await realGameEnds(db)).find((g) => g.outcome === "WHITE")!;
    const game = await playRatedGame(db, db, { white: m.linkedSeeded, black: m.opponent, initialSeconds: 300, incrementSeconds: 3, end });
    assert.equal(game.rated, true);
  });

  after(async () => {
    for (const [k, v] of Object.entries(SAVED)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (!db) return;
    await deleteMembersAndGames(db, Object.values(m).map((x) => x.id));
    await db.$disconnect();
  });

  it("flag on: r equals the stored rows, else the seed rule, else 1500 / 350, for every kind of member", async () => {
    const rows = await db.$queryRaw<{ userId: bigint; pool: string; games: number }[]>(Prisma.sql`
      SELECT "userId", pool::text AS pool, games FROM player_ratings WHERE "userId" = ANY(${Object.values(m).map((x) => x.id)}::bigint[])`);
    const of = (x: Member) => rows.filter((r) => r.userId === x.id).map((r) => `${r.pool}:${r.games}`).sort();
    assert.deepEqual(of(m.linkedSeeded), ["BLITZ:1", "BULLET:0", "RAPID:0"], "seed rows from the link effect, then one rated Blitz game");
    assert.deepEqual(of(m.opponent), ["BLITZ:1"], "the opponent's first rated game wrote its row");
    assert.deepEqual(of(m.linkedRule), [], "no row: the seed rule applies in code");

    for (const k of ["linkedSeeded", "linkedRule", "level", "nothing", "opponent"] as const) {
      const claims = await token(m[k], "on");
      assert.deepEqual(claims.r, await expectedClaim(m[k]), k);
    }
    const seeded = await token(m.linkedSeeded, "on");
    assert.equal(seeded.r?.blitz?.[2], 1, "the rated game counts");
    assert.deepEqual((await token(m.linkedRule, "on")).r?.rapid, [1184, 200, 0], "Chess.com rapid 1184 over 312 games: RD 200");
    assert.deepEqual((await token(m.level, "on")).r, { bullet: [1000, 300, 0], blitz: [1000, 300, 0], rapid: [1000, 300, 0] });
    assert.deepEqual((await token(m.nothing, "on")).r, { bullet: [1500, 350, 0], blitz: [1500, 350, 0], rapid: [1500, 350, 0] });
  });

  it("flag off: the same viewers get no r claim", async () => {
    for (const k of ["linkedSeeded", "linkedRule", "level", "nothing"] as const) {
      const claims = await token(m[k], "off");
      assert.equal(claims.r, undefined, k);
    }
  });
});
