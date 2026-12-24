// Marketing navigation data (phase-11 plan §4.0): the top-nav links, the iPad links, the footer columns and the phone
// sub-page titles. Pure data, shared by the server chrome and its two client islands.

export type MarketingNavLink = {
  label: string;
  href: string;
  /** Paths for which the link is `aria-current`. */
  match?: RegExp;
};

/**
 * Hrefs whose pages mount Clerk and TanStack Query (AppProviders: pricing, the catalogue in `(app)`, auth, the app).
 * The chrome does not prefetch them, so a static marketing page never downloads those chunks before the visitor heads
 * there (D2).
 */
// how-we-grade: P3's page still renders inside LegacyPublicPage with the app providers (Clerk, TanStack Query); a
// prefetch from a static page would download them (regression: landing-prefetch-providers).
export const PROVIDER_ROUTE = /^\/(pricing|legends|openings|sign-in|sign-up|play|profile|home|how-we-grade)(\/|$|\?|#)/;

/** Desktop `.tn-links` (V3Landing and every v3pub desktop board). */
export const TOP_NAV_LINKS: readonly MarketingNavLink[] = [
  { label: "Coaching", href: "/#how" },
  { label: "Learn", href: "/legends", match: /^\/(legends|openings|learn)(\/|$)/ },
  { label: "Blog", href: "/blog", match: /^\/blog(\/|$)/ },
  { label: "Pricing", href: "/pricing", match: /^\/pricing$/ },
];

/** iPad portrait bar (V3iPadLanding): How It Works, Pricing. */
export const TABLET_NAV_LINKS: readonly MarketingNavLink[] = [
  { label: "How It Works", href: "/#how" },
  { label: "Pricing", href: "/pricing", match: /^\/pricing$/ },
];

/** The link that is current for `pathname`, if any (one at most). */
export function currentHref(links: readonly MarketingNavLink[], pathname: string): string | null {
  return links.find((l) => l.match?.test(pathname))?.href ?? null;
}

/** Phone sub-pages draw a back-arrow title bar (V3iPhonePricing); `/` draws the logo + "Sign In". */
const PHONE_TITLES: readonly [RegExp, string][] = [
  [/^\/pricing$/, "Pricing"],
  [/^\/how-we-grade$/, "How We Grade"],
  [/^\/about$/, "About"],
  [/^\/help$/, "Help"],
  [/^\/contact$/, "Contact"],
  [/^\/terms$/, "Terms"],
  [/^\/privacy$/, "Privacy"],
  [/^\/cookies$/, "Cookies"],
  [/^\/licenses$/, "Licences"],
  [/^\/delete-account$/, "Delete Account"],
  [/^\/blog(\/|$)/, "Blog"],
  [/^\/press$/, "Press"],
  [/^\/careers$/, "Careers"],
  [/^\/community$/, "Community"],
];

/** The phone title bar's label for a sub-page; null on `/` and on pages that keep the logo bar. */
export function phoneTitleFor(pathname: string): string | null {
  return PHONE_TITLES.find(([re]) => re.test(pathname))?.[1] ?? null;
}

export type FooterColumn = { heading: string; links: readonly { label: string; href: string }[] };

/** The full footer's four link columns (V3Landing footer). */
export const FOOTER_COLUMNS: readonly FooterColumn[] = [
  {
    heading: "Product",
    links: [
      { label: "How It Works", href: "/#how" },
      { label: "Pricing", href: "/pricing" },
      { label: "How We Grade", href: "/how-we-grade" },
    ],
  },
  {
    heading: "Learn",
    // seo-r1: the openings catalogue and the featured article join the footer's internal links.
    links: [
      { label: "Blog", href: "/blog" },
      { label: "Chess Legends", href: "/legends" },
      { label: "Chess Openings", href: "/openings" },
      { label: "Game of the Century", href: "/blog/game-of-the-century-byrne-vs-fischer-1956" },
      { label: "Help Center", href: "/help" },
    ],
  },
  {
    heading: "Company",
    links: [
      { label: "About", href: "/about" },
      { label: "Contact", href: "/contact" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { label: "Terms", href: "/terms" },
      { label: "Privacy", href: "/privacy" },
      { label: "Cookies", href: "/cookies" },
      { label: "Licences", href: "/licenses" },
    ],
  },
];

/** The full footer's "More" line (§4.0: press, careers, community move out of the columns). */
export const FOOTER_MORE: readonly { label: string; href: string }[] = [
  { label: "Press", href: "/press" },
  { label: "Careers", href: "/careers" },
  { label: "Community", href: "/community" },
];

/** The compact footer (one-viewport pages: About, Help, Contact, Legal, the signed-out 404). */
export const COMPACT_FOOTER_LINKS: readonly { label: string; href: string }[] = [
  { label: "About", href: "/about" },
  { label: "Help", href: "/help" },
  { label: "Contact", href: "/contact" },
  { label: "Terms", href: "/terms" },
  { label: "Privacy", href: "/privacy" },
];
