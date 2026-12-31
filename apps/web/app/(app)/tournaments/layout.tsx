// The tournaments list's tab title (2026-12-03 staging, old m10: the page is a client component, so it inherited the
// site default title). Metadata only; Phase 12 rebuilds this route.
import type { Metadata } from "next";
import { createMetadata } from "@/lib/seo";

export const metadata: Metadata = createMetadata({
  title: "Tournaments",
  description: "Arena tournaments on ReplayChess: join, play and climb the standings.",
  path: "/tournaments",
});

export default function TournamentsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
