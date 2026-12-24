// `/press` (phase-11 plan §13.2 WP-B "press restyle"). A Phase 11 variant point: NEXT_PUBLIC_PUBLIC_V3 off renders
// today's press kit (PressPage.p11-off.tsx); on, the press kit in the v3 marketing chrome (PressPage.p11-on.tsx).
import type { Metadata } from "next";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { createMetadata } from "@/lib/seo";
import { PressPage } from "./PressPage.p11-off";

export const metadata: Metadata = PUBLIC_V3
  ? createMetadata({
      title: "Press Kit",
      description: "Facts, boilerplate and logos for journalists and creators writing about ReplayChess, the AI chess coach built from your own games.",
      path: "/press",
    })
  : createMetadata({
      title: "Press Kit",
      description:
        "Logos, boilerplate, facts and the trailer for ReplayChess — the open-source chess platform where you play the critical position from famous games.",
      path: "/press",
    });

export default function PressRoute() {
  return <PressPage />;
}
