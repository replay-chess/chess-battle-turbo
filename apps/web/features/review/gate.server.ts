// The review page gate (phase-03 plan §4.1, §11.1): signed out → sign-in; not onboarded → onboarding; not a member →
// /pricing?reason=…&redirect_url=/review/<ref> (lapsed members read only with `review-lapsed-read`, B26, P3-Q1);
// `review-v3` off → the legacy /analysis page, which still serves reviews until the H3 cut-over. Used by the layout
// (the redirect happens before loading.tsx streams) and by the page (soft navigations skip layouts); both read the
// same React-cached viewer and flags, so the second call costs nothing.
import "server-only";
import { redirect } from "next/navigation";
import { pageGateRedirect } from "@/lib/auth/guards";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { getFlags, type FlagValues } from "@/lib/flags";

export async function reviewGate(ref: string, path = "", options: { write?: boolean } = {}): Promise<{ viewer: Viewer; flags: FlagValues }> {
  const returnTo = `/review/${encodeURIComponent(ref)}${path}`;
  const viewer = await getViewer();
  if (!viewer) redirect(`/sign-in?redirect_url=${encodeURIComponent(returnTo)}`);
  const flags = await getFlags(viewer);
  // fix-r8 (A1): a page that exists to WRITE (Share: Create Link is A10, 402 for a lapsed member) never takes the
  // lapsed-read pass; the lapsed member goes to pricing like any other paid write (B26 reads only).
  const allowLapsedRead = !options.write && flags["review-lapsed-read"];
  const target = pageGateRedirect(viewer, { returnTo, allowLapsedRead });
  if (target) redirect(target);
  if (!flags["review-v3"]) redirect(`/analysis/${encodeURIComponent(ref)}`);
  return { viewer, flags };
}
