// /dev/ui/p11/error-500 (phase-11 plan S17; boards V3Error500, V3iPhoneError500, V3iPadPError500; owner WP-D): every
// state for design review, `?state=default|retrying|failed_again|report_form|reported`, `?chrome=shell|marketing`,
// `?fail=1` (the report form's send error). Fixed Event ID; the live boundaries are reached from /dev/throw.
import type { Metadata } from "next";
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { ErrorBodyView, type Error500State } from "@/components/system/ErrorBody";
import { OfflineFrame } from "@/components/system/OfflineView";
import { PickUpView, type PickUpData } from "@/components/system/PickUpWhereYouLeftOff";

export const metadata: Metadata = { title: "Error 500 Demo", robots: { index: false, follow: false } };

type Params = Record<string, string | string[] | undefined>;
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
const PICK_UP: PickUpData = { review: { href: "#review", title: "Two Knights vs tal_fan_77", day: "Today" }, bank: { due: 4, thumbs: THUMBS } };
const USER = { ref: null, initials: "KO", name: "knightowl_88" };
// Local: a "use client" module's constants are client references in a server page.
const ERROR_500_STATES: readonly Error500State[] = ["default", "retrying", "failed_again", "report_form", "reported"];
const EVENT_ID = "7f3c2a91e04b4c2d9a1b0123456789ab";

export default async function Error500Demo({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const state = pick(p.state, ERROR_500_STATES, "default");
  const chrome = pick(p.chrome, ["shell", "marketing"] as const, "shell");
  if (chrome === "marketing") {
    return (
      <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text">
        <MarketingTopNav />
        <main className="flex min-h-0 flex-1 flex-col">
          <ErrorBodyView state={state} eventId={EVENT_ID} homeHref="/" reportFailed={p.fail === "1"} />
        </main>
        <MarketingFooter variant="compact" />
      </div>
    );
  }
  return (
    <OfflineFrame user={USER}>
      <ErrorBodyView state={state} eventId={EVENT_ID} homeHref="/home" reportFailed={p.fail === "1"} after={<PickUpView data={PICK_UP} heading="500" />} />
    </OfflineFrame>
  );
}
