// `/admin/chess-positions` (phase-12 plan §4.0, interface check D-A/D-B): with `admin-v3` on, a page-level redirect to
// the v3 editor `/admin/positions` (no static redirect rule: the URL exists today); off, today's editor exactly
// (features/admin/legacy/AdminChessPositionsLegacy.tsx, moved here unchanged; the legacy layout gates it).
import { redirect } from "next/navigation";
import AdminChessPositionsLegacy from "@/features/admin/legacy/AdminChessPositionsLegacy";
import { adminV3For } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";

export default async function AdminChessPositionsPage() {
  if (await adminV3For(await getViewer())) redirect("/admin/positions");
  return <AdminChessPositionsLegacy />;
}
