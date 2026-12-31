/**
 * Mints the queue-socket k6 manifest (phase-09 plan §12.10): N members, one per VU, and a protocol-v2 socket token
 * for each with the target server's SOCKET_TOKEN_SECRET. k6 never holds a key. Tokens live 15 minutes: run right
 * before k6.
 *
 *   cd apps/web && set -a && . ./.env.test && set +a && cd ../../perf/k6
 *   npx tsx setup/queue-manifest.ts --users 200 --ws ws://localhost:3902 --env test --out setup/queue-manifest.json
 *
 * Players: perf members `perf-queue-<n>@perf.replaychess.invalid` (n = 1…N), created on the target database when
 * missing (an active membership for 30 days, onboarded; no Clerk account: the socket trusts only the token), or
 * --users-from <email|ref,…> to use existing members instead. Each token carries the `r` claim from the member's
 * `player_ratings` rows (the seed rule's 1500 / 350 when there is none), as the web mints it while `play-hub-v3` is on,
 * so `queue:join` pairs without a database read. Guards: the database must be a local Postgres or the Neon dev
 * endpoint (assertFixtureTarget); --env must match the socket's APP_ENV and is never production. The output holds live
 * tokens: it is gitignored (perf/k6/setup/*.json) and never printed.
 */
import { writeFileSync } from "node:fs";
import { mintSocketToken, parseSocketKeyRing, type RatingClaim } from "../../../packages/contracts/src/socket/token.ts";
import { PrismaClient } from "../../../packages/db/src/index.ts";
import { RATING_DEFAULTS } from "../../../packages/game-core/src/rating/seed.ts";
import { assertFixtureTarget, resolveFixtureUser } from "../../../apps/web/scripts/dev/seed-game-fixtures.ts";

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : fallback;
  if (v === undefined) throw new Error(`--${name} is required`);
  return v;
}

const CLAIM_KEY = { BULLET: "bullet", BLITZ: "blitz", RAPID: "rapid" } as const;

type Member = { id: bigint; ref: string; name: string };

async function perfMembers(db: PrismaClient, count: number): Promise<Member[]> {
  const until = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  const out: Member[] = [];
  for (let n = 1; n <= count; n++) {
    const email = `perf-queue-${n}@perf.replaychess.invalid`;
    const u = await db.user.upsert({
      where: { email },
      update: { subscriptionStatus: "active", currentPeriodEnd: until, isActive: true },
      create: {
        email,
        name: `Perf Queue ${n}`,
        code: `perfq${String(n).padStart(5, "0")}`,
        googleId: `perf-queue-${n}`,
        onboarded: true,
        plan: "monthly",
        subscriptionStatus: "active",
        currentPeriodEnd: until,
      },
      select: { id: true, referenceId: true, name: true },
    });
    out.push({ id: u.id, ref: u.referenceId, name: u.name });
  }
  return out;
}

async function ratingClaim(db: PrismaClient, userId: bigint): Promise<RatingClaim> {
  const rows = await db.$queryRaw<{ pool: keyof typeof CLAIM_KEY; rating: number; rd: number; games: number }[]>`
    SELECT pool::text AS pool, rating, rd, games FROM player_ratings WHERE "userId" = ${userId}`;
  const claim: RatingClaim = {};
  for (const pool of Object.keys(CLAIM_KEY) as (keyof typeof CLAIM_KEY)[]) {
    const row = rows.find((r) => r.pool === pool);
    claim[CLAIM_KEY[pool]] = row
      ? [Math.round(row.rating), Math.round(row.rd), Number(row.games)]
      : [RATING_DEFAULTS.rating, RATING_DEFAULTS.rd, 0];
  }
  return claim;
}

async function main() {
  const count = Number(arg("users", "200"));
  const wsUrl = arg("ws", "ws://localhost:3002");
  const env = arg("env", "test") as "test" | "dev" | "local";
  const out = arg("out", "setup/queue-manifest.json");
  if (!["test", "dev", "local"].includes(env)) throw new Error("--env must be test, dev or local (never production)");
  const keys = parseSocketKeyRing(process.env.SOCKET_TOKEN_SECRET);
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  console.log(`[queue-manifest] database ${assertFixtureTarget(url)}; ${count} members; socket ${wsUrl}`);

  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const members = process.argv.includes("--users-from")
      ? await Promise.all(arg("users-from").split(",").filter(Boolean).map((u) => resolveFixtureUser(db, u)))
      : await perfMembers(db, count);
    const now = Date.now();
    const ent = Math.floor(now / 1000) + 30 * 24 * 3600;
    const users = [];
    for (const m of members) {
      const r = await ratingClaim(db, BigInt(m.id));
      users.push({ ref: m.ref, token: mintSocketToken({ sub: m.ref, env, ent, role: "user", name: m.name.slice(0, 40), r }, keys, now).token });
    }
    writeFileSync(out, JSON.stringify({ wsUrl, expiresAt: Math.floor(now / 1000) + 15 * 60, users }), { mode: 0o600 });
    console.log(`[queue-manifest] wrote ${users.length} members to ${out} (tokens not shown)`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
