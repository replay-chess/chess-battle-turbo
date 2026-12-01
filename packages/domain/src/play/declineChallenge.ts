// CHL-4 `POST /api/challenges/{code}/decline` (phase-09 plan §7.1, §8.9; owner decision D3 default "stays open").
// A signed-in viewer who is not the creator declines: the link stays OPEN with `declinedAt` set, so it still works for
// someone else, and the creator hears `challenge:declined` (the route emits it). A repeat is 204 again. One statement
// on success (`challenges_code_key`); a refusal re-reads once: unknown → 404, own → 409 own_link, accepted → 409
// already_started (+ gameRef), cancelled / declined / expired → 410 gone.
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import type { ChallengeStatus } from "./challengeState";
import { conflict, gone, notFound } from "./errors";
import { NOW_UTC } from "./getChallengePublic";

export interface DeclineChallengeResult {
  /** The creator's user ref: the emit's target. */
  creatorRef: string;
}

export function declineUpdateSql(code: string, me: bigint): Prisma.Sql {
  return Prisma.sql`
    UPDATE challenges c SET "declinedAt" = ${NOW_UTC}
      FROM users u
     WHERE c.code = ${code} AND c.status = 'OPEN' AND c."expiresAt" > ${NOW_UTC} AND c."creatorId" <> ${me}
       AND u.id = c."creatorId"
    RETURNING u."referenceId" AS "creatorRef"`;
}

export function declineReadBackSql(code: string): Prisma.Sql {
  return Prisma.sql`
    SELECT c.status::text AS status, (c."expiresAt" <= ${NOW_UTC}) AS expired, c."creatorId", g."referenceId" AS "gameRef"
      FROM challenges c LEFT JOIN games g ON g.id = c."gameId"
     WHERE c.code = ${code}`;
}

export async function declineChallenge(db: SqlClient, input: { code: string; me: bigint }): Promise<DeclineChallengeResult> {
  const rows = await db.$queryRaw<{ creatorRef: string }[]>(declineUpdateSql(input.code, input.me));
  if (rows[0]) return { creatorRef: rows[0].creatorRef };
  const back = (await db.$queryRaw<{ status: ChallengeStatus; expired: boolean; creatorId: bigint; gameRef: string | null }[]>(
    declineReadBackSql(input.code),
  ))[0];
  if (!back) throw notFound();
  if (back.creatorId === input.me) throw conflict("own_link");
  if (back.status === "ACCEPTED") throw conflict("already_started", back.gameRef);
  if (back.status === "CANCELLED") throw gone("cancelled");
  if (back.status === "DECLINED") throw gone("declined");
  throw gone("expired");
}
