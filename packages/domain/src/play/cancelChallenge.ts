// CHL-5 `DELETE /api/challenges/{code}` (phase-09 plan §7.1, §7.5, §11.1, §11.2 IDOR). The creator only — checked
// inside the conditional UPDATE (`"creatorId" = me`), never by the code alone — and even when their membership lapsed
// (cancelling only removes data). One statement on success; 0 rows → one re-read: unknown → 404; someone else's →
// 403; accepted → 409 already_started + gameRef (the share page sends the creator to the game); already cancelled,
// declined or expired → 204 (nothing left to cancel).
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import type { ChallengeStatus } from "./challengeState";
import { ChallengeError, conflict, notFound } from "./errors";

export interface CancelChallengeResult {
  /** false: it was not open any more (a repeat, or it had expired or been declined). */
  changed: boolean;
}

export function cancelUpdateSql(code: string, me: bigint): Prisma.Sql {
  return Prisma.sql`
    UPDATE challenges SET status = 'CANCELLED'
     WHERE code = ${code} AND "creatorId" = ${me} AND status = 'OPEN'
    RETURNING id`;
}

export function cancelReadBackSql(code: string): Prisma.Sql {
  return Prisma.sql`
    SELECT c.status::text AS status, c."creatorId", g."referenceId" AS "gameRef"
      FROM challenges c LEFT JOIN games g ON g.id = c."gameId"
     WHERE c.code = ${code}`;
}

export async function cancelChallenge(db: SqlClient, input: { code: string; me: bigint }): Promise<CancelChallengeResult> {
  const rows = await db.$queryRaw<{ id: bigint }[]>(cancelUpdateSql(input.code, input.me));
  if (rows.length > 0) return { changed: true };
  const back = (await db.$queryRaw<{ status: ChallengeStatus; creatorId: bigint; gameRef: string | null }[]>(cancelReadBackSql(input.code)))[0];
  if (!back) throw notFound();
  if (back.creatorId !== input.me) throw new ChallengeError("forbidden");
  if (back.status === "ACCEPTED") throw conflict("already_started", back.gameRef);
  return { changed: false };
}
