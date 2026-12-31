/**
 * MarketingTopNav v1 (P8 plan D8-1, §4 "Shell modes"; the `.tn` header of every v3pub board; P11 plan §4 row
 * `MarketingTopNav`). A server component with one client island (`AuthHint`). It reads no session, no headers and no
 * cookies, so a page that renders it stays static.
 *
 * Layout: 64 px high (48 px at `max-height: 640px`), padding 0 32 px (0 20 px at ≤ 1100 px), a bottom hairline and a
 * translucent paper background. Left: the logo (36 px; 28 px short) and the serif wordmark → `/`. `nav "Main"`:
 * Coaching → `/#how`, Learn → `/legends`, Blog → `/blog`, Pricing → `/pricing`, the current one underlined with
 * `aria-current="page"`. Right: `AuthHint`. On phones (≤ 600 px) the wordmark and the first three links hide.
 *
 * ── Contract for P11 (who owns and extends this component; P8 built v1) ─────────────────────────────────────────
 * - Props are additive only: new props must be optional and default to today's rendering, so every P8 page keeps
 *   compiling and looking the same. Do not rename `current`, `signedInCta` or `returnTo`, nor change their values.
 * - `current` keys are stable ("coaching" | "learn" | "blog" | "pricing"); P11 may add keys.
 * - The test ids `mkt-nav`, `mkt-nav-<key>` and `mkt-auth*` (AuthHint) are used by P8's e2e specs: keep them.
 * - Height tokens (64/48 px) are what P8's one-viewport pages subtract (`ViewportStage` `topbarAlways`).
 * - It must stay server-renderable without Clerk: P11's provider split (D2) removes ClerkProvider from these pages.
 */
import Image from "next/image";
import Link from "next/link";
import { AuthHint, type AuthHintProps } from "./LearnAuthHint";
import { cn } from "@/lib/utils";

export type MarketingNavKey = "coaching" | "learn" | "blog" | "pricing";

export type MarketingTopNavProps = {
  /** The section this page belongs to (underlined, `aria-current="page"`); none by default. */
  current?: MarketingNavKey | null;
  /** AuthHint's signed-in button: "play" (default) or "home" (the positions catalogue, V3TryCatalogue). */
  signedInCta?: AuthHintProps["signedInCta"];
  /** Where Sign In returns to. */
  returnTo?: string;
  /** The main nav's accessible name, default "Main"; only a page showing several headers (the gallery) changes it. */
  navLabel?: string;
  /** Forces AuthHint's variant (the /dev/ui gallery only). */
  authPreview?: AuthHintProps["preview"];
  className?: string;
};

export const MARKETING_NAV: readonly { key: MarketingNavKey; href: string; label: string; wide: boolean }[] = [
  { key: "coaching", href: "/#how", label: "Coaching", wide: true },
  { key: "learn", href: "/legends", label: "Learn", wide: true },
  { key: "blog", href: "/blog", label: "Blog", wide: true },
  { key: "pricing", href: "/pricing", label: "Pricing", wide: false },
];

// Links out of the Learn section are not prefetched: on a production build `<Link>` prefetch downloads the target
// page's JS, and today `/`, `/blog` and `/pricing` are the legacy marketing pages (chess.js and more), which the
// public Learn pages must never load (P8 plan §9.5). P11 may turn prefetch back on with its own light pages.
const LINK =
  "inline-flex min-h-11 items-center font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase no-underline hover:text-cb-text aria-[current=page]:text-cb-text aria-[current=page]:shadow-[inset_0_-2px_0_var(--cb-accent)]";

export function MarketingTopNav({ current = null, signedInCta, returnTo, navLabel = "Main", authPreview, className }: MarketingTopNavProps) {
  return (
    <header
      className={cn(
        "flex h-16 shrink-0 items-center gap-7 border-b border-cb-border bg-cb-bg/85 px-8 backdrop-blur-sm narrow:gap-4.5 narrow:px-5 vh640:h-12 tabbar:gap-3 tabbar:px-4",
        className,
      )}
      data-testid="mkt-nav"
    >
      <Link
        href="/"
        prefetch={false}
        className="flex min-h-11 min-w-11 shrink-0 items-center gap-2.5 text-cb-text no-underline"
        data-testid="mkt-nav-home"
      >
        <Image src="/chess-logo-bnw.png" alt="ReplayChess home" width={36} height={36} className="size-9 shrink-0 vh640:size-7 dark:invert" />
        <span aria-hidden="true" className="font-serif text-[1.375rem]/none [@media(max-width:600px)]:hidden">
          ReplayChess
        </span>
      </Link>
      <nav aria-label={navLabel} className="flex gap-5.5 narrow:gap-3.5">
        {MARKETING_NAV.map((l) => (
          <Link
            key={l.key}
            href={l.href}
            prefetch={l.key === "learn" ? undefined : false}
            aria-current={current === l.key ? "page" : undefined}
            className={cn(LINK, l.wide && "[@media(max-width:600px)]:hidden")}
            data-testid={`mkt-nav-${l.key}`}
          >
            {l.label}
          </Link>
        ))}
      </nav>
      <AuthHint signedInCta={signedInCta} returnTo={returnTo} preview={authPreview} />
    </header>
  );
}
