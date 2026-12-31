// /settings/appearance (phase-10 plan §4.5-4.9): members only (a non-member goes to Settings › Account, D14). The controls
// read the synced store; the layout seeded the server document, so this page reads nothing more.
import type { Metadata } from "next";
import { AppearanceSection } from "@/features/settings/AppearanceSection";
import { createMetadata } from "@/lib/seo";
import { memberSectionGate } from "../gate";

export const metadata: Metadata = createMetadata({
  title: "Appearance · Settings",
  description: "Appearance settings.",
  path: "/settings/appearance",
  noIndex: true,
});

export default async function SettingsAppearanceSectionPage() {
  await memberSectionGate("appearance");
  return <AppearanceSection />;
}
