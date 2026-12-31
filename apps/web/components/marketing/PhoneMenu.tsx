"use client";

// The phone header's menu (phase-11 plan §4.0 P/A): the four top-nav sections (Coaching, Learn, Blog, Pricing) behind
// one 44 px button. The boards draw the phone bar with the logo and "Sign In" only, which left Learn, Blog and Pricing
// reachable from the footer alone, below every page (staging pass 8-9-11 m10). A disclosure, not a dialog: the list
// opens under the bar, Escape or a click outside closes it and gives focus back to the button, a link closes it.
// No library: the marketing pages carry no Radix.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useAuthHint } from "./AuthHint";
import { SIGN_OUT_HREF } from "./AccountMenu";
import { PROVIDER_ROUTE, TOP_NAV_LINKS, currentHref } from "./nav";

export function PhoneMenu() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pathname = usePathname() ?? "/";
  const current = currentHref(TOP_NAV_LINKS, pathname);
  // fix-r16 item 3: signed in, the phone's account entries (the desktop disc's menu): Your Profile, Sign Out.
  const signedIn = useAuthHint().signedIn;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (box.current && e.target instanceof Node && !box.current.contains(e.target)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <div ref={box} className="flex">
      <button
        ref={button}
        type="button"
        aria-label="Menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="flex size-11 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-cb-text"
        data-testid="mkt-phone-menu"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
        </svg>
      </button>
      <nav
        id={id}
        aria-label="Main"
        hidden={!open}
        className={cn("absolute inset-x-0 top-full z-40 flex-col border-b border-cb-border bg-cb-bg px-2 py-1 shadow-[var(--cb-shadow-pop)]", open && "flex")}
        data-testid="mkt-phone-menu-list"
      >
        {TOP_NAV_LINKS.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            prefetch={PROVIDER_ROUTE.test(l.href) ? false : undefined}
            aria-current={l.href === current ? "page" : undefined}
            onClick={() => setOpen(false)}
            className="flex min-h-11 items-center px-3 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase no-underline aria-[current=page]:text-cb-text"
          >
            {l.label}
          </Link>
        ))}
        {signedIn ? (
          <>
            <hr className="my-1 border-0 border-t border-cb-border" />
            <Link href="/profile" prefetch={false} onClick={() => setOpen(false)} className="flex min-h-11 items-center px-3 text-sm text-cb-text no-underline" data-testid="mkt-phone-profile">
              Your Profile
            </Link>
            <a href={SIGN_OUT_HREF} className="flex min-h-11 items-center px-3 text-sm text-cb-text no-underline" data-testid="mkt-phone-sign-out">
              Sign Out
            </a>
          </>
        ) : null}
      </nav>
    </div>
  );
}
