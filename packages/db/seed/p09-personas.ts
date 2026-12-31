// Phase 9 persona writer (phase-09 plan 6.8): applies a P9 state (./p09-persona-states.ts) to one pool user. Called by
// apps/web/scripts/dev/personas.ts after its guards (dev endpoint or a local Postgres; pool users and S only), and by the
// tests on a local Postgres. Carries its own guards too: a shared e2e letter (A–R) is refused, and the user-count
// tripwire runs before any write. One transaction; the user row is locked first, so two resets never interleave.
//
// Removes, for that member only: the challenge links they created (the rows they accepted belong to other creators and
// stay; their acceptedById is the member), their player_ratings rows and their POSITION shares. The games are P3's writer's
// job (`clearMemberGames`, when the state says `clearGames`), which runs before this.
import type { PrismaClient } from "#generated";
import { Prisma } from "#generated";
import { MAX_TARGET_USERS } from "../prisma/seed-guards";
import { getP09PersonaState, type P09PersonaName } from "./p09-persona-states";
import { checkTripwire, SeedGuardError } from "./target";
import { SHARED_LETTER_EMAIL } from "./writer";

const TX_TIMEOUT_MS = 20_000;

export interface P09PersonaReport {
  persona: P09PersonaName;
  userId: bigint;
  challenges: number;
  ratings: number;
  positionShares: number;
}

type Tx = Prisma.TransactionClient;

async function lockUser(tx: Tx, email: string): Promise<bigint> {
  const rows = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE email = ${email} FOR UPDATE`);
  const row = rows[0];
  if (!row) throw new SeedGuardError(`no users row for ${email}; provision it first`);
  return row.id;
}

/** Applies a P9 persona to `email` exactly. Idempotent: a second run removes nothing more. */
export async function writeP09Persona(
  db: PrismaClient,
  email: string,
  personaName: string,
  opts: { log?: (line: string) => void } = {},
): Promise<P09PersonaReport> {
  if (SHARED_LETTER_EMAIL.test(email)) {
    throw new SeedGuardError(`refusing: ${email} is a shared e2e user; personas run on pool users or S`);
  }
  const state = getP09PersonaState(personaName);
  await checkTripwire(db, MAX_TARGET_USERS);
  const report = await db.$transaction(
    async (tx) => {
      const userId = await lockUser(tx, email);
      const challenges = state.clear.challenges
        ? await tx.$executeRaw(Prisma.sql`DELETE FROM challenges WHERE "creatorId" = ${userId}`)
        : 0;
      const ratings = state.clear.ratings ? await tx.$executeRaw(Prisma.sql`DELETE FROM player_ratings WHERE "userId" = ${userId}`) : 0;
      const positionShares = state.clear.positionShares
        ? await tx.$executeRaw(Prisma.sql`DELETE FROM shares WHERE "ownerId" = ${userId} AND kind = 'POSITION'`)
        : 0;
      return { persona: state.name, userId, challenges, ratings, positionShares };
    },
    { timeout: TX_TIMEOUT_MS },
  );
  opts.log?.(
    `[personas] p9 ${report.persona}: removed ${report.challenges} challenge link(s), ${report.ratings} rating row(s), ` +
      `${report.positionShares} position share(s)`,
  );
  return report;
}
