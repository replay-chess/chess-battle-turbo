// `/help` (phase-11 plan S8). A Phase 11 variant point (interface check R0.1-R0.3): NEXT_PUBLIC_PUBLIC_V3 off renders
// today's page (HelpPage.p11-off.tsx); on, the build compiles the v3 page (HelpPage.p11-on.tsx) in its place
// (config/build/p11.mjs), so neither build ships the other's code. The v3 metadata is set here; off, the layout's
// metadata stands unchanged (an empty page metadata merges to nothing).
import type { Metadata } from "next";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { createMetadata } from "@/lib/seo";
import { HelpPage } from "./HelpPage.p11-off";

export const metadata: Metadata = PUBLIC_V3
  ? createMetadata({
      title: "Help Center: Games, Coach and Billing",
      description: "Answers about linking Chess.com, importing your games, puzzles and training, the AI coach, the free trial, billing and your ReplayChess account.",
      path: "/help",
    })
  : {};

export default function HelpPageRoute() {
  return <HelpPage />;
}
