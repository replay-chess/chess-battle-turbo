// Optimistic concurrency for admin edits (phase-12 plan §7.3, API §2.9): every editable admin row carries `version` =
// its `updatedAt` in epoch milliseconds; an update sends `If-Match: "<version>"` and a stale or missing one answers 412
// `precondition_failed` ("This position changed elsewhere. Reload it to see the latest.").
//
// The UPDATE compares the version in SQL (`versionSql(alias)` = the epoch ms of "updatedAt") and writes a new
// `updatedAt` that is strictly later (`bumpedUpdatedAtSql`), so two edits in the same millisecond still get different
// versions. Server-only (route handlers and the admin services).
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";

/** `updatedAt` → the wire version. */
export function versionOf(updatedAt: Date): number {
  return updatedAt.getTime();
}

/** The version an `If-Match` header names: `"123"`, `W/"123"` or `123`; null when absent or malformed. */
export function parseIfMatch(header: string | null): number | null {
  if (!header) return null;
  const m = /^\s*(?:W\/)?"?(\d{1,16})"?\s*$/.exec(header);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) ? n : null;
}

/** The request's `If-Match` version, or 412 (an update without one is refused like a stale one). */
export function requireIfMatch(req: Request): number {
  const version = parseIfMatch(req.headers.get("if-match"));
  if (version === null) {
    throw new ApiError("precondition_failed", { message: "Reload it to see the latest, then save again.", details: { reason: "if_match_required" } });
  }
  return version;
}

/** 412 for a row whose version moved on (the current version in details, so the client can say what changed). */
export function staleVersion(current: number): ApiError {
  return new ApiError("precondition_failed", {
    message: "This changed elsewhere. Reload it to see the latest.",
    details: { version: current },
  });
}

/** `floor(epoch ms of <alias>."updatedAt")` as a bigint expression. */
export function versionSql(alias: string): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]{0,30}$/.test(alias)) throw new RangeError("versionSql: bad alias");
  return Prisma.raw(`floor(extract(epoch from ${alias}."updatedAt") * 1000)::bigint`);
}

/** The next `updatedAt`: the request clock, or 1 ms past the stored value when the clock is not later. */
export function bumpedUpdatedAtSql(alias: string, now: Date): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]{0,30}$/.test(alias)) throw new RangeError("bumpedUpdatedAtSql: bad alias");
  return Prisma.sql`GREATEST(${now}, ${Prisma.raw(`${alias}."updatedAt"`)} + interval '1 millisecond')`;
}
