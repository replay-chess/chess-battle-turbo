/**
 * check-challenge-code (fix-r3, staging 2026-12-04 item 15: `/join/SEEDEXP1` reads "This Game Doesn't Exist" on dev,
 * while a truly expired row renders "This Link Has Expired"; the question is whether the seed row exists on dev).
 * READ-ONLY: one SELECT by code, no write, no audit row.
 *
 *   DATABASE_URL=<the dev branch's URL> npx tsx scripts/qa/check-challenge-code.ts [CODE]     (default SEEDEXP1)
 *
 * Takes DATABASE_URL (or DIRECT_URL) from the environment only, never from an env file. Refuses every host but the Neon
 * dev endpoint (@repo/db/seed-guards DEV_HOST_ALLOWLIST) and a local Postgres, before connecting. Prints the host, then
 * only whether a challenge with that code exists, its status, whether it is past its expiry and its creation day.
 * Never a URL, an id or a user.
 */
import { Prisma, PrismaClient } from "@repo/db";
import { SeedGuardError, hostOf, isDevHost } from "@repo/db/seed-guards";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres"]);
const CODE = /^[A-Z0-9]{4,16}$/;

/** The host check (before any connection): the dev endpoint or a local Postgres, nothing else. */
export function assertReadableHost(url: string | undefined): string {
  const host = hostOf(url);
  if (LOCAL_HOSTS.has(host) || isDevHost(host)) return host;
  throw new SeedGuardError(`refusing: ${host} is not the Neon dev endpoint or a local Postgres (this check never reads production)`);
}

export type ChallengeCheck = { exists: false } | { exists: true; status: string; pastExpiry: boolean; createdDay: string };

/** The one-line report. Pure. */
export function describeCheck(code: string, c: ChallengeCheck): string {
  if (!c.exists) return `${code}: no challenge with this code (the page shows "This Game Doesn't Exist").`;
  return `${code}: exists · status ${c.status} · ${c.pastExpiry ? "past its expiry" : "not past its expiry"} · created ${c.createdDay}`;
}

export function challengeCheckSql(code: string): Prisma.Sql {
  return Prisma.sql`SELECT status::text AS status, ("expiresAt" < (now() AT TIME ZONE 'UTC')) AS "pastExpiry",
      to_char("createdAt", 'YYYY-MM-DD') AS "createdDay"
    FROM challenges WHERE code = ${code} LIMIT 1`;
}

async function main(): Promise<void> {
  const code = (process.argv[2] ?? "SEEDEXP1").trim().toUpperCase();
  if (!CODE.test(code)) throw new SeedGuardError("refusing: the code must be 4–16 letters or digits");
  const url = process.env.DATABASE_URL || process.env.DIRECT_URL;
  const host = assertReadableHost(url);
  console.log(`host ${host}`);
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const rows = await db.$queryRaw<{ status: string; pastExpiry: boolean; createdDay: string }[]>(challengeCheckSql(code));
    const row = rows[0];
    console.log(describeCheck(code, row ? { exists: true, status: row.status, pastExpiry: row.pastExpiry, createdDay: row.createdDay } : { exists: false }));
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && /check-challenge-code\.ts$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error(err instanceof SeedGuardError ? err.message : `failed: ${(err as Error).name}`);
    process.exitCode = 1;
  });
}
