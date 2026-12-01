import { createMetadata } from "@/lib/seo";
import { AppProviders } from "@/components/providers/AppProviders";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/get-session-user";
import type { Metadata } from "next";

export const metadata: Metadata = createMetadata({
  title: "Admin",
  description: "ReplayChess admin dashboard.",
  path: "/admin",
  noIndex: true,
});

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();

  if (!user || user.role !== "ADMIN") {
    redirect("/");
  }

  // Phase 11 (plan D2): Clerk and TanStack Query once NEXT_PUBLIC_PUBLIC_V3 moves them out of the root (off: children).
  return <AppProviders>{children}</AppProviders>;
}
