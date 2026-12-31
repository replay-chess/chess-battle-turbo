// `/admin/positions?q&status&legend&selected=<ref>` (phase-12 plan §4.11, §5.7; board V4AdminPositions). A new URL:
// 404 while `admin-v3` is off for the viewer. First paint: page 1 of ADM-3a with `meta.total`, the selected row (even
// when it is not on page 1) and every legend for the editor's select.
import { notFound } from "next/navigation";
import { PositionsScreen, type PositionFilters } from "@/features/admin/PositionsScreen";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminPageHeader } from "@/features/admin/components/AdminNav";
import { adminV3For, requireAdminPage } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";
import { listAdminLegends } from "@/lib/data/admin/legends";
import { cachedAdminPositionsCount, getAdminPositionRow, listAdminPositions, toAdminPositionRow } from "@/lib/data/admin/positions";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const REF_RE = /^c[a-z0-9]{20,31}$/;
const STATUSES = new Set(["draft", "published", "archived"]);

export default async function AdminPositionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!(await adminV3For(await getViewer()))) notFound();
  const access = await requireAdminPage({ returnTo: "/admin/positions" });
  if (!access.admin) {
    return (
      <>
        <AdminPageHeader title="Chess positions" />
        <AdminForbidden username={access.username} />
      </>
    );
  }
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const filters: PositionFilters = {
    q: str("q").length >= 2 ? str("q").slice(0, 64) : undefined,
    status: STATUSES.has(str("status")) ? (str("status") as PositionFilters["status"]) : undefined,
    legend: REF_RE.test(str("legend")) ? str("legend") : undefined,
  };
  const selected = REF_RE.test(str("selected")) ? str("selected") : null;
  const db = rawDb(prisma);
  const [page, total, legends, selectedRow] = await Promise.all([
    listAdminPositions(db, { ...filters, limit: 50 }),
    cachedAdminPositionsCount(db, filters),
    listAdminLegends(db),
    selected ? getAdminPositionRow(db, selected) : Promise.resolve(null),
  ]);
  return (
    <PositionsScreen
      initialPage={{ items: page.items, nextCursor: page.nextCursor, total }}
      initialFilters={filters}
      initialSelected={selectedRow ? toAdminPositionRow(selectedRow) : null}
      legends={legends.map((l) => ({ ref: l.ref, name: l.name }))}
    />
  );
}
