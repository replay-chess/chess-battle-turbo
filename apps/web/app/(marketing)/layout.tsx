/**
 * The marketing route group (P8 plan D8-1; P11 plan WP0 "app/(marketing)/layout.tsx, marketing shell, no Clerk, no
 * TanStack"). P8 creates it for the public Learn pages (`(learn)/`); P11 moves the other public pages in and owns it
 * from then on.
 *
 * Rules for everything under this group: static rendering, so this layout reads no `headers()`, no `cookies()`, no
 * session and mounts no `ClerkProvider` or other provider of its own. Visitor-dependent bits are client islands that
 * read the cookie hint (`components/learn/useVisitor.ts`). The root layout (app/layout.tsx) still wraps every page in
 * this base; P11's provider split takes Clerk out of it for these pages.
 */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return children;
}
