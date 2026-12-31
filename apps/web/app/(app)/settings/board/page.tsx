// /settings/board (phase-10 plan §4.5-4.9): members only (a non-member goes to Settings › Account, D14). The controls
// read the synced store; the layout seeded the server document, so this page reads nothing more.
import type { Metadata } from "next";
import { BoardSection } from "@/features/settings/BoardSection";
import { createMetadata } from "@/lib/seo";
import { memberSectionGate } from "../gate";

export const metadata: Metadata = createMetadata({
  title: "Board · Settings",
  description: "Board settings.",
  path: "/settings/board",
  noIndex: true,
});

export default async function SettingsBoardSectionPage() {
  await memberSectionGate("board");
  return <BoardSection />;
}
