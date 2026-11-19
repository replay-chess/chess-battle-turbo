// Return targets of the Play links (phase-09 plan R28, §4.6): when a guest signs in or signs up from a challenge link
// or a shared position, the auth and onboarding screens can say where they will land ("You'll come straight back to
// martin_k's challenge"). P11 (S11, `GET /api/return-target`, kinds D23) registers these in its resolver; until then
// they are the server-only loaders it will call. Both read the same tagged loaders as the pages (0 DB on a warm data
// cache) and expose only what the public pages already show.
import "server-only";
import { unstable_cache } from "next/cache";
import { challengeJoinPath, positionSharePath } from "@repo/contracts/http/play-paths";
import { Prisma } from "@repo/db";
import { normaliseCode } from "@repo/game-core/codes/normalise";
import { challengeCodeOf, getChallengeRecord } from "@/lib/data/challenges";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export type PlayReturnTarget = {
  kind: "challenge" | "shared_position";
  /** The path the guest returns to. */
  path: string;
  /** "martin_k's challenge" · "Shared position · Find what I missed" */
  label: string;
};

/** `/join/<code>`: the challenger's name while the link can still be accepted, else a neutral label. */
export async function challengeTarget(segment: string): Promise<PlayReturnTarget | null> {
  const code = challengeCodeOf(segment);
  if (!code) return null;
  const record = await getChallengeRecord(code);
  if (!record) return null;
  const open = record.dto.status === "open";
  return {
    kind: "challenge",
    path: challengeJoinPath(code),
    label: open ? `${record.dto.creator.displayName}'s challenge` : "The challenge link",
  };
}

const shareTitle = (code: string) =>
  unstable_cache(
    async () =>
      (
        await rawDb(prisma).$queryRaw<{ title: string | null }[]>(Prisma.sql`
          SELECT title FROM shares WHERE code = ${code} AND kind = 'POSITION' AND "revokedAt" IS NULL`)
      )[0] ?? null,
    ["return-target-share", code],
    { revalidate: 86_400, tags: [`share:${code}`] },
  )();

/** `/s/<code>`: the share's title (never the note or the sharer). */
export async function shareTarget(segment: string): Promise<PlayReturnTarget | null> {
  const code = normaliseCode("share", decodeURIComponent(segment));
  if (!code) return null;
  const row = await shareTitle(code);
  if (!row) return null;
  return {
    kind: "shared_position",
    path: positionSharePath(code),
    label: row.title?.trim() ? `Shared position · ${row.title.trim().slice(0, 60)}` : "A shared position",
  };
}
