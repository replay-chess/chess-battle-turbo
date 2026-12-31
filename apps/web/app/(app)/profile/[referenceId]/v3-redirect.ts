// `/profile/{referenceId}` with `account-v3` on for the viewer (phase-10 plan §3.1): 308 to `/@{username}` (the ref
// resolved to the current handle; an account without one yet keeps the legacy page). Called from the route's layout,
// which renders outside the route's loading.tsx Suspense boundary: a redirect thrown from the page itself would arrive
// after the streamed shell (HTTP 200 + a client-side redirect) instead of a real 308.
import { permanentRedirect } from "next/navigation";
import { Prisma } from "@repo/db";
import { getViewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export async function redirectToHandleWhenV3(referenceId: string): Promise<void> {
  const viewer = await getViewer();
  if (!(await getFlags(viewer))["account-v3"]) return;
  const rows = await rawDb(prisma).$queryRaw<{ username: string | null }[]>(
    Prisma.sql`SELECT username FROM users WHERE "referenceId" = ${referenceId} AND "isActive" LIMIT 1`,
  );
  const username = rows[0]?.username;
  if (username) permanentRedirect(`/@${username}`);
}
