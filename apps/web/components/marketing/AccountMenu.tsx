"use client";

// fix-r16 item 3 (P12 dev tester pass: a signed-in non-member had no way to sign out): the signed-in account disc of the
// headers that carry no Clerk (MarketingTopNav's AuthHint, the Learn header, the activating page) opens a small menu,
// Your Profile and Sign Out. Sign Out is a full load of /sign-out, where Clerk runs (app/(auth)/sign-out). A disclosure,
// as ./PhoneMenu.tsx: Escape or a click outside closes it and gives focus back to the disc. No library (no Radix here).
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export const SIGN_OUT_HREF = "/sign-out";

export function AccountMenu({
  label,
  profileHref = "/profile",
  className,
  children,
}: {
  /** The disc's accessible name (starts with the visible initials, WCAG 2.5.3). */
  label: string;
  profileHref?: string;
  /** The disc button's classes (its 44 px box). */
  className?: string;
  /** The disc itself. */
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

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

  const item =
    "flex min-h-11 items-center px-3.5 text-sm text-cb-text no-underline hover:bg-cb-fill focus-visible:-outline-offset-2";
  return (
    <div ref={box} className="relative flex">
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className={cn("cursor-pointer border-0 bg-transparent p-0", className)}
        data-testid="mkt-account"
      >
        {children}
      </button>
      <div
        id={id}
        hidden={!open}
        className={cn(
          "absolute right-0 top-full z-40 mt-2 min-w-48 flex-col border border-cb-border bg-cb-bg py-1 shadow-[var(--cb-shadow-pop)]",
          open && "flex",
        )}
        data-testid="mkt-account-menu"
      >
        <Link href={profileHref} prefetch={false} className={item} onClick={() => setOpen(false)} data-testid="mkt-account-profile">
          Your Profile
        </Link>
        {/* A plain anchor: a full document load of the page that loads Clerk. */}
        <a href={SIGN_OUT_HREF} className={item} data-testid="mkt-account-sign-out">
          Sign Out
        </a>
      </div>
    </div>
  );
}
