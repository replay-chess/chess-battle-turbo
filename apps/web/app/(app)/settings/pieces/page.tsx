// /settings/pieces (phase-10 plan §4.5-4.9): members only (a non-member goes to Settings › Account, D14). The controls
// read the synced store; the layout seeded the server document, so this page reads nothing more.
import type { Metadata } from "next";
import { PiecesSection } from "@/features/settings/BoardSection";
import { createMetadata } from "@/lib/seo";
import { memberSectionGate } from "../gate";

export const metadata: Metadata = createMetadata({
  title: "Pieces · Settings",
  description: "Pieces settings.",
  path: "/settings/pieces",
  noIndex: true,
});

export default async function SettingsPiecesSectionPage() {
  await memberSectionGate("pieces");
  return <PiecesSection />;
}
