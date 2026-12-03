// `/profile` (phase-10 plan §4.1 Route): 307 to the viewer's own `/@{username}` (the shell's Profile link while its
// `me` carries no username). `account-v3` off → 404 (the route did not exist before P10). Signed out → sign-in (the
// route class is signed_in). No username yet (the B8 backfill not run for this row) → Profile edit with `?claim=1`.
import { notFound, redirect } from "next/navigation";
import { getViewer } from "@/lib/auth/viewer";
import { readOwnUsername } from "@/lib/data/players";
import { getFlags } from "@/lib/flags";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function OwnProfileRedirect() {
  const viewer = await getViewer();
  if (!viewer) redirect("/sign-in?redirect_url=%2Fprofile");
  if (!(await getFlags(viewer))["account-v3"]) notFound();
  const username = await readOwnUsername(rawDb(prisma), viewer.id);
  redirect(username ? `/@${username}` : "/profile/edit?claim=1");
}
