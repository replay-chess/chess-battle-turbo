// `/admin/tournaments/new[?from=<slug>]` (phase-12 plan §4.14, §5.7; board V4AdminTournamentCreate). A new URL: 404 while
// `admin-v3` is off for the viewer. The form starts from the plan's defaults (5+3, 60 min, max 32 within the cap, the next
// round hour at least 10 minutes away in the admin's zone, Everyone), or, from the list's Duplicate (`?from=`), from that
// tournament with a new start. The cap is the server's TOURNAMENT_MAX_PLAYERS (D12-18).
import { notFound } from "next/navigation";
import { zoneOrUtc } from "@repo/domain/notify/zone";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminPageHeader } from "@/features/admin/components/AdminNav";
import { TournamentForm } from "@/features/admin/components/TournamentForm";
import { defaultFormState, duplicateFormState } from "@/features/admin/components/tournament-model";
import { requestNow } from "@/lib/api/now";
import { adminV3For, requireAdminPage } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";
import { getAdminTournament } from "@/lib/data/admin/tournaments";
import { tournamentDb } from "@/lib/data/tournaments";
import { tournamentMaxPlayers } from "@/lib/env-server";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export default async function AdminTournamentNewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!(await adminV3For(await getViewer()))) notFound();
  const access = await requireAdminPage({ returnTo: "/admin/tournaments/new" });
  if (!access.admin) {
    return (
      <>
        <AdminPageHeader title="Create tournament" />
        <AdminForbidden username={access.username} />
      </>
    );
  }
  const sp = await searchParams;
  const from = typeof sp.from === "string" && sp.from.length <= 100 && SLUG_RE.test(sp.from) ? sp.from : null;
  const timeZone = zoneOrUtc(access.viewer.user.timeZone);
  const now = await requestNow();
  const cap = tournamentMaxPlayers();
  const source = from ? await getAdminTournament(await tournamentDb(), from, now, access.viewer.id) : null;
  const initial = source ? duplicateFormState(source, now.getTime(), timeZone, cap) : defaultFormState(now.getTime(), timeZone, cap);
  return <TournamentForm mode="create" initial={initial} duplicateOf={source ? source.slug : null} timeZone={timeZone} cap={cap} nowMs={now.getTime()} />;
}
