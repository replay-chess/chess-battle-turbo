// EXPORT_BUILD (phase-10 plan §7.8, §8.13, §11.3; priority EXPORT_BUILD 70, dedupe export:<userId>:<date>): builds the
// member's data ZIP and makes it downloadable.
//
//   1. Load the `data_export_jobs` row the web queued (ME-13a) with the member's ref. No row for this member and ref →
//      DONE `{ skipped: "no_export" }` (the account was deleted meanwhile: the row cascaded). A row that already ended
//      (READY / FAILED / EXPIRED: a duplicate run) → DONE `{ skipped: "already_<status>" }`.
//   2. R2 not configured (no credentials or no R2_PRIVATE_BUCKET): nothing can ever be built → the row FAILED
//      (`not_configured`), the "Your export didn't finish" email, DONE `{ skipped: "not_configured" }` — never retried.
//   3. RUNNING + `startedAt`, then the archive (export-data.ts: the eight EXPORT_ENTRIES, each from a keyset reader of
//      500 rows) is streamed through archiver (store for the PGN, deflate 6 for the JSON) into a multipart upload to
//      R2_PRIVATE_BUCKET `exports/{userRef}/{exportRef}.zip` (r2/multipart.ts: 8 MB parts, 2 in flight): memory stays
//      bounded by the parts in flight, whatever the member's history.
//   4. One guarded batch: the row READY (`readyAt`, `expiresAt` = readyAt + EXPORT_TTL_DAYS, `r2Key`, `bytes`,
//      `counts`), the ACCOUNT email-only notification `export_ready` (the web's notifyAccount shape: dedupe
//      `account:export_ready:<exportRef>`, `data.expiresOn`), its NOTIFY_DISPATCH drain row, the job DONE. Then
//      `export:ready { v:1, jobRef, expiresAt }` to the member's room.
//
// A failure (R2 down, a read error) is written by this handler in one guarded batch (outcome "failed"): retried after
// EXPORT_BACKOFF_SEC (15 s, 2 min) with the row back to QUEUED; the third failure ends the job FAILED, the row FAILED
// and sends `export_failed`. SIGTERM or a lost lease aborts the upload (its parts are deleted) and leaves the retry to
// the runner (released / reaped). `data_export_ready {games, bytes}` (plan §10.1, server event) goes through the
// worker's PostHog events (`deps.events`) after the batch.
import { PassThrough, Readable } from "node:stream";
import archiver from "archiver";
import { EXPORT_ENTRIES, EXPORT_TTL_DAYS } from "@repo/contracts/http/account";
import { exportReadyDedupeKey } from "@repo/contracts/socket/user";
import { stmt, type Statement } from "../../db/client";
import { NOW } from "../../queue/claim";
import { doneStatement, failStatement, isLockLost, lockGuardStatement } from "../../queue/outcome";
import { dispatchJobStatement, insertNotificationsStatement, type NotificationInsert } from "../../notify/rows";
import { deleteObject, r2Client, type R2Settings } from "../../r2/client";
import { uploadStream } from "../../r2/multipart";
import { JobAborted, JobError, type JobContext, type JobHandler } from "../types";
import {
  coachJson,
  emptyCounts,
  gamesPgn,
  mistakeBankJson,
  profileJson,
  readmeText,
  reviewsJson,
  settingsJson,
  trainingHistoryJson,
  type ExportCounts,
  type ExportReadContext,
} from "./export-data";
import type { AccountDeps } from "./deps";

/** Retry back-off of a failed build by attempt: 15 s, 2 min (10 min if maxAttempts ever grows; plan §7.8). */
export const EXPORT_BACKOFF_SEC = [15, 120, 600] as const;
/** deflate level of the JSON entries (the PGN is stored). */
export const EXPORT_DEFLATE_LEVEL = 6;
const DAY_MS = 86_400_000;
/** The web's ACCOUNT copy (apps/web/lib/notify/producers.server.ts ACCOUNT_COPY): the in-app row and the email agree. */
export const EXPORT_COPY = {
  export_ready: { title: "Your data is ready", body: "The export you asked for is ready to download.", url: "/settings/account?export=ready" },
  export_failed: { title: "Your export didn't finish", body: "Something went wrong while building your data export.", url: "/settings/account" },
} as const;

export interface ExportBuildOptions {
  /** Rows per keyset page (tests use small pages to cross page boundaries). */
  pageSize?: number;
  /** Multipart part size (tests force a multipart upload with 5 MB parts). */
  partBytes?: number;
}

interface ExportRow {
  id: string;
  status: string;
  userRef: string;
  username: string | null;
  timeZone: string | null;
}

/** The export row of this job and its member. */
export function exportRowStatement(exportRef: string, userId: string): Statement {
  return stmt(
    `SELECT e.id::text AS id, e.status::text AS status, u."referenceId" AS "userRef", u.username, u."timeZone"
       FROM data_export_jobs e JOIN users u ON u.id = e."userId"
      WHERE e."referenceId" = $1 AND e."userId" = $2::bigint`,
    [exportRef, userId],
  );
}

/** `exports/{userRef}/{exportRef}.zip` (the purge deletes `exports/{userRef}/`). */
/** Postgres 23503: an insert named a parent row (here the member) that a concurrent deletion removed. */
export function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23503";
}

export function exportKey(userRef: string, exportRef: string): string {
  return `exports/${userRef}/${exportRef}.zip`;
}

export function startedStatement(exportId: string): Statement {
  return stmt(
    `UPDATE data_export_jobs SET status = 'RUNNING', "startedAt" = ${NOW}, error = NULL
      WHERE id = $1::bigint AND status IN ('QUEUED', 'RUNNING')`,
    [exportId],
  );
}

export function readyStatement(i: { exportId: string; key: string; bytes: number; counts: ExportCounts; readyAt: Date; expiresAt: Date }): Statement {
  return stmt(
    `UPDATE data_export_jobs
        SET status = 'READY', "readyAt" = ($2::timestamptz AT TIME ZONE 'UTC'), "expiresAt" = ($3::timestamptz AT TIME ZONE 'UTC'),
            "r2Key" = $4, bytes = $5, counts = $6::jsonb, error = NULL
      WHERE id = $1::bigint AND status = 'RUNNING'
  RETURNING id::text AS id`,
    [i.exportId, i.readyAt.toISOString(), i.expiresAt.toISOString(), i.key, Math.min(i.bytes, 2_147_483_647), JSON.stringify(i.counts)],
  );
}

export function failedRowStatement(exportId: string, error: string): Statement {
  return stmt(`UPDATE data_export_jobs SET status = 'FAILED', error = $2 WHERE id = $1::bigint AND status IN ('QUEUED', 'RUNNING')`, [
    exportId,
    error.slice(0, 300),
  ]);
}

export function requeuedRowStatement(exportId: string, error: string): Statement {
  return stmt(`UPDATE data_export_jobs SET status = 'QUEUED', error = $2 WHERE id = $1::bigint AND status IN ('QUEUED', 'RUNNING')`, [
    exportId,
    error.slice(0, 300),
  ]);
}

/** "9 Dec 2026" in the member's zone (the email's "available until"). */
export function expiresOnText(expiresAt: Date, timeZone: string | null): string {
  const opts = { day: "numeric", month: "short", year: "numeric" } as const;
  try {
    return new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: timeZone || "UTC" }).format(expiresAt);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: "UTC" }).format(expiresAt);
  }
}

/** The ACCOUNT email row of an export outcome (email only, transactional, one per export and template). */
export function exportNotification(
  template: "export_ready" | "export_failed",
  i: { userId: string; exportRef: string; now: Date; data?: Record<string, string> },
): NotificationInsert {
  const copy = EXPORT_COPY[template];
  return {
    userId: i.userId,
    kind: "ACCOUNT",
    dedupeKey: `account:${template}:${i.exportRef}`.slice(0, 120),
    title: copy.title,
    body: copy.body,
    url: copy.url,
    data: { template, ...(i.data ?? {}) },
    runAt: i.now,
    pushStatus: "SKIPPED",
    emailStatus: "PENDING",
  };
}

function lazyEntry(make: () => AsyncGenerator<string> | Promise<string>): Readable {
  return Readable.from(
    (async function* () {
      const v = make();
      if (v instanceof Promise) yield Buffer.from(await v, "utf8");
      else for await (const chunk of v) yield Buffer.from(chunk, "utf8");
    })(),
  );
}

/** The archive as one Readable: the eight entries in EXPORT_ENTRIES order, each produced lazily as archiver reaches it. */
export function exportArchive(c: ExportReadContext, generatedAt: string, username: string | null): Readable {
  const archive = archiver("zip", { zlib: { level: EXPORT_DEFLATE_LEVEL } });
  const out = new PassThrough();
  archive.on("error", (e) => out.destroy(e));
  archive.on("warning", (e) => out.destroy(e));
  archive.pipe(out);
  const date = new Date(generatedAt);
  const entries: Record<(typeof EXPORT_ENTRIES)[number], { body: Readable; store: boolean }> = {
    "games.pgn": { body: lazyEntry(() => gamesPgn(c)), store: true },
    "reviews.json": { body: lazyEntry(() => reviewsJson(c, generatedAt)), store: false },
    "mistake-bank.json": { body: lazyEntry(() => mistakeBankJson(c, generatedAt)), store: false },
    "training-history.json": { body: lazyEntry(() => trainingHistoryJson(c, generatedAt)), store: false },
    "coach.json": { body: lazyEntry(() => coachJson(c, generatedAt)), store: false },
    "settings.json": { body: lazyEntry(() => settingsJson(c, generatedAt)), store: false },
    "profile.json": { body: lazyEntry(() => profileJson(c, generatedAt)), store: false },
    "README.txt": { body: Readable.from([Buffer.from(readmeText(generatedAt, username), "utf8")]), store: false },
  };
  for (const name of EXPORT_ENTRIES) {
    const e = entries[name];
    // A reader's error (a database failure, an abort) fails the whole archive.
    e.body.on("error", (err) => out.destroy(err));
    archive.append(e.body, { name, date, store: e.store });
  }
  void archive.finalize().catch((e: unknown) => out.destroy(e as Error));
  return out;
}

export function exportBuildHandler(deps: AccountDeps, opts: ExportBuildOptions = {}): JobHandler<"EXPORT_BUILD"> {
  return {
    kind: "EXPORT_BUILD",
    async run(ctx) {
      const { userId, exportRef } = ctx.payload;
      const [row] = (await ctx.db.query(exportRowStatement(exportRef, userId))) as unknown as ExportRow[];
      const done = async (result: Record<string, unknown>, extra: Statement[] = []) => {
        await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), ...extra, doneStatement(ctx.job.id, ctx.me, result)]);
        return "done" as const;
      };
      if (!row) return done({ skipped: "no_export" });
      if (row.status !== "QUEUED" && row.status !== "RUNNING") return done({ skipped: `already_${row.status.toLowerCase()}` });

      const now = new Date(ctx.clock.now());
      const r2 = deps.settings.r2;
      const privateBucket = r2?.privateBucket ?? null;
      if (!r2 || !privateBucket) {
        ctx.log.warn("export not configured: R2 credentials or R2_PRIVATE_BUCKET missing", { jobId: ctx.job.id });
        const outcome = await done({ skipped: "not_configured" }, [
          failedRowStatement(row.id, "not_configured"),
          insertNotificationsStatement([exportNotification("export_failed", { userId, exportRef, now })], now.getTime()),
          dispatchJobStatement(now),
        ]);
        ctx.wakeIo?.(now.getTime());
        return outcome;
      }

      await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), startedStatement(row.id)]);
      ctx.heartbeat.noteWrite();
      const counts = emptyCounts();
      const key = exportKey(row.userRef, exportRef);
      let uploaded: { bytes: number; parts: number };
      try {
        uploaded = await buildAndUpload(ctx, r2, privateBucket, {
          key,
          generatedAt: now.toISOString(),
          username: row.username,
          counts,
          siteOrigin: (deps.settings.webAppUrl ?? "https://playchess.tech").replace(/\/+$/, ""),
          ...opts,
        });
      } catch (error) {
        if (ctx.signal.aborted || error instanceof JobAborted || isLockLost(error)) throw error;
        return failBuild(ctx, row.id, exportRef, error);
      }

      // The member may have deleted their account while the archive streamed: the deletion cascades the export row
      // away and ACCOUNT_PURGE may already have listed an empty `exports/<ref>/`. Then the archive just uploaded is
      // deleted here, before anything else; nobody else would (verify-1 C2). The check runs before the READY batch
      // and again when that batch fails on the member's foreign key (the deletion committed in between). A deletion
      // that commits after the READY batch waits on its row lock and is followed by the purge, which finds the key.
      const discardIfGone = async (): Promise<boolean> => {
        const [still] = await ctx.db.query(exportRowStatement(exportRef, userId));
        if (still) return false;
        await deleteObject(r2Client(r2), privateBucket, key, ctx.signal);
        ctx.log.info("export discarded: the account was deleted during the build", { jobId: ctx.job.id });
        return true;
      };
      if (await discardIfGone()) return done({ skipped: "deleted_during_build" });

      const readyAt = new Date(ctx.clock.now());
      const expiresAt = new Date(readyAt.getTime() + EXPORT_TTL_DAYS * DAY_MS);
      try {
        await ctx.db.batch([
          lockGuardStatement(ctx.job.id, ctx.me),
          readyStatement({ exportId: row.id, key, bytes: uploaded.bytes, counts, readyAt, expiresAt }),
          insertNotificationsStatement(
            [exportNotification("export_ready", { userId, exportRef, now: readyAt, data: { expiresOn: expiresOnText(expiresAt, row.timeZone) } })],
            readyAt.getTime(),
          ),
          dispatchJobStatement(readyAt),
          doneStatement(ctx.job.id, ctx.me, { bytes: uploaded.bytes, parts: uploaded.parts, counts }),
        ]);
      } catch (error) {
        if (isForeignKeyViolation(error) && (await discardIfGone())) return done({ skipped: "deleted_during_build" });
        throw error;
      }
      ctx.heartbeat.noteWrite();
      ctx.wakeIo?.(readyAt.getTime());
      // §10.2 `export.build.duration_ms`: from the build's start to READY.
      ctx.telemetry.metric("distribution", "export.build.duration_ms", Math.max(0, readyAt.getTime() - now.getTime()));
      await ctx.emitter.emit("export:ready", { v: 1, jobRef: exportRef, expiresAt: expiresAt.toISOString() }, [row.userRef], {
        dedupeKey: exportReadyDedupeKey(exportRef),
      });
      deps.events?.capture("data_export_ready", row.userRef, {
        games: Math.min(counts.games, 1_000_000),
        bytes: Math.min(uploaded.bytes, 2_000_000_000),
      });
      ctx.log.info("export ready", { jobId: ctx.job.id, bytes: uploaded.bytes, parts: uploaded.parts, ...counts });
      return "done";
    },
  };
}

async function buildAndUpload(
  ctx: JobContext<"EXPORT_BUILD">,
  r2: R2Settings,
  bucket: string,
  i: { key: string; generatedAt: string; username: string | null; counts: ExportCounts; siteOrigin: string } & ExportBuildOptions,
): Promise<{ bytes: number; parts: number }> {
  const read: ExportReadContext = {
    db: ctx.db,
    userId: ctx.payload.userId,
    signal: ctx.signal,
    siteOrigin: i.siteOrigin,
    counts: i.counts,
    ...(i.pageSize ? { pageSize: i.pageSize } : {}),
  };
  return uploadStream(r2Client(r2), {
    bucket,
    key: i.key,
    body: exportArchive(read, i.generatedAt, i.username),
    contentType: "application/zip",
    contentDisposition: `attachment; filename="replaychess-export-${i.generatedAt.slice(0, 10)}.zip"`,
    signal: ctx.signal,
    ...(i.partBytes ? { partBytes: i.partBytes } : {}),
  });
}

/** One guarded batch: the job's failure (retry or terminal) and the export row's state, plus the email when final. */
async function failBuild(ctx: JobContext<"EXPORT_BUILD">, exportId: string, exportRef: string, error: unknown): Promise<"failed"> {
  const attempt = ctx.job.attempts;
  const terminal = attempt >= ctx.job.maxAttempts || (error instanceof JobError && error.terminal);
  const message = error instanceof Error ? error.message : "export build failed";
  const now = new Date(ctx.clock.now());
  ctx.telemetry.captureException(error, { kind: ctx.job.kind, jobId: ctx.job.id, attempt, terminal });
  ctx.log.error("export build failed", { jobId: ctx.job.id, attempt, terminal, error });
  const batch: Statement[] = [
    lockGuardStatement(ctx.job.id, ctx.me),
    failStatement({
      jobId: ctx.job.id,
      me: ctx.me,
      code: "internal",
      message,
      attempt,
      terminal,
      kind: ctx.job.kind,
      delaySec: EXPORT_BACKOFF_SEC[Math.min(Math.max(attempt, 1), EXPORT_BACKOFF_SEC.length) - 1]!,
    }),
  ];
  if (terminal) {
    batch.push(
      failedRowStatement(exportId, message),
      insertNotificationsStatement([exportNotification("export_failed", { userId: ctx.payload.userId, exportRef, now })], now.getTime()),
      dispatchJobStatement(now),
    );
  } else {
    batch.push(requeuedRowStatement(exportId, message));
  }
  await ctx.db.batch(batch);
  if (terminal) ctx.wakeIo?.(now.getTime());
  return "failed";
}
