// /dev/ui/p11/error-404 (phase-11 plan S16; boards V3Error404 `signed_out` / `signed_in` / `missing_game`,
// V3iPhoneError404, V3iPadPError404; owner WP-D): every state for design review, `?state=` and `?q=` (a typed query: the
// live public search answers it). Fixed copy: the boards' sample path and, on iPad portrait, the boards' "pick up" data
// (the live pages read the member's device snapshots: e2e/specs/system/errors.spec.ts reaches them from real rows).
import type { Metadata } from "next";
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { NotFoundBody } from "@/components/system/NotFoundBody";
import { NotFoundSearchStatic } from "@/components/system/NotFoundSearch";
import { OfflineFrame } from "@/components/system/OfflineView";
import { PickUpView, type PickUpData } from "@/components/system/PickUpWhereYouLeftOff";

export const metadata: Metadata = { title: "Error 404 Demo", robots: { index: false, follow: false } };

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
const STATES = ["signed_out", "signed_in", "missing_game"] as const;
const line = (text: string) => <p className="text-overline m-0 max-w-full truncate">{text}</p>;

export default async function Error404Demo({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const state = pick(p.state, STATES, "signed_out");
  const q = typeof p.q === "string" ? p.q.slice(0, 64) : "";
  if (state === "signed_out") {
    return (
      <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text">
        <MarketingTopNav />
        <main className="flex min-h-0 flex-1 flex-col">
          <NotFoundBody kind="page" pathLine={line("404 · /legends/kasparov-topalov-1899")} search={<NotFoundSearchStatic signedIn={false} demo initialQ={q} />} homeHref="/" />
        </main>
        <MarketingFooter variant="compact" />
      </div>
    );
  }
  return (
    <OfflineFrame user={USER}>
      {state === "signed_in" ? (
        <NotFoundBody
          kind="page"
          pathLine={line("404 · /legends/kasparov-topalov-1899")}
          search={<NotFoundSearchStatic signedIn demo initialQ={q} />}
          homeHref="/home"
          after={<PickUpView data={PICK_UP} heading="404" />}
        />
      ) : (
        <NotFoundBody kind="missing_game" pathLine={line("Game · /game/rc-8f21k")} />
      )}
    </OfflineFrame>
  );
}
