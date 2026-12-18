// `/admin` (phase-12 plan §4.10; board V4Admin `default | forbidden`). With `admin-v3` off: today's dashboard exactly
// (features/admin/legacy/AdminDashboardLegacy.tsx, moved unchanged). On: the six tiles from ADM-1 (one statement, Data
// Cache 60 s), Recent activity (first page of ADM-2, then infinite scroll inside the panel), Quick actions and the
// client-only Health card. A signed-in non-admin sees "You need admin access" in place (the DB role decides).
import AdminDashboardLegacy from "@/features/admin/legacy/AdminDashboardLegacy";
import { DashboardScreen } from "@/features/admin/DashboardScreen";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminPageHeader } from "@/features/admin/components/AdminNav";
import { adminV3For, requireAdminPage } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";
import { listActivity } from "@/lib/data/admin/activity";
import { getAdminMetrics } from "@/lib/data/admin/metrics";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { requestNow } from "@/lib/api/now";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  if (!(await adminV3For(await getViewer()))) return <AdminDashboardLegacy />;
  const access = await requireAdminPage({ returnTo: "/admin" });
  if (!access.admin) {
    return (
      <>
        <AdminPageHeader title="Dashboard" />
        <AdminForbidden username={access.username} />
      </>
    );
  }
  const timeZone = access.viewer.user.timeZone ?? "UTC";
  const [metrics, activity] = await Promise.all([
    getAdminMetrics(timeZone, await requestNow()),
    listActivity(rawDb(prisma), { limit: 50 }),
  ]);
  return <DashboardScreen metrics={metrics} activity={activity} timeZone={timeZone} />;
}
