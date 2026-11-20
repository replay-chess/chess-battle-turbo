// /offline (phase-11 plan S19, D11, D12): the document the service worker serves for any page it cannot fetch and has
// not cached (next-pwa `fallbacks.document`, config/pwa/p11.mjs). Static: built once, precached by the worker, no
// server data, no Clerk, no TanStack Query (the `(system)` group). Everything on it comes from IndexedDB and a direct
// /api/health probe (components/system/OfflineView.tsx).
//
// NEXT_PUBLIC_PWA_V3 off (today's site): the route does not exist (404), as before.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OfflineView } from "@/components/system/OfflineView";
import { PWA_V3 } from "@/lib/p11/switches";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "You’re Offline",
  robots: { index: false, follow: false },
};

export default function OfflinePage() {
  if (!PWA_V3) notFound();
  return <OfflineView />;
}
