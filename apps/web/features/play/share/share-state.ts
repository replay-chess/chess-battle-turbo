// What `/s/<code>` shows for a viewer (phase-09 plan §4.7 states and variants, §11.1 access matrix). Pure: the page
// decides it on the server from the session (outside any cache) and the demo route from its query.
//
//   signed out           → `signed_out`: Start 7-Day Free Trial + Sign In (the public preview)
//   signed in, no member → `paywalled`: the trial or renew copy and RenewAction; Play vs Bot hidden (C3)
//   member               → `default`: Challenge a Friend + Play vs Bot
//   owner                → the variant adds "Shared by you", Copy Link and Stop Sharing (even when lapsed)
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import type { SharePublic } from "@repo/contracts/http/position-share";
import { paywallUrlFor } from "@/lib/auth/membership";
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { REPORT_COPY, SHARE_COPY } from "./copy";

export type ShareAccess = "signed_out" | "paywalled" | "member";

export type ShareViewer = {
  access: ShareAccess;
  owner: boolean;
  /** `paywalled` only. */
  reason: SubscriptionReason | null;
  /** The bottom bar: the member's name (signed out: "You") and their rating text (e.g. "1184"), or null. */
  name: string;
  rating: string | null;
  /** The viewer's plan price for "Renew · $5 / month". */
  price: { priceCents: number | null; interval: "month" | "year" | null } | null;
};

/** `shared_position_viewed.state` (AN SHARED_POSITION_STATES). */
export type ShareViewState = "default" | "not_found" | "paywalled" | "signed_out" | "owner";

export function viewStateOf(viewer: Pick<ShareViewer, "access" | "owner">): ShareViewState {
  if (viewer.owner) return "owner";
  if (viewer.access === "signed_out") return "signed_out";
  if (viewer.access === "paywalled") return "paywalled";
  return "default";
}

export type ViewerFacts = {
  signedIn: boolean;
  member: boolean;
  viewerRef: string | null;
  ownerRef: string | null;
  reason: SubscriptionReason | null;
  name: string | null;
  ratingLabel: string | null;
  price: ShareViewer["price"];
};

/** The number of a shell rating label ("Blitz 1184" → "1184", "Blitz 1184?" → "1184?"). */
export function ratingNumber(label: string | null): string | null {
  const m = label?.match(/(\d{3,4}\??)\s*$/);
  return m ? m[1]! : null;
}

export function shareViewerOf(f: ViewerFacts): ShareViewer {
  const access: ShareAccess = !f.signedIn ? "signed_out" : f.member ? "member" : "paywalled";
  return {
    access,
    owner: f.signedIn && f.viewerRef !== null && f.viewerRef === f.ownerRef,
    reason: access === "paywalled" ? (f.reason ?? "trial_available") : null,
    name: f.signedIn && f.name ? f.name : SHARE_COPY.you,
    rating: f.signedIn ? ratingNumber(f.ratingLabel) : null,
    price: f.price,
  };
}

/** "Report Position" shows on what someone else wrote: a note or a name (never to the sharer; BACKEND-COMPLIANCE.md C14). */
export function canReportShare(share: Pick<SharePublic, "note" | "sharer">, viewer: Pick<ShareViewer, "owner">): boolean {
  return !viewer.owner && (share.note !== null || share.sharer !== null);
}
/** The signed-out visitor's report: a mail to support with the link in it. */
export function reportMailHref(link: string): string {
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(REPORT_COPY.mailSubject)}&body=${encodeURIComponent(REPORT_COPY.mailBody(link))}`;
}

/** The aside's eyebrow. */
export function eyebrowOf(share: Pick<SharePublic, "sharer" | "title">, owner: boolean): string {
  if (owner) return SHARE_COPY.eyebrowOwner;
  const name = share.sharer?.displayName ?? SHARE_COPY.anonymous;
  // A game share's title already names the sharer ("From lucena_now's game"): the eyebrow does not say it twice
  // (verify-2 UI #3).
  if (share.title && share.title.toLowerCase().includes(name.toLowerCase())) return SHARE_COPY.eyebrowPlain;
  return SHARE_COPY.eyebrowFrom(name);
}

/**
 * The tags under the title: the side to move, the subtitle when it says more ("After 23…Qd6"; a game share's
 * "Move 29 · White to move" adds "Move 29" only: the side is not shown twice, verify-2 UI #3), the themes.
 */
export function tagsOf(share: Pick<SharePublic, "sideToMove" | "subtitle" | "themes">): string[] {
  const side = `${share.sideToMove === "w" ? "White" : "Black"} to move`;
  const tags = [side];
  const extra = (share.subtitle ?? "")
    .split(" · ")
    .map((part) => part.trim())
    .filter((part) => part && part.toLowerCase() !== side.toLowerCase())
    .join(" · ");
  if (extra) tags.push(extra);
  for (const t of share.themes) tags.push(t.replace(/[-_]+/g, " "));
  return tags.slice(0, 6);
}

/** "5:00" for the default clock. */
export function clockLabel(tc: { initialSeconds: number; incrementSeconds: number }): string {
  const m = Math.floor(tc.initialSeconds / 60);
  const s = tc.initialSeconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** The TcPreset key of the default clock ("5+0"). */
export function presetKeyOf(tc: { initialSeconds: number; incrementSeconds: number }): string {
  return `${Math.round(tc.initialSeconds / 60)}+${tc.incrementSeconds}`;
}

/**
 * Where the signed-out trial CTA goes and comes back to. The plan's `/sign-up?redirect_url=…&source=share` has no page
 * in this base (Clerk's sign-up lives in `/sign-in`; P11 owns a sign-up screen), so the trial starts from the paywall
 * the rest of the app uses (`/pricing?reason=required&redirect_url=/s/<code>`), which signs the visitor up and
 * returns here.
 */
export function signUpHref(code: string): string {
  return paywallUrlFor("trial_available", `/s/${code}`);
}
export function signInHref(code: string): string {
  return `/sign-in?${new URLSearchParams({ redirect_url: `/s/${code}` }).toString()}`;
}
