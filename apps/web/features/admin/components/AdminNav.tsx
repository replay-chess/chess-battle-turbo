"use client";
// The v3 admin shell (phase-12 plan §4.9; board V4Admin `.adm` / `.anav`): its own left nav (208 px, 64 px icons only
// under 1100 px), no app rail, and the main area in lock mode (the page never scrolls on a desktop; the panels do).
// Under 1100 px a Banner "Admin works best on a larger screen." sits above the content; nothing is hidden. On phones the
// panels stack and the main area scrolls (the console is a desktop tool; the plan budgets only desktop layouts).
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Crown, Flag, LayoutGrid, LogOut, Grid3x3, Trophy } from "lucide-react";
import { Banner } from "@/components/ui/banner";
import { cn } from "@/lib/utils";

export const ADMIN_NAV = [
  { href: "/admin", label: "Dashboard", icon: LayoutGrid, exact: true },
  { href: "/admin/positions", label: "Positions", icon: Grid3x3, exact: false },
  { href: "/admin/legends", label: "Legends", icon: Crown, exact: false },
  { href: "/admin/tournaments", label: "Tournaments", icon: Trophy, exact: false },
  { href: "/admin/reports", label: "Reports", icon: Flag, exact: false },
] as const;

export function isCurrent(pathname: string, href: string, exact: boolean): boolean {
  return exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

export function AdminNav() {
  const pathname = usePathname() ?? "/admin";
  return (
    <nav
      aria-label="Admin"
      data-testid="admin-nav"
      className="flex w-[208px] shrink-0 flex-col gap-1 border-r border-cb-border bg-cb-fill px-3 py-4 narrow:w-16 narrow:px-2 admin-stack:w-full admin-stack:flex-row admin-stack:flex-wrap admin-stack:border-r-0 admin-stack:border-b admin-stack:px-2 admin-stack:py-2"
    >
      <Link href="/admin" className="flex min-h-[52px] items-center gap-2.5 px-3 text-cb-text no-underline narrow:justify-center narrow:px-0 admin-stack:min-h-11">
        <Crown aria-hidden className="size-6 shrink-0" />
        <span className="font-serif text-[1.125rem] narrow:sr-only">Admin</span>
      </Link>
      {ADMIN_NAV.map(({ href, label, icon: Icon, exact }) => {
        const current = isCurrent(pathname, href, exact);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? "page" : undefined}
            className={cn(
              "flex min-h-11 items-center gap-2.5 px-3 text-[0.875rem] no-underline narrow:justify-center narrow:px-0 admin-stack:shrink-0 admin-stack:px-3",
              current ? "bg-cb-accent text-cb-accent-fg" : "text-cb-text-secondary hover:text-cb-text",
            )}
          >
            <Icon aria-hidden className="size-[18px] shrink-0" />
            <span className="narrow:sr-only admin-stack:not-sr-only">{label}</span>
          </Link>
        );
      })}
      <Link
        href="/home"
        className="mt-auto flex min-h-11 items-center gap-2.5 px-3 text-[0.875rem] text-cb-text-secondary no-underline hover:text-cb-text narrow:justify-center narrow:px-0 admin-stack:mt-0 admin-stack:shrink-0 admin-stack:px-3"
      >
        <LogOut aria-hidden className="size-[18px] shrink-0" />
        <span className="narrow:sr-only admin-stack:not-sr-only">Back to the app</span>
      </Link>
    </nav>
  );
}

/** The shell: nav + main (lock mode on desktops). */
export function AdminShell({ children }: { children: React.ReactNode }) {
  return (
    <div data-testid="admin-shell" className="flex h-dvh overflow-hidden bg-cb-bg text-cb-text admin-stack:h-auto admin-stack:min-h-dvh admin-stack:flex-col admin-stack:overflow-visible">
      <AdminNav />
      <main id="main" className="relative flex min-w-0 flex-1 flex-col overflow-hidden px-8 pt-7 pb-6 narrow:px-6 vh700:pt-4 vh700:pb-3.5 admin-stack:overflow-visible admin-stack:px-4 admin-stack:pt-4">
        <div className="mb-3 hidden narrow:block">
          <Banner tone="info" layout="bar">
            Admin works best on a larger screen.
          </Banner>
        </div>
        <div className="mx-auto flex min-h-0 w-full max-w-[1280px] flex-1 flex-col gap-5 vh700:gap-3">{children}</div>
      </main>
    </div>
  );
}

/** "ADMIN" overline + the serif page title + actions (board `.ph`). */
export function AdminPageHeader({ title, actions }: { title: string; actions?: React.ReactNode }) {
  return (
    <header className="flex shrink-0 flex-wrap items-end gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-[1_1_auto] flex-col gap-1.5">
        <p className="text-overline">Admin</p>
        <h1 className="m-0 font-serif text-title font-normal text-cb-text">{title}</h1>
      </div>
      {actions ? <div className="flex max-w-full flex-wrap items-center gap-2.5">{actions}</div> : null}
    </header>
  );
}
