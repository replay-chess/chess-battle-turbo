"use client";
// The marketing chrome of the account pages a signed-in NON-member can open (verify-1 UI 1): the (app) layout gives
// them no app shell and leaves "the page's own marketing Navbar" to the page (app/(app)/layout.tsx). Settings has it
// (SettingsShell); the profile, the not-found page and profile edit render it through this frame, the same way: the
// Navbar above a viewport-high region the page fills. Members (the app shell) get the children as they are. The
// Navbar is loaded lazily, so the member's first-load JS does not carry it.
import dynamic from "next/dynamic";
import { useChrome } from "@/components/shell/chrome-context";

const Navbar = dynamic(() => import("@/app/components/Navbar").then((m) => m.Navbar));

export function MarketingFrame({ children, testId }: { children: React.ReactNode; testId: string }) {
  const chrome = useChrome();
  if (chrome !== "marketing") return <>{children}</>;
  return (
    // `data-rc-mkt`: P11's marketing-shell marker, so with the cookie bar up (consent.css) the FRAME shrinks by the bar
    // and the locked page fills its row, instead of the locked page being sized to the viewport under the Navbar
    // (verify-2 UI N1: the document scrolled by the Navbar's height).
    <div className="flex h-dvh flex-col bg-cb-bg text-cb-text" data-testid={testId} data-rc-mkt="">
      <Navbar />
      {/* A one-row grid, so the page fills the height under the Navbar (as SettingsShell). */}
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] pt-24 tabbar:pt-20">{children}</div>
    </div>
  );
}
