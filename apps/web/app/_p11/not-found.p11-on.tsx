// The root 404 with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §4 S16, D3, D5, §9.1; boards V3Error404 `signed_out` /
// `signed_in`, V3iPhoneError404, V3iPadPError404). Owner WP-D.
//
// Static: built once and served to everyone from the CDN (no auth(), no cookies, no Clerk, no TanStack Query), so the
// document carries both chromes and NOT_FOUND_HINT_SCRIPT, inline before them, sets `html[data-rc-nf]` from Clerk's
// cookies before the first paint (lib/errors/not-found-hint.ts):
//   - "member" (signed in, `md.entitled`) → the static app shell frame (StaticShellFrame: sidebar / rail / tab bar,
//     Home current), "Go home" → /home, and on iPad portrait "Or pick up where you left off" from the device's data;
//   - otherwise → the marketing top nav (its own signed-in hint for "in") + compact footer, "Go home" → /.
// The hidden frame is `display: none` (out of the accessibility tree). One viewport (lock) in both. The search asks
// GET /api/search through the plain fetcher (lib/search/fetch-search.ts).
//
// Variant point: compiled in place of ./not-found.p11-off.tsx (config/build/p11.mjs).
import type { Metadata } from "next";
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { NotFoundBody } from "@/components/system/NotFoundBody";
import { NotFoundPath } from "@/components/system/NotFoundPath";
import { NotFoundSearchStatic } from "@/components/system/NotFoundSearch";
import { PickUpWhereYouLeftOff } from "@/components/system/PickUpWhereYouLeftOff";
import { StaticShellFrame } from "@/components/system/StaticShellFrame";
import { NOT_FOUND_HINT_SCRIPT } from "@/lib/errors/not-found-hint";

export const notFoundMetadata: Metadata = {
  title: "Page Not Found",
  // fix-r15 item 3: Next writes the 404's noindex robots tag itself; a value here was a second tag.
  robots: null,
};

export function NotFoundPage() {
  return (
    <>
      {/* lib/errors/not-found-hint.ts: html[data-rc-nf] = member | in | out, before the chrome below paints. */}
      <script dangerouslySetInnerHTML={{ __html: NOT_FOUND_HINT_SCRIPT }} />
      <div
        data-nf-frame="marketing"
        data-testid="nf-frame-marketing"
        className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text [html[data-rc-nf=member]_&]:hidden"
      >
        <MarketingTopNav phoneTitle={null} />
        <main id="nf-main" className="flex min-h-0 flex-1 flex-col">
          <NotFoundBody
            kind="page"
            pathLine={<NotFoundPath prefix="404" variant="auto" />}
            search={<NotFoundSearchStatic signedIn={false} />}
            homeHref="/"
          />
        </main>
        <MarketingFooter variant="compact" />
      </div>
      <div data-nf-frame="shell" data-testid="nf-frame-shell" className="hidden [html[data-rc-nf=member]_&]:contents">
        <StaticShellFrame>
          <NotFoundBody
            kind="page"
            pathLine={<NotFoundPath prefix="404" variant="auto" />}
            search={<NotFoundSearchStatic signedIn />}
            homeHref="/home"
            after={<PickUpWhereYouLeftOff heading="404" />}
          />
        </StaticShellFrame>
      </div>
    </>
  );
}
