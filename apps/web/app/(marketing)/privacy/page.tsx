// `/privacy` (phase-11 plan S10). A Phase 11 variant point (interface check R0.1-R0.3): NEXT_PUBLIC_PUBLIC_V3 off renders
// today's page (PrivacyPage.p11-off.tsx); on, the build compiles the v3 page (PrivacyPage.p11-on.tsx) in its place
// (config/build/p11.mjs), so neither build ships the other's code. The v3 metadata is set here; off, the layout's
// metadata stands unchanged (an empty page metadata merges to nothing).
import type { Metadata } from "next";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { createMetadata } from "@/lib/seo";
import { PrivacyPage } from "./PrivacyPage.p11-off";

export const metadata: Metadata = PUBLIC_V3
  ? createMetadata({
      title: "Privacy Policy",
      description: "What ReplayChess collects, why, who processes it, how long it is kept and how to use your rights.",
      path: "/privacy",
    })
  : {};

export default function PrivacyPageRoute() {
  return <PrivacyPage />;
}
