// `/admin/tournaments/create` (phase-12 plan §4.0, interface check D-A/D-B): with `admin-v3` on, a page-level redirect to
// the v3 form `/admin/tournaments/new` (no static redirect rule: the URL exists today); off, today's create page exactly
// (features/admin/legacy/AdminTournamentCreateLegacy.tsx, moved here unchanged with its share modal; the legacy layout
// gates it).
import { redirect } from "next/navigation";
import AdminTournamentCreateLegacy from "@/features/admin/legacy/AdminTournamentCreateLegacy";
import { adminV3For } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";

export default async function AdminTournamentCreatePage() {
  if (await adminV3For(await getViewer())) redirect("/admin/tournaments/new");
  return <AdminTournamentCreateLegacy />;
}
