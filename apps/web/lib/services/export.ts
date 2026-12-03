// Data export on Settings › Account (phase-10 plan §7.1 ME-13a/b/c, §7.3, §8.13, §11.3). Server-only.
//
// - getExportStatus: ME-13b and the Account page's first paint. One PK-prefix read of the newest `data_export_jobs` row
//   (index (userId, requestedAt DESC)); a READY row past `expiresAt` reads as `expired` before the R2 sweep marks it.
// - requestExport: ME-13a. One transaction: the member's row FOR UPDATE (two tabs cannot both pass the checks), the
//   newest export row → 409 `in_flight` (queued/running) or 429 `rate_limited {reason:"export_daily_limit"}` (a request
//   in the last 24 h, counted from the row so the limit survives restarts), then the QUEUED row and its EXPORT_BUILD
//   job (`export:<userId>:<date>`). After commit: the worker kick `{reason:"export"}` and `data_export_requested`.
// - exportDownloadLocation: ME-13c. Re-checks READY and `expiresAt > now`, then a 10-minute presigned GET on the private
//   bucket with `response-content-disposition: attachment`. Never cached; `data_export_downloaded`.
import "server-only";
import {
  EXPORT_COOLDOWN_SEC,
  EXPORT_DOWNLOAD_URL_SEC,
  type ExportStatusDTO,
  type ExportStatusName,
} from "@repo/contracts/http/account";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { captureAccountServerEvent } from "@/lib/account/telemetry.server";
import { exportBuildJobSql, kickAt, runJobSql } from "@/lib/notify/jobs.server";
import { p10WebEnv } from "@/lib/p10/env.server";
import { prisma } from "@/lib/prisma";
import { presignGet } from "@/lib/r2/presign";

type ExportRow = {
  ref: string;
  status: "QUEUED" | "RUNNING" | "READY" | "FAILED" | "EXPIRED";
  requestedAt: Date;
  readyAt: Date | null;
  expiresAt: Date | null;
  r2Key: string | null;
};

/** The member's newest export row (or none). */
export function latestExportSql(userId: bigint, lock = false): Prisma.Sql {
  return Prisma.sql`SELECT "referenceId" AS ref, status::text AS status, "requestedAt", "readyAt", "expiresAt", "r2Key"
    FROM data_export_jobs WHERE "userId" = ${userId} ORDER BY "requestedAt" DESC, id DESC LIMIT 1
    ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
}

/** The wire state of a row at `now` (a READY row past its expiry reads `expired` before the sweep runs). */
export function exportStatusOf(row: ExportRow | null | undefined, now: Date): ExportStatusDTO {
  if (!row) return { ref: null, status: "none", requestedAt: null, readyAt: null, expiresAt: null, nextAllowedAt: null };
  let status = row.status.toLowerCase() as ExportStatusName;
  if (status === "ready" && row.expiresAt && row.expiresAt.getTime() <= now.getTime()) status = "expired";
  const next = new Date(row.requestedAt.getTime() + EXPORT_COOLDOWN_SEC * 1000);
  return {
    ref: row.ref,
    status,
    requestedAt: row.requestedAt.toISOString(),
    readyAt: row.readyAt ? row.readyAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    nextAllowedAt: next.getTime() > now.getTime() ? next.toISOString() : null,
  };
}

/** ME-13b's ETag (`"<ref>.<status>"`). */
export function exportEtag(dto: ExportStatusDTO): string {
  return `${dto.ref ?? "none"}.${dto.status}`;
}

/** ME-13b / first paint: one read. */
export async function getExportStatus(db: GamesDb, viewer: Pick<Viewer, "id">, now: Date): Promise<ExportStatusDTO> {
  const rows = await db.$queryRaw<ExportRow[]>(latestExportSql(viewer.id));
  return exportStatusOf(rows[0], now);
}

export type ExportWriteCtx = { now: Date; after: (task: () => unknown) => void };

/** ME-13a. */
export async function requestExport(viewer: Pick<Viewer, "id" | "ref">, ctx: ExportWriteCtx): Promise<ExportStatusDTO> {
  const created = await prisma.$transaction(async (client) => {
    const tx = rawDb(client);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${viewer.id} FOR UPDATE`);
    const last = (await tx.$queryRaw<ExportRow[]>(latestExportSql(viewer.id)))[0];
    if (last && (last.status === "QUEUED" || last.status === "RUNNING")) {
      throw new ApiError("in_flight", { message: "Your export is already being prepared." });
    }
    if (last) {
      const next = last.requestedAt.getTime() + EXPORT_COOLDOWN_SEC * 1000;
      if (next > ctx.now.getTime()) {
        throw new ApiError("rate_limited", {
          message: "You can request one export a day.",
          retryAfterSec: (next - ctx.now.getTime()) / 1000,
          details: { reason: "export_daily_limit", window: "day", nextAllowedAt: new Date(next).toISOString() },
        });
      }
    }
    const row = (
      await tx.$queryRaw<ExportRow[]>(Prisma.sql`INSERT INTO data_export_jobs ("referenceId", "userId", status, "requestedAt")
        VALUES (${newExportRef(ctx.now)}, ${viewer.id}, 'QUEUED'::"ExportStatus", ${ctx.now})
        RETURNING "referenceId" AS ref, status::text AS status, "requestedAt", "readyAt", "expiresAt", "r2Key"`)
    )[0]!;
    await runJobSql(client, exportBuildJobSql(viewer.id, row.ref, ctx.now));
    return row;
  });
  ctx.after(() => kickAt(ctx.now, "export"));
  ctx.after(() => captureAccountServerEvent("data_export_requested", {}, viewer.ref));
  return exportStatusOf(created, ctx.now);
}

/** A cuid-shaped reference (`Ref`: c + 20-31 base36), like the other P10 refs. */
export function newExportRef(now: Date): string {
  const time = now.getTime().toString(36).padStart(8, "0").slice(-8);
  let random = "";
  for (const b of crypto.getRandomValues(new Uint8Array(16))) random += (b % 36).toString(36);
  return `c${time}${random}`;
}

/** The archive's download name: `replaychess-export-<yyyy-mm-dd>.zip`. */
export function exportDownloadName(readyAt: Date | null, now: Date): string {
  return `replaychess-export-${(readyAt ?? now).toISOString().slice(0, 10)}.zip`;
}

/** ME-13c: the presigned GET of the member's ready archive. */
export async function exportDownloadLocation(viewer: Pick<Viewer, "id" | "ref">, ctx: ExportWriteCtx): Promise<string> {
  const row = (await rawDb(prisma).$queryRaw<ExportRow[]>(latestExportSql(viewer.id)))[0];
  if (!row || row.status === "QUEUED" || row.status === "RUNNING" || row.status === "FAILED" || !row.r2Key) {
    throw new ApiError("not_found", { message: "There is no export to download." });
  }
  if (row.status === "EXPIRED" || !row.expiresAt || row.expiresAt.getTime() <= ctx.now.getTime()) {
    throw new ApiError("gone", { message: "This export has expired. Request a new one." });
  }
  const r2 = p10WebEnv().r2;
  if (!r2 || !r2.privateBucket) throw new ApiError("not_configured", { message: "Downloads are not available right now." });
  const url = await presignGet(r2, {
    bucket: r2.privateBucket,
    key: row.r2Key,
    expiresSec: EXPORT_DOWNLOAD_URL_SEC,
    now: ctx.now,
    downloadName: exportDownloadName(row.readyAt, ctx.now),
  });
  ctx.after(() => captureAccountServerEvent("data_export_downloaded", {}, viewer.ref));
  return url;
}
