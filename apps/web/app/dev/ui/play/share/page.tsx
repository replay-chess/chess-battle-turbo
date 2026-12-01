import type { Metadata } from "next";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import { P09_SITE, sharePublicFixture } from "@repo/contracts/http/fixtures/p09";
import { AppShellView } from "@/components/shell/AppShellView";
import { ChromeProvider } from "@/components/shell/chrome-context";
import SharedPositionLoading from "@/app/(app)/s/[code]/loading";
import { SharedPositionNotFound, SharedPositionScreen } from "@/features/play/share/SharedPositionScreen";
import { shareViewerOf } from "@/features/play/share/share-state";
import { stageUser } from "../../stage/demo-data";

export const metadata: Metadata = { title: "Shared Position Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const STATES = ["default", "loading", "not_found", "creating", "paywalled"] as const;
const VARIANTS = ["member", "guest", "owner", "anonymous"] as const;
const REASONS: readonly SubscriptionReason[] = ["trial_available", "trial_used", "expired", "payment_failed"];
const VIEWER_REF = "cdemoviewer00000000000001";

/**
 * `/dev/ui/play/share` (phase-09 plan §4.7, §4.10; DR/V3PositionShare): the real shared-position screen on the contract
 * fixtures, no server, no network.
 *   state=<default|loading|not_found|creating|paywalled>   (default: default)
 *   variant=<member|guest|owner|anonymous>                 (default: member; guest = signed out, marketing header)
 *   kind=<practice|game|fen>   the share's source           reason=<trial_available|trial_used|expired|payment_failed>
 *   error=1   the inline "Couldn't create the game" banner   worst=1   the longest names and note
 *   chrome=none   no app shell (members)
 */
export default async function SharedPositionDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const state = (STATES as readonly string[]).includes(one(p.state) ?? "") ? (one(p.state) as (typeof STATES)[number]) : "default";
  const variant = (VARIANTS as readonly string[]).includes(one(p.variant) ?? "") ? (one(p.variant) as (typeof VARIANTS)[number]) : "member";
  const kind = one(p.kind) === "game" ? "game" : one(p.kind) === "fen" ? "fen" : "practice";
  const reasonParam = one(p.reason) as SubscriptionReason | undefined;
  const reason: SubscriptionReason = reasonParam && REASONS.includes(reasonParam) ? reasonParam : "trial_used";
  const worst = one(p.worst) === "1";

  const base = sharePublicFixture(kind, { worst });
  const share = variant === "anonymous" ? { ...base, sharer: null } : base;
  const signedOut = variant === "guest";
  const member = !signedOut && state !== "paywalled";
  const viewer = shareViewerOf({
    signedIn: !signedOut,
    member,
    viewerRef: signedOut ? null : VIEWER_REF,
    ownerRef: variant === "owner" ? VIEWER_REF : (share.sharer?.ref ?? null),
    reason: member || signedOut ? null : reason,
    name: worst ? "Alexandra Konstantinova-Petrovskaya" : "knightowl_88",
    ratingLabel: "Blitz 1184",
    price: { priceCents: 499, interval: "month" },
  });

  let screen: React.ReactNode;
  if (state === "loading") screen = <SharedPositionLoading />;
  else if (state === "not_found") screen = <SharedPositionNotFound code={share.code} signedIn={!signedOut} />;
  else
    screen = (
      <SharedPositionScreen
        key={`${state}-${variant}-${kind}-${reason}`}
        share={share}
        viewer={viewer}
        link={`${P09_SITE}/s/${share.code}`}
        demo={{ ...(state === "creating" ? { pending: "friend" as const } : {}), ...(one(p.error) === "1" ? { error: true } : {}) }}
      />
    );

  // Members get the app shell; signed-out visitors and non-members the page's own marketing header (chromeModeFor).
  if (!member || one(p.chrome) === "none") return <ChromeProvider mode="marketing">{screen}</ChromeProvider>;
  return (
    <AppShellView user={stageUser({ payment: false, stress: false })} demo currentKey="play">
      <ChromeProvider mode="shell">{screen}</ChromeProvider>
    </AppShellView>
  );
}
