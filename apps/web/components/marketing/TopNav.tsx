// MarketingTopNav (phase-11 plan §4.0; boards: every v3pub desktop board `.tn`, V3iPadLanding, V3iPhoneLanding,
// V3iPhonePricing). Server component with three small client islands: the section links (`aria-current`), the cookie
// auth hint (no Clerk, D3) and the phone bar.
//
// Desktop (≥ 1100 px): 64 px (48 px at max-height 640), padding 0 32 px, logo 36 px (28 px short) + serif wordmark → /,
// `nav aria-label="Main"` Coaching / Learn / Blog / Pricing, and on the right the auth hint. iPad (640–1099 px): logo,
// How It Works, Pricing, Sign In. Phone (< 640 px): logo + Sign In on `/`, a back-arrow title bar on sub-pages; Android
// adds no extra rule here (the safe-area padding is the page's). Used by the (marketing) layout, the static 404 and,
// after their merges, P8's signed-out catalogue chrome and P10's guest profile (cross-phase notes).
import Image from "next/image";
import Link from "next/link";
import { AuthHint } from "./AuthHint";
import { NavLinks } from "./NavLinks";
import { PhoneBar } from "./PhoneBar";

function Logo({ size }: { size: "lg" | "md" | "sm" }) {
  const box = size === "lg" ? "size-9 [@media(max-height:640px)]:size-7" : size === "md" ? "size-8" : "size-7";
  return (
    <Link
      href="/"
      aria-label="ReplayChess home"
      className="flex min-h-11 items-center gap-2.5 pl-0 text-cb-text no-underline max-sm:pl-3"
      data-testid="mkt-logo"
    >
      <Image src="/chess-logo-bnw.png" alt="" width={36} height={36} priority className={box} />
      <span className="font-serif text-[1.375rem] leading-none max-sm:text-xl">ReplayChess</span>
    </Link>
  );
}

/**
 * `phoneTitle` overrides the phone bar's title, which otherwise follows the path. The static root 404 passes `null`
 * (logo + Sign In): it is prerendered once as `/_not-found` and served for every URL, so a path-derived title would
 * differ between the HTML and the hydrating client (React #418 on e.g. `/blog/x/y`).
 */
export function MarketingTopNav({ phoneTitle }: { phoneTitle?: string | null } = {}) {
  return (
    <header
      data-testid="mkt-topnav"
      className="sticky top-0 z-30 flex-none border-b border-cb-border bg-cb-backdrop backdrop-blur-md pt-[env(safe-area-inset-top)]"
    >
      <div className="hidden h-16 items-center gap-7 px-8 min-[68.75rem]:flex [@media(max-height:640px)]:h-12">
        <Logo size="lg" />
        <NavLinks set="top" className="flex gap-[22px]" />
        <div className="ml-auto">
          <AuthHint />
        </div>
      </div>
      <div className="hidden h-[60px] items-center gap-4 px-6 sm:flex min-[68.75rem]:hidden">
        <Logo size="md" />
        <span className="flex-auto" />
        <NavLinks set="tablet" className="flex gap-4" />
        <AuthHint />
      </div>
      <div className="sm:hidden">
        <PhoneBar logo={<Logo size="sm" />} title={phoneTitle} />
      </div>
    </header>
  );
}

export default MarketingTopNav;
