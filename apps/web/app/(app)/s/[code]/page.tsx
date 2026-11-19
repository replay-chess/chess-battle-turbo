// `/s/<code>` (phase-09 plan §4.7, §5.3 row `/s/[code]`, §9.3, §11.1): a shared position. Public (route class
// `/s/(.*)`; `noindex` in the metadata and as a header from next.config.js). The layout already decided 404 / redirect;
// this page reads the same request-cached loaders and decides the viewer's variant on the server, outside the data
// cache (signed out, paywalled with its reason, member, owner). No client fetch on load.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { positionShareImagePath, positionSharePath } from "@repo/contracts/http/play-paths";
import { normaliseCode } from "@repo/game-core/codes/normalise";
import { ratingText } from "@/features/play/challenge/challenge-copy";
import { SHARE_COPY } from "@/features/play/share/copy";
import { SharedPositionScreen } from "@/features/play/share/SharedPositionScreen";
import { shareViewerOf } from "@/features/play/share/share-state";
import { reasonFor } from "@/lib/auth/membership";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { loadSharePublic } from "@/lib/data/shares";
import { appUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ code: string }> };

const NOINDEX = { index: false, follow: false } as const;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const code = normaliseCode("share", decodeURIComponent((await params).code));
  const read = code ? await loadSharePublic(code) : null;
  if (!code || !read || read.state !== "live") return { title: SHARE_COPY.notFoundTitle, robots: NOINDEX, referrer: "no-referrer" };
  const share = read.share;
  const title = share.title ?? SHARE_COPY.untitled;
  const description = share.note ? `“${share.note}” ${SHARE_COPY.explain}` : SHARE_COPY.explain;
  const image = appUrl(positionShareImagePath(code, share.imageVersion));
  return {
    title: share.title ? `${share.title} · Shared Position` : "Shared Position",
    description,
    robots: NOINDEX, referrer: "no-referrer",
    alternates: { canonical: appUrl(positionSharePath(code)) },
    openGraph: { type: "website", title, description, url: appUrl(positionSharePath(code)), images: [{ url: image, width: 1200, height: 630, alt: title }] },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

/**
 * The viewer's bar rating: the pool of the share's default clock (POSITION_SHARE_DEFAULT_TC 5+0 → Blitz), "1184?" while
 * provisional, as the /join bars (plan §4.7 "knightowl_88 1184 · White"; verify-2 UI #4: the bar showed the name only).
 * No row and nothing to seed from: the shell's label, if any.
 */
function viewerRatingLabel(viewer: Viewer): string | null {
  const r = viewer.ratings?.find((x) => x.pool === "BLITZ");
  if (r && r.source !== "default") return ratingText({ rating: Math.round(r.rating), provisional: r.games < 5 });
  return viewer.user.ratingLabel ?? null;
}

export default async function SharedPositionPage({ params }: Props) {
  const code = normaliseCode("share", decodeURIComponent((await params).code));
  if (!code) notFound();
  const [viewer, read] = await Promise.all([getViewer(), loadSharePublic(code)]);
  if (read.state !== "live") notFound();
  const facts = shareViewerOf({
    signedIn: viewer !== null,
    member: viewer?.entitlement.member ?? false,
    viewerRef: viewer?.ref ?? null,
    ownerRef: read.ownerRef,
    reason: viewer && !viewer.entitlement.member ? reasonFor(viewer) : null,
    name: viewer?.user.name ?? null,
    ratingLabel: viewer ? viewerRatingLabel(viewer) : null,
    price: viewer ? { priceCents: viewer.entitlement.priceCents ?? null, interval: viewer.entitlement.interval ?? null } : null,
  });
  return <SharedPositionScreen share={read.share} viewer={facts} link={appUrl(positionSharePath(code))} />;
}
