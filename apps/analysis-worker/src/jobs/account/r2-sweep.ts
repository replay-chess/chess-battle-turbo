// R2_SWEEP (phase-10 plan §7.8; priority HOUSEKEEPING, dedupe cron:R2_SWEEP:<date>, armed by the p10-housekeeping
// slice): the storage backstop, once a day.
//
//   1. Expired exports: READY `data_export_jobs` rows past `expiresAt` (the partial `data_export_jobs_ready_idx`),
//      R2_SWEEP_BATCH a run → the archive deleted from R2_PRIVATE_BUCKET, the row EXPIRED with `r2Key` cleared (the
//      download route answers 410 from the row alone; the bucket's 8-day lifecycle rule is the second backstop).
//   2. Orphaned avatars: objects under `avatars/` in R2_BUCKET older than AVATAR_ORPHAN_AGE_MS that no
//      `users."avatarKey"` names (a replaced avatar whose `after()` delete failed, an upload never saved), at most
//      R2_SWEEP_BATCH deletions a run from at most R2_SWEEP_SCAN listed keys.
//   3. Orphaned exports: objects under `exports/` in R2_PRIVATE_BUCKET older than EXPORT_ORPHAN_AGE_MS that no
//      `data_export_jobs."r2Key"` names (an archive whose member deleted the account mid-build and whose discard in
//      EXPORT_BUILD failed), with the same per-run caps as the avatars (verify-1 C2's backstop).
// Without R2 credentials the expired rows are still marked (nothing to delete) and the avatar scan is skipped. An R2
// failure throws (the runner retries; 2 attempts, then tomorrow's row).
import { stmt, type Statement } from "../../db/client";
import { doneStatement, lockGuardStatement } from "../../queue/outcome";
import { deleteObjects, listObjects, r2Client } from "../../r2/client";
import { throwIfAborted, type JobHandler } from "../types";
import type { AccountDeps } from "./deps";

/** Rows / deletions per run (plan §7.8 "1,000 per run"). */
export const R2_SWEEP_BATCH = 1_000;
/** Avatar keys listed per run at most. */
export const R2_SWEEP_SCAN = 10_000;
/** An unreferenced avatar younger than this may be an upload whose profile save is still in flight. */
export const AVATAR_ORPHAN_AGE_MS = 24 * 3_600_000;

/** An export younger than this may still be on its way to READY (the build's job timeout is far shorter). */
export const EXPORT_ORPHAN_AGE_MS = 24 * 3_600_000;

export interface R2SweepOptions {
  batch?: number;
}

export function expiredExportsStatement(limit: number): Statement {
  return stmt(
    `SELECT id::text AS id, "r2Key" FROM data_export_jobs
      WHERE status = 'READY' AND "expiresAt" <= (now() AT TIME ZONE 'UTC')
      ORDER BY "expiresAt" LIMIT $1`,
    [limit],
  );
}

export function markExpiredStatement(ids: readonly string[]): Statement {
  return stmt(
    `UPDATE data_export_jobs SET status = 'EXPIRED', "r2Key" = NULL
      WHERE id = ANY($1::bigint[]) AND status = 'READY' RETURNING id::text AS id`,
    [[...ids]],
  );
}

export function referencedAvatarsStatement(keys: readonly string[]): Statement {
  return stmt(`SELECT "avatarKey" AS key FROM users WHERE "avatarKey" = ANY($1::text[])`, [[...keys]]);
}

export function referencedExportsStatement(keys: readonly string[]): Statement {
  return stmt(`SELECT "r2Key" AS key FROM data_export_jobs WHERE "r2Key" = ANY($1::text[])`, [[...keys]]);
}

/** Keys under `prefix` older than `ageMs` that `referenced` (one statement per `batch` keys) does not name. */
async function unreferencedKeys(
  ctx: Parameters<JobHandler<"R2_SWEEP">["run"]>[0],
  client: ReturnType<typeof r2Client>,
  bucket: string,
  prefix: string,
  ageMs: number,
  batch: number,
  referenced: (keys: readonly string[]) => Statement,
): Promise<{ scanned: number; keys: string[] }> {
  const cutoff = ctx.clock.now() - ageMs;
  const old: string[] = [];
  let scanned = 0;
  for await (const o of listObjects(client, bucket, prefix, { limit: R2_SWEEP_SCAN, signal: ctx.signal })) {
    scanned++;
    if (o.lastModified && o.lastModified.getTime() < cutoff) old.push(o.key);
  }
  const named = new Set<string>();
  for (let i = 0; i < old.length; i += batch) {
    for (const r of await ctx.db.query(referenced(old.slice(i, i + batch)))) named.add(String(r.key));
  }
  return { scanned, keys: old.filter((k) => !named.has(k)).slice(0, batch) };
}

export function r2SweepHandler(deps: AccountDeps, opts: R2SweepOptions = {}): JobHandler<"R2_SWEEP"> {
  const batch = opts.batch ?? R2_SWEEP_BATCH;
  return {
    kind: "R2_SWEEP",
    async run(ctx) {
      const r2 = deps.settings.r2;
      const client = r2 ? r2Client(r2) : null;

      // 1. Expired exports.
      const expired = (await ctx.db.query(expiredExportsStatement(batch))) as { id: string; r2Key: string | null }[];
      let exportObjects = 0;
      if (client && r2?.privateBucket) {
        const keys = expired.map((e) => e.r2Key).filter((k): k is string => !!k && k.startsWith("exports/"));
        exportObjects = await deleteObjects(client, r2.privateBucket, keys, ctx.signal);
      }
      throwIfAborted(ctx.signal);

      // 2. Orphaned avatars.
      let scanned = 0;
      let orphans = 0;
      if (client && r2?.bucket) {
        const found = await unreferencedKeys(ctx, client, r2.bucket, "avatars/", AVATAR_ORPHAN_AGE_MS, batch, referencedAvatarsStatement);
        scanned = found.scanned;
        throwIfAborted(ctx.signal);
        orphans = await deleteObjects(client, r2.bucket, found.keys, ctx.signal);
      }

      // 3. Orphaned exports.
      let orphanExports = 0;
      if (client && r2?.privateBucket) {
        const found = await unreferencedKeys(ctx, client, r2.privateBucket, "exports/", EXPORT_ORPHAN_AGE_MS, batch, referencedExportsStatement);
        throwIfAborted(ctx.signal);
        orphanExports = await deleteObjects(client, r2.privateBucket, found.keys, ctx.signal);
      }

      const result = {
        expired: expired.length,
        exportObjects,
        avatarsScanned: scanned,
        orphansDeleted: orphans,
        orphanExportsDeleted: orphanExports,
        r2: client ? "configured" : "off",
      };
      await ctx.db.batch([
        lockGuardStatement(ctx.job.id, ctx.me),
        ...(expired.length ? [markExpiredStatement(expired.map((e) => e.id))] : []),
        doneStatement(ctx.job.id, ctx.me, result),
      ]);
      ctx.log.info("r2 sweep", { jobId: ctx.job.id, ...result });
      return "done";
    },
  };
}
