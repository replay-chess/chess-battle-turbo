"use client";

// The top-nav links with `aria-current` on the current section (phase-11 plan §4.0). A client island only for
// `usePathname()`: the static layout cannot know the page it wraps.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { PROVIDER_ROUTE, TABLET_NAV_LINKS, TOP_NAV_LINKS, currentHref } from "./nav";
import { MKT_NAV_LINK } from "./styles";

/** `set` picks the desktop links or the iPad bar's (the link data holds RegExps, which cannot cross to a client prop). */
export function NavLinks({ set, className, label = "Main" }: { set: "top" | "tablet"; className?: string; label?: string }) {
  const pathname = usePathname() ?? "/";
  const links = set === "top" ? TOP_NAV_LINKS : TABLET_NAV_LINKS;
  const current = currentHref(links, pathname);
  return (
    <nav aria-label={label} className={className}>
      {links.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          prefetch={PROVIDER_ROUTE.test(l.href) ? false : undefined}
          aria-current={l.href === current ? "page" : undefined}
          className={cn(MKT_NAV_LINK)}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
