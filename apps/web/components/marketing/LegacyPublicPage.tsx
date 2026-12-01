// LegacyPublicPage (WP0-SHELL; phase-11 interface check R0.1, R0.2). Wraps a pre-v3 public page that still uses Clerk
// or TanStack Query (the legacy Navbar's <SignedIn>, PricingContent's useAuth, How We Grade's NavAuth).
//
// - NEXT_PUBLIC_PUBLIC_V3 off (the default): renders its children only. The root layout provides Clerk and TanStack
//   as today, so the page's output is exactly today's.
// - On: the root no longer has those providers (D2), so the legacy page gets them here (AppProviders), and the
//   `data-rc-legacy-page` marker hides the (marketing)/(system) layout's v3 chrome (the legacy page draws its own
//   Navbar and Footer; CSS `:has()`, no JavaScript).
//
// Interim only: each package that ships a page's v3 variant (WP-A landing/pricing, WP-B content pages) renders
// `PUBLIC_V3 ? <V3 page/> : <legacy page/>`, after which the legacy branch never meets this wrapper with the switch
// on. Deleted in the post-flip cleanup with the legacy pages.
import { AppProviders } from "@/components/providers/AppProviders";
import { PUBLIC_V3 } from "@/lib/p11/switches";

export const LEGACY_PAGE_ATTR = "data-rc-legacy-page";

/**
 * @param providers false when the page's own layout already mounts AppProviders (`(marketing)/pricing`): Clerk's
 *   provider must not be nested.
 */
export function LegacyPublicPage({ children, providers = true }: { children: React.ReactNode; providers?: boolean }) {
  if (!PUBLIC_V3) return <>{children}</>;
  const marked = (
    <div data-rc-legacy-page="" className="contents">
      {children}
    </div>
  );
  return providers ? <AppProviders>{marked}</AppProviders> : marked;
}
