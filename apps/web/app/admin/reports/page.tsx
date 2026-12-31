// `/admin/reports?status=open` (phase-12 plan §4.15; no board: built from the kit). A new URL: 404 while `admin-v3` is
// off for the viewer. First paint: the first page of ADM-12 for the tab in the URL (Open by default).
import { notFound } from "next/navigation";
import { ReportsScreen } from "@/features/admin/ReportsScreen";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminPageHeader } from "@/features/admin/components/AdminNav";
import { adminV3For, requireAdminPage } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";
import { listReports } from "@/lib/data/admin/reports";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const STATUSES = ["open", "actioned", "dismissed"] as const;
type Status = (typeof STATUSES)[number];

export default async function AdminReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!(await adminV3For(await getViewer()))) notFound();
  const access = await requireAdminPage({ returnTo: "/admin/reports" });
  if (!access.admin) {
    return (
      <>
        <AdminPageHeader title="Reports" />
        <AdminForbidden username={access.username} />
      </>
    );
  }
  const sp = await searchParams;
  const status: Status = (STATUSES as readonly string[]).includes(String(sp.status)) ? (sp.status as Status) : "open";
  const page = await listReports(rawDb(prisma), { status, limit: 50 });
  return <ReportsScreen initialStatus={status} initialPage={page} viewerRef={access.viewer.ref} />;
}
