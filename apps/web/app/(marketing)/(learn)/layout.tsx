/**
 * The public Learn pages (P8 plan D8-1, §4 "Shell modes"): /legends, /legends/positions, /legends/<slug>,
 * /openings, /openings/eco/<letter>, /openings/<slug>, /learn/legends, /learn/openings, /learn/openings/drill/<slug>.
 *
 * Static, viewer-independent HTML: no `headers()`, no `cookies()`, no session read, no `ClerkProvider` (D8-21). Each
 * page composes its own chrome from `MarketingTopNav` (components/marketing/TopNav.tsx) and `LearnSubNav`, because
 * the current section and the one-viewport frame (`ViewportStage` lock mode for board pages, a scrolling page for
 * S5/S12) differ per page and a layout cannot know them without reading the URL. Fonts come from the root layout (P1).
 *
 * These pages answer only while `LEARN_PUBLIC_V3=on` (config/rewrites/p08.mjs); with the switch off the same URLs are
 * rewritten to the legacy pages under /legacy/*.
 */
export default function LearnLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="contents" data-surface="learn">
      {children}
    </div>
  );
}
