// `/licenses` (phase-11 plan D24, S10, Q22): the fourth legal document, third-party licences (Stockfish with its source
// tag and the written offer, open data, software, fonts, media). New in Phase 11, so it exists only on
// NEXT_PUBLIC_PUBLIC_V3 builds (interface check R0.1): with the switch off the route is a 404 as today. Static.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LegalLayout } from "@/components/marketing/LegalLayout";
import { LICENSES } from "@/content/legal/licenses";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { createMetadata } from "@/lib/seo";

export const metadata: Metadata = PUBLIC_V3
  ? createMetadata({ title: "Third-Party Licences", description: LICENSES.description, path: "/licenses", noFollow: false })
  : { robots: { index: false, follow: false } };

export default function LicensesRoute() {
  if (!PUBLIC_V3) notFound();
  return <LegalLayout doc={LICENSES} />;
}
