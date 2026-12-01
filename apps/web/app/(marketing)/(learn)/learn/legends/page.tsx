// S12 · Guide: learning from the legends (phase-08 plan S12, `V3LearnLegends`): `/learn/legends`. Public, static,
// revalidated by tag (`lessons`, `legends` through the volumes). The three steps and the four era ideas are the
// board's copy; the names under each era come from the visible legends, and the learning path from the published
// lessons with a `pathOrder` (≤ 5). Before any lesson is published (all of P8a) the path card says so and the CTA
// becomes Browse All Legends. Members open path lessons; everyone else the legend's page (`GuidePath`).
import type { Metadata } from "next";
import { GuideCtas, GuidePath, GuideViewed } from "@/components/learn/GuideActions";
import { BASE_URL, createMetadata, safeJsonLd } from "@/lib/seo";
import { getGuidePage } from "../../_lib/catalogue";
import { breadcrumbJsonLd, eraGroups, pathHeading } from "../../_lib/catalogue-view";
import { LearnScrollFrame } from "../../_lib/LearnFrame";

export const revalidate = false;
export const dynamicParams = true;

const TITLE = "How to Learn From the Games That Shaped Chess";
const DESCRIPTION =
  "Watch a legend's game narrated move by move, guess the key moves yourself, then play the position out against the engine. A guide to learning from the great players, era by era.";

export const metadata: Metadata = createMetadata({ title: TITLE, description: DESCRIPTION, path: "/learn/legends" });

const STEPS = [
  { n: "01", title: "Watch", body: "The coach narrates the game move by move." },
  { n: "02", title: "Guess", body: "At the key moments the lesson stops and you find the move." },
  { n: "03", title: "Play it out", body: "Continue from the legend’s position against the engine." },
] as const;

const articleJsonLd = {
  "@context": "https://schema.org",
  "@type": "Article",
  headline: TITLE,
  description: DESCRIPTION,
  url: `${BASE_URL}/learn/legends`,
  mainEntityOfPage: `${BASE_URL}/learn/legends`,
  datePublished: "2026-07-14T00:00:00+05:30",
  dateModified: "2026-11-18T00:00:00+05:30",
  author: {
    "@type": "Person",
    name: "Rohit Pandit",
    url: `${BASE_URL}/blog/author/rohit-pandit`,
    sameAs: ["https://x.com/anaestheticdev"],
  },
  publisher: { "@id": `${BASE_URL}/#organization` },
};

const LBL = "font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase";

export default async function LegendsGuidePage() {
  const { cards, path } = await getGuidePage();
  const eras = eraGroups(cards);
  const jsonLd = [
    articleJsonLd,
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: "Learn", path: "/legends" },
      { name: "Learning from the legends", path: "/learn/legends" },
    ]),
  ];
  return (
    <LearnScrollFrame sub="guide-legends" label="Guide: learning from the legends">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <GuideViewed />
      <header className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] items-end gap-12 narrow:grid-cols-1 narrow:gap-6">
        <div className="flex flex-col gap-2">
          <span className={LBL}>Guide · Learning from the legends</span>
          <h1 className="m-0 font-serif text-title font-normal">How to learn from the games that shaped chess</h1>
        </div>
        <ol className="m-0 grid list-none grid-cols-3 gap-4 p-0 tabbar:grid-cols-1 tabbar:gap-3" data-testid="guide-steps">
          {STEPS.map((s) => (
            <li key={s.n} className="flex flex-col gap-1">
              <span className="font-mono text-xs" aria-hidden="true">
                {s.n}
              </span>
              <span className="font-medium">{s.title}</span>
              <span className="text-sm text-cb-text-soft">{s.body}</span>
            </li>
          ))}
        </ol>
      </header>

      <section aria-labelledby="era-h" className="flex flex-col gap-2.5">
        <h2 id="era-h" className={`m-0 ${LBL}`}>
          Four eras, four ideas
        </h2>
        <ul className="m-0 grid list-none grid-cols-4 gap-3 p-0 tablet-portrait:grid-cols-2 tabbar:grid-cols-1 tabbar:gap-2" data-testid="guide-eras">
          {eras.map((e) => (
            <li key={e.key} className="flex min-h-[140px] flex-col gap-1.5 border border-cb-border bg-cb-surface p-4 tabbar:min-h-0" data-era={e.key}>
              <span className="font-mono text-xs text-cb-text-soft">{e.period}</span>
              <span className="font-serif text-2xl">{e.label}</span>
              <span className="text-sm" data-testid="guide-era-names">
                {e.names.length ? e.names.join(", ") : "No legends in the catalogue yet"}
              </span>
              <span className="mt-auto text-sm text-cb-text-soft">{e.idea}</span>
            </li>
          ))}
        </ul>
      </section>

      <section
        aria-labelledby="path-h"
        className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] border border-cb-border bg-cb-surface narrow:grid-cols-1"
        data-testid="guide-path-card"
      >
        <div className="flex flex-col gap-2.5 border-r border-cb-border p-4.5 narrow:border-r-0 narrow:border-b">
          <h2 id="path-h" className="m-0 font-serif text-[1.625rem]/[1.15] font-normal">
            {path.length ? pathHeading(path.length) : "Lessons are on their way"}
          </h2>
          <p className="m-0 text-cb-text-soft">
            {path.length
              ? "Each one teaches one idea you can use in your next game. Play them in order."
              : "The first narrated lessons are being written. Until then, every legend's positions are ready to play."}
          </p>
          <GuideCtas first={path[0] ?? null} />
        </div>
        <div>{path.length ? <GuidePath rows={path} /> : null}</div>
      </section>
    </LearnScrollFrame>
  );
}
