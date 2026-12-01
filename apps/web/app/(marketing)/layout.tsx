// The (marketing) route group (phase-11 plan D1; interface check R0.4): landing, pricing, How we grade, about, help,
// contact, legal, blog, press, careers, community, docs. URLs are unchanged (the group adds no segment).
//
// A Phase 11 variant point (R0.1, R0.3): NEXT_PUBLIC_PUBLIC_V3 off → children only (today's pages, today's chrome, the
// root's providers); on → the marketing shell (MarketingTopNav, MarketingFooter; no Clerk, no TanStack Query: D2).
// See app/_p11/marketing.p11-{off,on}.tsx.
import { MarketingLayoutBody } from "../_p11/marketing.p11-off";

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return <MarketingLayoutBody>{children}</MarketingLayoutBody>;
}
