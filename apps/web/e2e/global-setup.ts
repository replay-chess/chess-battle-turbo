import { clerkSetup } from "@clerk/testing/playwright";
import { FullConfig } from "@playwright/test";
import type { PrismaClient } from "@repo/db";
import { assertFixtureHealth } from "./fixtures/health";
import { assertLocalE2eDatabases } from "./fixtures/remote-db-guard";
import { POOL_SLOTS_PER_WORKER } from "./fixtures/users";
import { clearReadOnlyTrialLedger, ensurePoolRows, entitleSharedMembers, restoreReadOnlyUsers } from "./scripts/provision-test-users";
import { sweepThrowawayUsers } from "./scripts/sweep-throwaway-users";

// Global setup (phase-01 plan §12.0, CT X3/X4):
// 1. run lock: one E2E run at a time on the shared dev database;
// 2. re-entitle the shared members A–P (idempotent upsert), restore the read-only Q and R, rows and Clerk claims, and
//    create the missing rows of the pool users this run's workers can lease;
// 3. fixture health: fail clearly when A–P, Q or R drifted;
// 4. sweep throwaway Clerk users older than 2 h, fail near the Clerk user cap.
// Escape hatches for local debugging (never in CI): E2E_SKIP_RUN_LOCK=1,
// E2E_SKIP_ENTITLE=1, E2E_SKIP_HEALTH=1, E2E_SWEEP=0.
// Step 0, before anything: every database URL must be on a loopback host unless E2E_ALLOW_REMOTE_DB=1 (the
// workflows that test the deployed dev site, an owner's deliberate run). regression: e2e-global-setup-reached-neon
// (P9 WP-D / WP-L ran this file against the Neon dev branch of .env.test). playwright.config.ts checks it too.

const RUN_LOCK_KEY = "rc-e2e-dev";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function dbUrl(): string | undefined {
  return process.env.DIRECT_URL || process.env.DATABASE_URL;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** One connection, so the session-level advisory lock and its release use the same session. */
function singleConnection(url: string): string {
  const u = new URL(url);
  u.searchParams.set("connection_limit", "1");
  return u.toString();
}

async function newClient(url: string): Promise<PrismaClient> {
  const { PrismaClient } = await import("@repo/db");
  return new PrismaClient({ datasourceUrl: url });
}

/**
 * Takes pg_try_advisory_lock(hashtext('rc-e2e-dev')) on the dev DIRECT_URL and
 * keeps the connection open for the whole run. CI jobs on Docker Postgres
 * (localhost) skip it: each job has its own database.
 */
async function takeRunLock(url: string): Promise<(() => Promise<void>) | null> {
  if (LOCAL_HOSTS.has(hostOf(url)) || process.env.E2E_SKIP_RUN_LOCK === "1") return null;
  const db = await newClient(singleConnection(url));
  const [row] = await db.$queryRaw<Array<{ locked: boolean }>>`
    SELECT pg_try_advisory_lock(hashtext(${RUN_LOCK_KEY})) AS locked`;
  if (!row?.locked) {
    await db.$disconnect();
    throw new Error(
      "Another E2E run holds the dev database (advisory lock rc-e2e-dev): the owner's run, nightly or post-deploy. " +
        "Wait for it to finish, or set E2E_SKIP_RUN_LOCK=1 if you are sure no other run is active.",
    );
  }
  console.log(`[global-setup] run lock taken on ${hostOf(url)}`);
  return async () => {
    try {
      await db.$queryRaw`SELECT pg_advisory_unlock(hashtext(${RUN_LOCK_KEY}))`;
    } finally {
      await db.$disconnect();
    }
  };
}

export default async function globalSetup(config: FullConfig) {
  assertLocalE2eDatabases();
  const letters = "ABCDEFGHIJKLMNOP".split("");
  const required = letters.flatMap((l) => [`E2E_USER_${l}_EMAIL`, `E2E_USER_${l}_PASSWORD`]);
  // E2E_PUBLIC_ONLY=1 runs only the signed-out specs (no Clerk test users needed).
  if (process.env.E2E_PUBLIC_ONLY === "1") {
    if (process.env.CLERK_SECRET_KEY) await clerkSetup();
    return;
  }
  for (const key of required) {
    if (!process.env[key]) {
      throw new Error(`Missing required env var: ${key}. Create apps/web/.env.test with test credentials.`);
    }
  }
  await clerkSetup();

  const url = dbUrl();
  if (!url) throw new Error("DATABASE_URL / DIRECT_URL is not set; source apps/web/.env.test (never production).");
  const ci = Boolean(process.env.CI);

  const releaseLock = await takeRunLock(url);
  try {
    const db = await newClient(url);
    try {
      if (process.env.E2E_SKIP_ENTITLE !== "1" || ci) {
        const n = await entitleSharedMembers(db);
        console.log(`[global-setup] entitled ${n} shared members (A–P)`);
        // The read-only Q and R too: their rows and their Clerk claims. The claims live in the one Clerk development
        // instance every database shares, so another run's database can leave R "not onboarded" there; since the session
        // token carries the `md` claim, middleware then sends R to /onboarding instead of /pricing (regression:
        // paywall-r-stale-claims, paywall.spec T10: "/home: to the pricing page", got /onboarding).
        await restoreReadOnlyUsers(db);
        await clearReadOnlyTrialLedger(db);
        const pool = await ensurePoolRows(db, config.workers * POOL_SLOTS_PER_WORKER);
        if (pool) console.log(`[global-setup] created ${pool} persona pool row(s)`);
      }
      if (process.env.E2E_SKIP_HEALTH !== "1" || ci) {
        const warnings = await assertFixtureHealth(db);
        for (const w of warnings) console.warn(`[global-setup] fixture warning: ${w}`);
      }
    } finally {
      await db.$disconnect();
    }

    if (process.env.E2E_SWEEP !== "0" || ci) {
      await sweepThrowawayUsers({ log: (l) => console.log(`[global-setup] ${l}`) });
    }
  } catch (err) {
    await releaseLock?.();
    throw err;
  }

  // Playwright runs the returned function as global teardown.
  return async () => {
    await releaseLock?.();
  };
}
