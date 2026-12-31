// The chrome of a public page that has no v3 board of its own, switch ON (FIX-1, verify-1 plan M4): the (marketing)
// shell already draws the v3 TopNav and footer, and the page reads no session, so no Clerk and no legacy Navbar. Variant
// point: compiled in place of ./PublicPageChrome.p11-off.tsx (config/build/p11.mjs).

/** The page header's top padding under the sticky v3 TopNav. */
export const CHROME_HEADER_TOP: string = "pt-12 sm:pt-16";

export function PublicPageChrome({ breadcrumbLabel, children }: { breadcrumbLabel: string; children: React.ReactNode }) {
  void breadcrumbLabel;
  return <div className="bg-cb-bg text-cb-text">{children}</div>;
}
