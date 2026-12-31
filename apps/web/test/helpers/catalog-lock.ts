// CI's integration job runs every *.int.test.ts against ONE database, files in parallel (P8 signatures §8). The P8 suites
// that commit a temporary catalogue change (a position's availableFrom or verifiedAt, a hidden legend, a lesson's
// publication) and the ones that compare a whole catalogue list with SQL take this lock around that test, so none of
// them sees another's temporary row. A transaction-scoped advisory lock: released when the test ends, even when it
// throws, and held on its own pooled connection (the code under test keeps using the app's client). Changes made inside
// a rolled-back transaction are never visible to other sessions and need no lock.
import { Prisma } from "@repo/db";

/** pg_advisory_xact_lock key of the P8 catalogue (any bigint no other suite uses: "P8" + "CAT"). */
export const P8_CATALOG_LOCK_KEY = 8_0367_0084n;

type Lockable = {
  $transaction<R>(fn: (tx: Prisma.TransactionClient) => Promise<R>, options?: { maxWait?: number; timeout?: number }): Promise<R>;
};

export async function withCatalogLock<T>(db: Lockable, fn: () => Promise<T>): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(${P8_CATALOG_LOCK_KEY})`);
      return fn();
    },
    { maxWait: 120_000, timeout: 300_000 },
  );
}

/**
 * Holds the lock from a suite's `before()` until the returned release is awaited in its `after()`: for a suite whose every
 * test needs the catalogue as seeded (legend games start from the practice set). Never call withCatalogLock inside such
 * a suite (the lock is held by another connection, so it would wait for the suite itself).
 */
export async function holdCatalogLock(db: Lockable): Promise<() => Promise<void>> {
  let release!: () => void;
  let ready!: () => void;
  const acquired = new Promise<void>((r) => (ready = r));
  const held = db.$transaction(
    async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(${P8_CATALOG_LOCK_KEY})`);
      ready();
      await new Promise<void>((r) => (release = r));
    },
    { maxWait: 120_000, timeout: 600_000 },
  );
  await Promise.race([acquired, held]);
  return async () => {
    release();
    await held;
  };
}
