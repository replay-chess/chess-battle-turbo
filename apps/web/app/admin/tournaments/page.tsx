// `/admin/tournaments?status` (phase-12 plan §4.13, §5.7; board V4AdminTournaments `default | empty`). With `admin-v3`
// off: today's tournaments admin exactly (features/admin/legacy/AdminTournamentsLegacy.tsx, moved unchanged; the legacy
// layout gates it). On: page 1 of ADM-8a (every visibility and status, newest start first, `meta.total`) in the v3 table
// with the row actions. A signed-in non-admin sees the forbidden view in place (the DB role decides).
import AdminTournamentsLegacy from "@/features/admin/legacy/AdminTournamentsLegacy";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminPageHeader } from "@/features/admin/components/AdminNav";
import { AdminTournamentsTable, type TournamentFilters } from "@/features/admin/components/AdminTournamentsTable";
import { zoneOrUtc } from "@repo/domain/notify/zone";
import { ADMIN_TOURNAMENT_PHASES, type AdminTournamentPhaseName } from "@repo/contracts/http/tournaments.plain";
import { requestNow } from "@/lib/api/now";
import { adminV3For, requireAdminPage } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";
import { listAdminTournaments } from "@/lib/data/admin/tournaments";
import { tournamentDb } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";

export default async function AdminTournamentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!(await adminV3For(await getViewer()))) return <AdminTournamentsLegacy />;
  const access = await requireAdminPage({ returnTo: "/admin/tournaments" });
  if (!access.admin) {
    return (
      <>
        <AdminPageHeader title="Tournaments" />
        <AdminForbidden username={access.username} />
      </>
    );
  }
  const sp = await searchParams;
  const raw = typeof sp.status === "string" ? sp.status : "";
  const filters: TournamentFilters = (ADMIN_TOURNAMENT_PHASES as readonly string[]).includes(raw) ? { status: raw as AdminTournamentPhaseName } : {};
  const now = await requestNow();
  const page = await listAdminTournaments(await tournamentDb(), {
    phase: filters.status ?? null,
    cursor: null,
    limit: 50,
    now,
    adminId: access.viewer.id,
  });
  return (
    <AdminTournamentsTable
      initialPage={{ items: page.rows, nextCursor: page.nextCursor, total: page.total }}
      initialFilters={filters}
      timeZone={zoneOrUtc(access.viewer.user.timeZone)}
      nowMs={now.getTime()}
    />
  );
}
