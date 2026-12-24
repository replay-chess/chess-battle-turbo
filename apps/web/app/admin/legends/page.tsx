// `/admin/legends` (phase-12 plan §4.12; board V4AdminLegends). With `admin-v3` off: today's legends admin exactly
// (features/admin/legacy/AdminLegendsLegacy.tsx, moved unchanged). On: the whole legend set (≤ 100 rows, filtered on the
// client) with the editor and the portrait upload. A non-admin sees the forbidden view in place.
import AdminLegendsLegacy from "@/features/admin/legacy/AdminLegendsLegacy";
import { LegendsScreen } from "@/features/admin/LegendsScreen";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminPageHeader } from "@/features/admin/components/AdminNav";
import { adminV3For, requireAdminPage } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";
import { listAdminLegends } from "@/lib/data/admin/legends";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { portraitUploadsConfigured } from "@/lib/services/admin/uploads";

export const dynamic = "force-dynamic";

export default async function AdminLegendsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!(await adminV3For(await getViewer()))) return <AdminLegendsLegacy />;
  const access = await requireAdminPage({ returnTo: "/admin/legends" });
  if (!access.admin) {
    return (
      <>
        <AdminPageHeader title="Legends" />
        <AdminForbidden username={access.username} />
      </>
    );
  }
  const sp = await searchParams;
  const selected = typeof sp.selected === "string" && /^c[a-z0-9]{20,31}$/.test(sp.selected) ? sp.selected : null;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 64) : "";
  const legends = await listAdminLegends(rawDb(prisma));
  // A reload (412 → Reload) re-renders with fresh rows: the key changes with any row's version, so the screen resets.
  const key = `${legends.length}:${legends.reduce((m, l) => Math.max(m, l.version), 0)}`;
  return <LegendsScreen key={key} legends={legends} initialSelected={selected} initialQuery={q} uploadsAvailable={portraitUploadsConfigured()} />;
}
