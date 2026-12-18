// `/admin/tournaments/[slug]/edit` (phase-12 plan §4.14, §5.7). A new URL: 404 while `admin-v3` is off for the viewer.
// ADM-8c's form model (with its `version`, the If-Match of the save). Before the start: the create form in edit mode
// (name, description, start, max players ≥ the players in, positions, who can join). After the start: a read-only summary
// with End Now (live) and Cancel. An unknown slug, or a legacy tournament without a slug, is a 404.
import { notFound } from "next/navigation";
import { zoneOrUtc } from "@repo/domain/notify/zone";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminPageHeader } from "@/features/admin/components/AdminNav";
import { TournamentForm } from "@/features/admin/components/TournamentForm";
import { requestNow } from "@/lib/api/now";
import { adminV3For, requireAdminPage } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";
import { getAdminTournament } from "@/lib/data/admin/tournaments";
import { tournamentDb } from "@/lib/data/tournaments";
import { tournamentMaxPlayers } from "@/lib/env-server";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export default async function AdminTournamentEditPage({ params }: { params: Promise<{ slug: string }> }) {
  if (!(await adminV3For(await getViewer()))) notFound();
  const { slug } = await params;
  const access = await requireAdminPage({ returnTo: `/admin/tournaments/${encodeURIComponent(slug)}/edit` });
  if (!access.admin) {
    return (
      <>
        <AdminPageHeader title="Edit tournament" />
        <AdminForbidden username={access.username} />
      </>
    );
  }
  if (slug.length > 100 || !SLUG_RE.test(slug)) notFound();
  const now = await requestNow();
  const detail = await getAdminTournament(await tournamentDb(), slug, now, access.viewer.id);
  if (!detail) notFound();
  return <TournamentForm mode="edit" detail={detail} timeZone={zoneOrUtc(access.viewer.user.timeZone)} cap={tournamentMaxPlayers()} nowMs={now.getTime()} />;
}
