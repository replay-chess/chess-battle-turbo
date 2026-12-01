// /dev/ui/p11/offline (phase-11 plan S19; boards V3Offline, V3iPhoneOffline, V3iPadPOffline): every state of the offline
// page with fixed rows, for design review. `state=offline|checking|back_online`, `rows=all|bank|none`. The live page
// (/offline) reads the member's IndexedDB snapshots instead (e2e/specs/system/offline.spec.ts reaches it from real
// rows). The fixture rows are the boards' copy; "Play vs bot" shows here although offline bot games are not playable
// in this build (lib/offline/offline-bot.ts), so the design state stays reviewable.
import type { Metadata } from "next";
import { OfflineBody, OfflineFrame, type OfflineViewState } from "@/components/system/OfflineView";
import type { OfflineRowsData } from "@/components/system/OfflineRows";

export const metadata: Metadata = { title: "Offline Demo", robots: { index: false, follow: false } };

type Params = Record<string, string | string[] | undefined>;
const STATES: readonly OfflineViewState[] = ["offline", "checking", "back_online"];
const pick = <T extends string>(v: string | string[] | undefined, allowed: readonly T[], fallback: T): T => {
  const s = Array.isArray(v) ? v[0] : v;
  return s && (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
};

const THUMBS = [
  { fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19", orient: "w" as const, label: "Loose piece, move 19" },
  { fen: "r3r1k1/p1q2ppb/2p2n1p/8/8/1PNNPBbP/P1PQ2P1/R4RK1 w - - 5 21", orient: "w" as const, label: "Defended pawn, move 21" },
  { fen: "r3k2r/1p3p2/1np2pb1/p2p3p/3P1b1P/2NBP1P1/PP1K1P2/R6R w kq - 0 16", orient: "w" as const, label: "Recapture first, move 16" },
  { fen: "r2qk2r/pp2ppbp/1nN3p1/8/3P4/8/PP3PPP/RNBQR1K1 b kq - 0 13", orient: "b" as const, label: "Recapture first, move 13" },
];

const ROWS: Record<"all" | "bank" | "none", OfflineRowsData> = {
  all: {
    bank: { due: 6, saved: "saved this morning", thumbs: THUMBS },
    bot: true,
    lessons: 3,
    review: { title: "Two Knights vs tal_fan_77", day: "Today", href: "#review" },
  },
  bank: { bank: { due: 6, saved: "saved this morning", thumbs: THUMBS }, bot: false, lessons: 0, review: null },
  none: { bank: null, bot: false, lessons: 0, review: null },
};

export default async function OfflineDemoPage({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const state = pick(p.state, STATES, "offline");
  const rows = ROWS[pick(p.rows, ["all", "bank", "none"] as const, "all")];
  return (
    <OfflineFrame user={{ ref: null, initials: "KO", name: "knightowl_88" }}>
      <OfflineBody state={state} rows={rows} retryIn={15} />
    </OfflineFrame>
  );
}
