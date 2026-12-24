// `/contact` (phase-11 plan S9). A Phase 11 variant point (interface check R0.1-R0.3): NEXT_PUBLIC_PUBLIC_V3 off renders
// today's page (ContactPage.p11-off.tsx); on, the build compiles the v3 page (ContactPage.p11-on.tsx) in its place
// (config/build/p11.mjs), so neither build ships the other's code. The v3 metadata is set here; off, the layout's
// metadata stands unchanged (an empty page metadata merges to nothing).
import type { Metadata } from "next";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { createMetadata } from "@/lib/seo";
import { ContactPage } from "./ContactPage.p11-off";

export const metadata: Metadata = PUBLIC_V3
  ? createMetadata({
      title: "Contact Us",
      description: "Questions about your games, the coach, billing or your account? Write to the ReplayChess team: we reply within one working day.",
      path: "/contact",
    })
  : {};

export default function ContactPageRoute() {
  return <ContactPage />;
}
