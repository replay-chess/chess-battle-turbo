// `/about` (phase-11 plan S5). A Phase 11 variant point (interface check R0.1-R0.3): NEXT_PUBLIC_PUBLIC_V3 off renders
// today's page (AboutPage.p11-off.tsx); on, the build compiles the v3 page (AboutPage.p11-on.tsx) in its place
// (config/build/p11.mjs), so neither build ships the other's code. The v3 metadata is set here; off, the layout's
// metadata stands unchanged (an empty page metadata merges to nothing).
import type { Metadata } from "next";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { createMetadata } from "@/lib/seo";
import { AboutPage } from "./AboutPage.p11-off";

export const metadata: Metadata = PUBLIC_V3
  ? createMetadata({
      title: "About ReplayChess",
      description: "ReplayChess is a chess coach built from your own games: it finds the mistakes you keep making, explains them and turns them into puzzles.",
      path: "/about",
    })
  : {};

export default function AboutPageRoute() {
  return <AboutPage />;
}
