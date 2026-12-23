// `/tournaments/<id>` (fix-r14b item 5): never a page of its own. P12's static rule sent it to `/t/<id>` for everyone,
// a 404 while `tournaments-v3` is off (staging ba5b27d0). Per viewer now (lib/routing/legacy-targets.ts): the arena page
// by slug with the flag, the legacy room by ref without it, else 404.
import { notFound, redirect } from "next/navigation";
import { getViewer } from "@/lib/auth/viewer";
import { prisma } from "@/lib/prisma";
import { tournamentsIdTarget } from "@/lib/routing/legacy-targets";
import { tournamentsV3For } from "@/features/tournaments/pages.server";

export const dynamic = "force-dynamic";

export default async function TournamentsIdPage({ params }: { params: Promise<{ slug: string }> }) {
  const id = decodeURIComponent((await params).slug);
  const v3 = await tournamentsV3For(await getViewer());
  const row = await prisma.tournament
    .findFirst({ where: { OR: [{ slug: id }, { referenceId: id }] }, select: { slug: true, referenceId: true, visibility: true } })
    .catch(() => null);
  const target = tournamentsIdTarget(row ? { ...row, visibility: String(row.visibility) } : null, v3);
  if (!target) notFound();
  redirect(target);
}
