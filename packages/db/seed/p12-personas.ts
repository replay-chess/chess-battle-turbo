// Phase 12 persona writer (phase-12 plan 6.9 persona part; testing X4; interface check D-C): puts one P12 state
// (./p12-persona-states.ts) on a pool user. Called by apps/web/scripts/dev/personas.ts after its guards (the Neon dev
// endpoint or a local Postgres; pool users and S only), after P1's billing UPDATE, the P3-P10 states and the Clerk
// claim sync, and by the integration test (packages/db/test/m12.int.test.ts) on a local Postgres. Carries its own
// guards too: a shared e2e letter (A–R) is refused, pool users 17-24 (the staging seed) are refused, the ADMIN role is
// written only to pool users 01-04 on a loopback Postgres (`p12TargetRefusal`), and the user-count tripwire runs before
// any write.
//
// A reset:
//   1. `clearP12State` (every reset, before the claim sync): users.role back to USER, so a pool user leased as
//      p12-admin earlier never stays an admin and its Clerk claim is synced as USER;
//   2. `writeP12Persona` (P12 personas, after the claim sync): users.role = the persona's role. One transaction, the
//      users row locked first, so two resets never interleave.
// Idempotent: a second run changes nothing.
import { Prisma, type PrismaClient } from "#generated";
import { MAX_TARGET_USERS } from "../prisma/seed-guards";
import { getP12PersonaState, p12TargetRefusal, type P12PersonaName, type P12Role } from "./p12-persona-states";
import { checkTripwire, SeedGuardError } from "./target";
import { SHARED_LETTER_EMAIL } from "./writer";

const TX_TIMEOUT_MS = 20_000;

export interface P12WriteOptions {
  /** The pool slot of `email` (`S` for the persona user): the admin persona needs 01-04. */
  slot: number | "S";
  /** The host of the target database (personas.ts passes the one its guard accepted). ADMIN needs a loopback host. */
  targetHost: string;
  log?: (line: string) => void;
}

export interface P12ClearReport {
  /** true when the user was an ADMIN (or any role other than USER) and is USER again. */
  roleReset: boolean;
}

export interface P12PersonaReport {
  persona: P12PersonaName;
  userId: bigint;
  userRef: string;
  role: P12Role;
}

type Tx = Prisma.TransactionClient;

function refuseShared(email: string): void {
  if (SHARED_LETTER_EMAIL.test(email)) {
    throw new SeedGuardError(`refusing: ${email} is a shared e2e user; personas run on pool users or S`);
  }
}

async function lockUser(tx: Tx, email: string): Promise<{ id: bigint; ref: string; role: string }> {
  const rows = await tx.$queryRaw<{ id: bigint; ref: string; role: string }[]>(
    Prisma.sql`SELECT id, "referenceId" AS ref, role::text AS role FROM users WHERE email = ${email} FOR UPDATE`,
  );
  const row = rows[0];
  if (!row) throw new SeedGuardError(`no users row for ${email}; provision it first`);
  return row;
}

/** Every reset: users.role back to USER (the only users column a P12 persona writes). */
export async function clearP12State(db: PrismaClient, email: string, opts: { log?: (line: string) => void } = {}): Promise<P12ClearReport> {
  refuseShared(email);
  await checkTripwire(db, MAX_TARGET_USERS);
  const roleReset = await db.$transaction(
    async (tx) => {
      const u = await lockUser(tx, email);
      if (u.role === "USER") return false;
      await tx.$executeRaw(Prisma.sql`
        UPDATE users SET role = 'USER'::"Role", "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE id = ${u.id}`);
      return true;
    },
    { timeout: TX_TIMEOUT_MS },
  );
  if (roleReset) opts.log?.("[personas] p12 cleared: role back to USER");
  return { roleReset };
}

/** Applies a P12 persona to `email` exactly (after the reset's Clerk claim sync). Idempotent. */
export async function writeP12Persona(db: PrismaClient, email: string, personaName: string, opts: P12WriteOptions): Promise<P12PersonaReport> {
  refuseShared(email);
  const state = getP12PersonaState(personaName);
  const refusal = p12TargetRefusal(state, opts.slot, opts.targetHost);
  if (refusal) throw new SeedGuardError(`refusing: ${refusal}`);
  await checkTripwire(db, MAX_TARGET_USERS);
  const report = await db.$transaction(
    async (tx) => {
      const u = await lockUser(tx, email);
      if (u.role !== state.role) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE users SET role = ${state.role}::"Role", "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE id = ${u.id}`);
      }
      return { persona: state.name, userId: u.id, userRef: u.ref, role: state.role };
    },
    { timeout: TX_TIMEOUT_MS },
  );
  opts.log?.(`[personas] p12 ${report.persona}: role ${report.role} (local database only)`);
  return report;
}
