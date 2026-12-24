// Shared positions, the API routes' side (phase-09 plan §7.1 SP-1…3, §8.10). Deliberately NOT `server-only`: route
// modules are loaded by the tsx contract tests (test/api/contract.test.ts imports every app/api route), which cannot
// resolve that guard; nothing here is imported by client code. The page's tagged loader is `./shares.ts` (server-only).
//
// - createShare / revokePositionShare / readSharePublic: the domain use cases with the web's database clients; domain
//   errors become ApiErrors here (`toApiError`).
// - The catalogue source goes through the Phase 8 seam only (`@/lib/play/legend-source` getPositionForPlay), loaded
//   lazily when an SP-1 names a practice slug: P9 never reads P8's tables itself.
// - purgePositionShare(code): Stop Sharing purges the page data now (`revalidateTag`) and the CDN copies of SP-2 and
//   OG-2 after the response (`dangerouslyDeleteByTag`, P3's rule: an invalidated entry is served stale once more, and a
//   revoked share must not reach even one more viewer; the acceptance's "x-vercel-cache: MISS, then 404").
// Test seams (setPositionShare*): the flag, the purger and the catalogue reader; tests pass the uncached real reader.
import { revalidateTag } from "next/cache";
import { shareCacheTag } from "@repo/contracts/http/share";
import type { SqlClient } from "@repo/db/live";
import { createPositionShare, type CreatePositionShareResult, type ShareSourceInput } from "@repo/domain/shares/createPositionShare";
import { isShareError } from "@repo/domain/shares/errors";
import { getSharePublic, type SharePublicRead } from "@repo/domain/shares/getSharePublic";
import { revokeShare, takeDownShare, type RevokeShareResult } from "@repo/domain/shares/revokeShare";
import { catalogueHeading } from "@repo/domain/shares/shareTitle";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import { rawDb, rawTransaction } from "@/lib/games/snapshot.server";
import type { PositionForPlay } from "@/lib/play/legend-source";
import { prisma } from "@/lib/prisma";

export type { SharePublicRead };

// ── seams ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type PositionShareFlag = (viewer: Viewer) => Promise<boolean>;
export type PositionSharePurger = {
  /** The page data and SP-2's data-cache entry (next/cache revalidateTag). Synchronous, inside the request. */
  page(tag: string): void;
  /** The CDN copies of SP-2 and OG-2 (Vercel-Cache-Tag). A no-op outside Vercel. Run in after(). */
  cdn(tag: string): Promise<void>;
};
export type CatalogueReader = (slug: string) => Promise<PositionForPlay | null>;

const defaultFlag: PositionShareFlag = async (viewer) => {
  const { getFlags } = await import("@/lib/flags");
  return (await getFlags(viewer))["play-hub-v3"];
};
const defaultPurger: PositionSharePurger = {
  page: (tag) => revalidateTag(tag),
  cdn: async (tag) => {
    const { dangerouslyDeleteByTag } = await import("@vercel/functions");
    await dangerouslyDeleteByTag(tag);
  },
};

let flag: PositionShareFlag = defaultFlag;
let purger: PositionSharePurger = defaultPurger;
let catalogue: CatalogueReader = async (slug) => (await import("@/lib/play/legend-source")).getPositionForPlay(slug);

function swap<T>(set: (v: T) => void, get: () => T, next: T): () => void {
  const previous = get();
  set(next);
  return () => set(previous);
}
/** Test seam: `play-hub-v3` for SP-1 (a viewer without the flag gets 404). */
export const setPositionShareFlag = (next: PositionShareFlag) => swap((v) => (flag = v), () => flag, next);
/** Test seam: records purges instead of calling Next and Vercel. */
export const setPositionSharePurger = (next: PositionSharePurger) => swap((v) => (purger = v), () => purger, next);
/** Test seam: the catalogue reader (tests pass the adapter's uncached `readPositionForPlay`). */
export const setCatalogueReader = (next: CatalogueReader) => swap((v) => (catalogue = v), () => catalogue, next);

/** Only flagged members create shares; reading and revoking are never flagged (an owner can always stop sharing). */
export function positionSharesEnabledFor(viewer: Viewer): Promise<boolean> {
  return flag(viewer);
}

/** Purges a share's page data now and its CDN copies (SP-2, OG-2) after the response. Never throws into the request. */
export function purgePositionShare(ctx: { after(task: () => unknown): void }, code: string): void {
  const tag = shareCacheTag(code);
  try {
    purger.page(tag);
  } catch {
    // Outside a request scope (scripts) there is no data cache to purge.
  }
  ctx.after(() => purger.cdn(tag).catch(() => undefined));
}

// ── errors ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** A domain ShareError as the route's ApiError (same code, details, fields and retry time); anything else unchanged. */
export function toApiError(err: unknown): unknown {
  if (!isShareError(err)) return err;
  return new ApiError(err.code, {
    message: err.message,
    ...(err.details ? { details: err.details } : {}),
    ...(err.fields ? { fields: err.fields } : {}),
    ...(err.retryAfterSec !== undefined ? { retryAfterSec: err.retryAfterSec } : {}),
  });
}

async function domain<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw toApiError(err);
  }
}

// ── reads ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** SP-2's read: straight from the database (the CDN caches the response by `share:<code>`). */
export function readSharePublic(code: string): Promise<SharePublicRead> {
  return getSharePublic(rawDb(prisma), code);
}

// ── writes ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type CreateShareBody = {
  positionSlug?: string;
  fen?: string;
  sourceGameRef?: string;
  sourcePly?: number;
  note?: string;
};

/** The domain source of an SP-1 body; a practice slug resolves through the P8 seam (404 when unknown). */
export async function shareSourceOf(body: CreateShareBody): Promise<ShareSourceInput> {
  if (body.positionSlug !== undefined) {
    const p = await catalogue(body.positionSlug);
    if (!p) throw new ApiError("not_found", { message: "That position does not exist." });
    return {
      kind: "catalogue",
      slug: p.slug,
      fen: p.fen,
      chessPositionId: BigInt(p.positionId),
      heading: catalogueHeading({
        white: p.white,
        black: p.black,
        year: p.year,
        startPly: p.startPly,
        prefixSans: p.prefixSans,
        sideToMove: p.sideToMove,
        themes: p.themes,
      }),
    };
  }
  if (body.sourceGameRef !== undefined) return { kind: "game", ref: body.sourceGameRef, ply: body.sourcePly ?? 0 };
  return { kind: "fen", fen: body.fen ?? "" };
}

export async function createShare(viewer: Viewer, body: CreateShareBody): Promise<CreatePositionShareResult> {
  const source = await shareSourceOf(body);
  return domain(() =>
    createPositionShare(
      { owner: { id: viewer.id, displayName: viewer.user.name }, source, note: body.note ?? null },
      { db: rawDb(prisma), transaction: rawTransaction(prisma) },
    ),
  );
}

export function revokePositionShare(viewer: Pick<Viewer, "id">, code: string): Promise<RevokeShareResult> {
  return domain(() => revokeShare(rawDb(prisma), viewer.id, code));
}

/** The admin take-down of a reported position (in the caller's transaction, with its audit row). */
export function takeDownPositionShare(db: SqlClient, code: string): Promise<RevokeShareResult> {
  return domain(() => takeDownShare(db, code));
}
