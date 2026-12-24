import { createMetadata } from "@/lib/seo";
import { AppProviders } from "@/components/providers/AppProviders";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/get-session-user";
import type { Metadata } from "next";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminShell } from "@/features/admin/components/AdminNav";
import { adminV3For, requireAdminPage } from "@/lib/auth/require-admin-page";
import { getViewer } from "@/lib/auth/viewer";
import { PrefsBootstrap } from "@/lib/prefs/PrefsBootstrap";

export const metadata: Metadata = createMetadata({
  title: "Admin",
  description: "ReplayChess admin dashboard.",
  path: "/admin",
  noIndex: true,
});

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // Phase 12 (plan §4.9, interface check D-B): with `admin-v3` on, the v3 admin shell (own nav, no app rail); the DB
  // role decides (signed out → sign-in, a non-admin → the forbidden view in place, 200 + noindex). Every page re-checks,
  // because layouts do not re-run on soft navigation. Off: today's layout below, unchanged.
  if (await adminV3For(await getViewer())) {
    const access = await requireAdminPage({ returnTo: "/admin" });
    return (
      <AppProviders>
        {/* P10's appearance (theme, board) as on every (app) page: without it next-themes fell back to light, so an admin
            on Dark or Match system was switched to light on entering /admin (verify-1-cycle-2 UI 5). Nothing without
            `account-v3` or a session. */}
        <PrefsBootstrap />
        {access.admin ? (
          <AdminShell>{children}</AdminShell>
        ) : (
          // fix-r16 item 4 (P12 dev tester pass): a non-admin gets the forbidden card alone, never the admin nav.
          <main id="main" data-testid="admin-forbidden-frame" className="flex min-h-dvh items-center justify-center bg-cb-bg px-4 py-8 text-cb-text">
            <AdminForbidden username={access.username} />
          </main>
        )}
      </AppProviders>
    );
  }

  const user = await getSessionUser();

  if (!user || user.role !== "ADMIN") {
    redirect("/");
  }

  // Phase 11 (plan D2): Clerk and TanStack Query once NEXT_PUBLIC_PUBLIC_V3 moves them out of the root (off: children).
  return <AppProviders>{children}</AppProviders>;
}
