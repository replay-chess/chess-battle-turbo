// MarketingFooter (phase-11 plan §4.0; boards: V3Landing footer (full), V3About/V3Help/V3Contact/V3Legal (compact)).
// Server component; the "Cookie settings" entry is the only island and appears only with NEXT_PUBLIC_CONSENT_BAR on.
//
// Full (scrolling pages): brand + "Chess coaching built from your own games.", Product, Learn, Company, Legal columns,
// a "More" line (Press, Careers, Community) and the bottom row. Compact (one-viewport pages): one 40 px line, hidden
// below 620 px of height (a 900 px screen at 150 % zoom). The boards' `.tall` rule dropped it from 700 px, which on a
// 1440×682 laptop left /about with no footer and no "Cookie settings" while half the screen was empty (staging pass
// 8-9-11 m11); the one-viewport pages scroll their own content region, so the 40 px only shortens that region. The legal entity name of the boards' "[COMPANY NAME] · [YEAR]" is
// owner-authored (interface check R0.11): lib/site/legal-entity.ts `LEGAL_ENTITY_NAME`, left out of the line while
// unset (the dev site printed the placeholder "[Legal entity name]", staging pass 8-9-11 m1).
// Links keep 44 px rows on touch screens of any width (iPad portrait), 20 px rows only with a fine pointer from sm up.
import Link from "next/link";
import { CONSENT_BAR } from "@/lib/p11/switches";
import { footerLegalLine } from "@/lib/site/legal-entity";
import { cn } from "@/lib/utils";
import { CookieSettingsButton } from "./CookieSettingsButton";
import { COMPACT_FOOTER_LINKS, FOOTER_COLUMNS, FOOTER_MORE, PROVIDER_ROUTE } from "./nav";
import { MKT_LABEL } from "./styles";

// seo-r1: one class (app/globals.css `mkt-footer-link`) for what were nine utilities on every link: the same styles,
// about 4 KB less HTML and RSC payload on every page that carries the full footer.
const LINK = "mkt-footer-link";
const BUILD_YEAR = new Date().getUTCFullYear();

export function MarketingFooter({ variant = "full", className }: { variant?: "full" | "compact"; className?: string }) {
  if (variant === "compact") {
    return (
      <footer
        data-testid="mkt-footer-compact"
        className={cn(
          "flex h-11 flex-none items-center gap-[18px] border-t border-cb-border px-8 text-xs text-cb-text-soft max-sm:hidden vh620:hidden",
          className,
        )}
      >
        <span className="font-mono">♟ ReplayChess</span>
        <span className="flex-auto" />
        {COMPACT_FOOTER_LINKS.map((l) => (
          <Link key={l.href} href={l.href} className="tap-target text-cb-text-soft hover:text-cb-text">
            {l.label}
          </Link>
        ))}
        {CONSENT_BAR ? <CookieSettingsButton className="tap-target min-h-0 text-cb-text-soft" /> : null}
      </footer>
    );
  }
  return (
    <footer
      data-testid="mkt-footer"
      className={cn("flex flex-col gap-8 border-t border-cb-border px-8 pt-12 pb-[max(2rem,env(safe-area-inset-bottom))] max-sm:px-4", className)}
    >
      <div className="mx-auto grid w-full max-w-[1280px] grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))] gap-8 max-[68.75rem]:grid-cols-3 max-sm:grid-cols-2">
        <div className="flex flex-col gap-2.5 max-[68.75rem]:col-span-3 max-sm:col-span-2">
          <span className="font-serif text-2xl">ReplayChess</span>
          <p className="m-0 max-w-[280px] text-sm text-cb-text-secondary">Chess coaching built from your own games.</p>
        </div>
        {FOOTER_COLUMNS.map((col) => (
          <div key={col.heading} className="flex flex-col gap-2 max-sm:gap-0">
            <h2 className={cn(MKT_LABEL, "m-0 mb-1")}>{col.heading}</h2>
            {col.links.map((l) => (
              <Link key={l.href} href={l.href} prefetch={PROVIDER_ROUTE.test(l.href) ? false : undefined} className={LINK}>
                {l.label}
              </Link>
            ))}
          </div>
        ))}
      </div>
      <div className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center gap-x-4 gap-y-1 text-sm text-cb-text-secondary">
        <span className={MKT_LABEL}>More</span>
        {FOOTER_MORE.map((l) => (
          <Link key={l.href} href={l.href} className={LINK}>
            {l.label}
          </Link>
        ))}
      </div>
      <div className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center justify-between gap-x-4 font-mono text-xs text-cb-text-soft">
        <span data-testid="mkt-footer-legal">{footerLegalLine(BUILD_YEAR)}</span>
        {CONSENT_BAR ? <CookieSettingsButton className="font-mono text-xs text-cb-text-soft" /> : null}
      </div>
    </footer>
  );
}

export default MarketingFooter;
