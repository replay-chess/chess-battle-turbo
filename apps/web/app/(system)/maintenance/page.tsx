// /maintenance (phase-11 plan S20, D10, §7.4 step 3; board V3Maintenance; owner WP-F): the document middleware rewrites
// gated `(app)`, onboarding and checkout documents to during an `active` notice covering `all` (URL unchanged, 503,
// `Retry-After`, `x-rc-maintenance: 1`). Static: built once, no server data, no Clerk, no TanStack Query (the `(system)`
// group); the notice is fetched on the client (components/system/MaintenanceView.tsx). `noindex` here and from
// next.config.js headers.
//
// Not behind a P11 switch: the gates are inert without a notice (interface check R0.1), and when one is active the
// rewrite target must exist in every build.
import type { Metadata } from "next";
import { MaintenanceView } from "@/components/system/MaintenanceView";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Maintenance",
  robots: { index: false, follow: false },
};

export default function MaintenancePage() {
  return <MaintenanceView />;
}
