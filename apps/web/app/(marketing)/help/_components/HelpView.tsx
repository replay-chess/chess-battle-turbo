// The v3 Help center body (phase-11 plan S8; board V3Help), shared by the page (HelpPage.p11-on.tsx) and the dev demo
// route (/dev/ui/p11/help). Server component; the interactive part is the HelpSearch island.
//
// Desktop, iPad landscape and 1440×900 up to 150 % zoom (≥ 900 px wide): one viewport (`data-rc-lock`), the grid
// `260px | 1fr` with rows `auto | minmax(0, 460px) | auto` centred; only the answers panel scrolls. iPad portrait and
// phones: one column that scrolls (search, topic chips, answers, popular, contact), the full footer at the end.
import { MarketingFooter } from "@/components/marketing/Footer";
import { HELP_ANSWERS, HELP_POPULAR, HELP_TOPICS, topicCount } from "@/content/help";
import { HelpSearch, type HelpPopular, type HelpSearchAnswer, type HelpSearchTopic } from "./HelpSearch";

export function helpProps(): { topics: HelpSearchTopic[]; answers: HelpSearchAnswer[]; popular: HelpPopular[] } {
  return {
    topics: HELP_TOPICS.map((t) => ({ ...t, count: topicCount(t.id) })),
    answers: HELP_ANSWERS.map((a) => ({ id: a.id, topic: a.topic, q: a.q, a: a.a, ...(a.links ? { links: a.links } : {}) })),
    popular: HELP_POPULAR.map((p) => ({ ...p })),
  };
}

export function HelpView({ initialQuery, demo = false }: { initialQuery?: string; demo?: boolean }) {
  return (
    <main data-rc-lock="" data-rc-own-footer="" data-testid="help-v3" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto min-[900px]:overflow-hidden">
        <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 px-8 py-5 max-sm:px-4 min-[900px]:grid min-[900px]:h-full min-[900px]:grid-cols-[260px_minmax(0,1fr)] min-[900px]:grid-rows-[auto_minmax(0,460px)_auto] min-[900px]:content-center min-[900px]:gap-x-10 min-[900px]:gap-y-4">
          <h1 className="m-0 font-serif min-[900px]:self-center text-[2.5rem] leading-none font-normal min-[900px]:col-start-1 min-[900px]:row-start-1">Help</h1>
          <HelpSearch {...helpProps()} initialQuery={initialQuery} demo={demo} />
        </div>
        <MarketingFooter className="mt-8 min-[900px]:hidden" />
      </div>
      <MarketingFooter variant="compact" className="max-[899px]:hidden" />
    </main>
  );
}

