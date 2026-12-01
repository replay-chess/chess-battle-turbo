/**
 * The public Learn pages (P8 plan D8-1, §4 "Shell modes"): /legends, /legends/positions, /legends/<slug>,
 * /openings, /openings/eco/<letter>, /openings/<slug>, /learn/legends, /learn/openings, /learn/openings/drill/<slug>.
 *
 * Static, viewer-independent HTML: no `headers()`, no `cookies()`, no session read, no `ClerkProvider` (D8-21). Each
 * page composes its own chrome from `MarketingTopNav` (components/learn/LearnTopNav.tsx) and `LearnSubNav`, because
 * the current section and the one-viewport frame (`ViewportStage` lock mode for board pages, a scrolling page for
 * S5/S12) differ per page and a layout cannot know them without reading the URL. Fonts come from the root layout (P1).
 *
 * Phase 11's marketing shell (app/_p11/marketing.p11-on.tsx) wraps this group once NEXT_PUBLIC_PUBLIC_V3 is on; these
 * pages draw their own top bar and frame, so the layout carries `data-rc-legacy-page`, the shell's marker for "this
 * page draws its own chrome": the shell's top bar and footer stay hidden here.
 *
 * These pages answer only while `LEARN_PUBLIC_V3=on` (config/rewrites/p08.mjs); with the switch off the same URLs are
 * rewritten to the legacy pages under /legacy/*.
 */
import { LearnQueryProvider } from "@/components/learn/LearnQueryProvider";

export default function LearnLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="contents" data-surface="learn" data-rc-legacy-page="">
      <LearnQueryProvider>{children}</LearnQueryProvider>
    </div>
  );
}
