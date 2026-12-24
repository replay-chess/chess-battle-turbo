// SP-3 `DELETE /api/shared-positions/{code}` (phase-09 plan §7.1, §8.10 "Revoke", §11.1): Stop Sharing. Owner only,
// even when lapsed (it only removes data); the ownership check is inside the UPDATE (`"ownerId" = me`), never by code
// alone. A repeat is 204 again (natural idempotency). The caller purges `share:<code>` (page data, SP-2 and OG-2)
// whenever the viewer owns the share, so a purge that failed once is retried by the next Stop Sharing.
import type { SqlClient } from "@repo/db/live";
import { ShareError } from "./errors";
import { revokePositionShareSql, takeDownPositionShareSql, type RevokeRow, type TakeDownRow } from "./sql";

export type RevokeShareResult = { revokedNow: boolean };

export async function revokeShare(db: SqlClient, viewerId: bigint, code: string): Promise<RevokeShareResult> {
  const rows = await db.$queryRaw<RevokeRow[]>(revokePositionShareSql(viewerId, code));
  const row = rows[0];
  if (!row || row.mine === null) throw new ShareError("not_found", { message: "That shared position does not exist." });
  if (!row.mine) throw new ShareError("forbidden", { message: "Only the person who shared this position can stop sharing it." });
  return { revokedNow: row.revoked > 0 };
}

/** A moderator takes a reported shared position down. Admins only: the caller has checked that. Not found for a review share. */
export async function takeDownShare(db: SqlClient, code: string): Promise<RevokeShareResult> {
  const rows = await db.$queryRaw<TakeDownRow[]>(takeDownPositionShareSql(code));
  const row = rows[0];
  if (!row?.known) throw new ShareError("not_found", { message: "That shared position does not exist." });
  return { revokedNow: row.revoked > 0 };
}
