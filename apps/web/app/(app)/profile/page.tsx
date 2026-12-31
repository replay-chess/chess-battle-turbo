// `/profile` (phase-10 plan §4.1 Route): 307 to the viewer's own `/@{username}` (the shell's Profile link while its
// `me` carries no username). `account-v3` off → 307 to the legacy own profile `/profile/{ref}`: the public pages'
// account avatar (P11 `AuthHint`, the Learn header; the static frames, phase-11 plan S16) is a plain link to
// `/profile`, and with the flag off that link was a 404 (staging pass 8-9-11 m2). Signed out → sign-in (the route
// class is signed_in). No username yet (the B8 backfill not run for this row) → Profile edit with `?claim=1`.
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth/viewer";
import { readOwnUsername } from "@/lib/data/players";
import { getFlags } from "@/lib/flags";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function OwnProfileRedirect() {
  const viewer = await getViewer();
  if (!viewer) redirect("/sign-in?redirect_url=%2Fprofile");
  if (!(await getFlags(viewer))["account-v3"]) redirect(`/profile/${encodeURIComponent(viewer.ref)}`);
  const username = await readOwnUsername(rawDb(prisma), viewer.id);
  redirect(username ? `/@${username}` : "/profile/edit?claim=1");
}
