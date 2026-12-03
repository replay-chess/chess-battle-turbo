/**
 * Shared rules of the Phase 10 backfills (phase-10 plan 6.9; build plan WP0-SCHEMA): usernames.ts (B8),
 * prefs-derived.ts (B12), participant-names.ts (B13), milestones-initial.ts (B14).
 *
 *   - a dry run by default (counts and the verification, nothing written); `--apply` writes; keyset batches of 500 by
 *     id (./p04-common.ts `eachBatch`); each script idempotent through its predicate, so a second `--apply` changes 0;
 *   - the database URL comes from the shell only (DIRECT_URL, else DATABASE_URL); no env file is read;
 *   - the host must be in BACKFILL_ALLOWED_HOSTS (comma-separated exact host names); unset, loopback only (stage A runs
 *     on the throwaway Docker Postgres; stage B sets it for the Neon dev branch) — ./p08-common.ts `assertP8Host`;
 *   - one audit_logs row per applied run: category SYSTEM, action `backfill.<name>`, meta = counts only;
 *   - every script ends with its verification query (plan 6.9 "Verify"); `--apply` exits 1 when it is not clean.
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { audit, type AuditMetaValue } from "../../lib/audit";
import type { BackfillDb } from "./p04-common";

export { BATCH_SIZE, eachBatch, isEntryPoint, reportFailure, type BackfillDb } from "./p04-common";
export { SeedGuardError } from "./p08-common";

/**
 * Restricts a backfill to these users (the integration tests: their database is shared with other suites). The CLI
 * never passes one: a real run covers the whole table.
 */
export function scopeSql(column: Prisma.Sql, scope: readonly bigint[] | undefined): Prisma.Sql {
  return scope ? Prisma.sql`AND ${column} = ANY(${[...scope]}::bigint[])` : Prisma.empty;
}

export type P10BackfillName = "usernames" | "prefs_derived" | "participant_names" | "milestones_initial" | "consent_choice";

/** One audit_logs row for an applied run (meta: counts only; never a name, handle or email). */
export async function recordP10Backfill(db: BackfillDb, name: P10BackfillName, meta: Record<string, AuditMetaValue>): Promise<void> {
  await audit(db, { category: "SYSTEM", action: `backfill.${name}`, actorKind: "SYSTEM", targetType: "backfill", targetId: name, meta });
}

/** The result every P10 backfill returns (and prints): what it found, what it changed, and its verification. */
export interface P10BackfillResult {
  name: P10BackfillName;
  apply: boolean;
  /** Rows matching the predicate when the run started. */
  candidates: number;
  /** Rows written (0 in a dry run). */
  changed: number;
  batches: number;
  /** Rows the verification query found wrong (0 = clean). In a dry run it reflects the database as it is. */
  verifyFailures: number;
}

/** Runs one backfill as a CLI: guards, the run, the audit row, the summary, exit code 1 on a dirty --apply. */
export async function runP10Cli(
  tool: string,
  argv: readonly string[],
  run: (db: PrismaClient, opts: { apply: boolean; now: Date; log: (line: string) => void }) => Promise<P10BackfillResult>,
): Promise<P10BackfillResult> {
  const { parseP8Args, openP8Db } = await import("./p08-common");
  const cli = parseP8Args(argv);
  const log = (line: string) => console.log(line);
  const { db } = await openP8Db(log);
  try {
    const result = await run(db, { apply: cli.apply, now: new Date(), log });
    log(
      `${tool}: ${result.apply ? "applied" : "dry run"}; candidates ${result.candidates}, changed ${result.changed} in ${result.batches} batch(es); ` +
        `verification ${result.verifyFailures === 0 ? "clean" : `${result.verifyFailures} row(s) still wrong`}`,
    );
    if (result.apply && result.verifyFailures > 0) process.exitCode = 1;
    return result;
  } finally {
    await db.$disconnect();
  }
}
