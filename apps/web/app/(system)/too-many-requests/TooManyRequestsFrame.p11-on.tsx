// /too-many-requests frame, NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan D1, D2, D5; V3RateLimited `page`): the static
// (system) page in the v3 marketing chrome: MarketingTopNav (cookie auth hint, no Clerk) and the compact footer. A
// one-viewport page (`data-rc-lock`): the header, the message centred in the remaining height, the 40 px footer.
// Variant point: compiled in place of ./TooManyRequestsFrame.p11-off.tsx (config/build/p11.mjs).
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";

export function TooManyRequestsFrame({ children }: { children: React.ReactNode }) {
  return (
    <div data-rc-lock="" className="flex h-dvh flex-col overflow-hidden">
      <MarketingTopNav />
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8 sm:px-8">{children}</main>
      <MarketingFooter variant="compact" />
    </div>
  );
}
