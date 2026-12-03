// /settings/sounds (phase-10 plan §4.5-4.9): members only (a non-member goes to Settings › Account, D14). The controls
// read the synced store; the layout seeded the server document, so this page reads nothing more.
import type { Metadata } from "next";
import { SoundsSection } from "@/features/settings/SoundsSection";
import { createMetadata } from "@/lib/seo";
import { memberSectionGate } from "../gate";

export const metadata: Metadata = createMetadata({
  title: "Sounds and voice · Settings",
  description: "Sounds and voice settings.",
  path: "/settings/sounds",
  noIndex: true,
});

export default async function SettingsSoundsSectionPage() {
  await memberSectionGate("sounds");
  return <SoundsSection />;
}
