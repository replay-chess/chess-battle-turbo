import type { Metadata } from "next";
import Link from "next/link";
import { AppShellView } from "@/components/shell/AppShellView";
import { legendPositions, nextInSet } from "@/lib/catalog/positions";
import { positionsVolume } from "@/lib/data/catalog/volumes";
import { getPositionForPlay } from "@/lib/data/catalog/positions-play";
import { legendBlockOf, legendNext, legendReveal } from "@/lib/games/legend.server";
import { GalleryFrame } from "../../_components/Specimen";
import { stageUser } from "../../stage/demo-data";
import { GAME_DEMO_SLUGS, GAME_DEMO_STATES, type GameDemoState } from "../learn-demo";
import { LegendGameDemo } from "./LegendGameDemo";

export const metadata: Metadata = { title: "Legend Game Demo", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";


type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * `/dev/ui/learn/game` (phase-08 plan §12.3 demo routes; S3 `V3TryGame*`, S4 `V3LegendGame*`): the legend practice
 * game screen in the states a real game cannot be held in on demand (check, promotion, a rejected move, the engine
 * failing, another tab), with the legend block of a real practice position built by PLAY-1's own `legendBlockOf()`
 * from the positions volume (Postgres). The board and moves are P2's demo fixture. Fails closed outside dev/test.
 * Params:
 *   state=<one of GAME_DEMO_STATES>   (no state: the index)
 *   slug=<practice position>          default kasparov-topalov-1999
 *   entry=catalogue|legend            the entry the block is built for (legend: Morphy's set, "Back to Morphy")
 *   reveal=found                      over_* states: the result card's teaser after PLAY-4 answered, the member
 *                                     having played the legend's move (`legendReveal()` over the server-only DTO)
 *   stress=1                          P2's stress fixture: 120 plies, 20-character names, the longest header
 */
export default async function LegendGameDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const raw = one(p.state);
  const stress = one(p.stress) === "1";
  if (!raw && !stress) return <StateIndex />;
  const state: GameDemoState = (GAME_DEMO_STATES as readonly string[]).includes(raw ?? "") ? (raw as GameDemoState) : "your_move";
  const slugParam = one(p.slug);
  const slug = (GAME_DEMO_SLUGS as readonly string[]).includes(slugParam ?? "") ? slugParam! : GAME_DEMO_SLUGS[0];
  const entry = one(p.entry) === "legend" ? "legend" : "catalogue";
  const rows = (await positionsVolume()).data;
  const row = rows.find((r) => r.slug === slug);
  if (!row) {
    return (
      <GalleryFrame title="Legend Game Demo">
        <p data-testid="learn-demo-missing">No position {slug} in the positions volume: run the P8 catalogue pipelines (db.sh seed).</p>
      </GalleryFrame>
    );
  }
  const now = new Date();
  const legend = legendBlockOf(row, 1, entry, legendNext(rows, slug, entry, now, { nextInSet, legendPositions }));
  let reveal = null;
  if (one(p.reveal) === "found" && state.startsWith("over_")) {
    const play = await getPositionForPlay(slug, { now });
    if (play?.legendMoveUci) reveal = legendReveal({ position: play, memberColor: play.heroSide, moves: [play.legendMoveUci], next: legend.next });
  }
  return (
    <AppShellView user={stageUser({ payment: false, stress })} demo hideTabBar backTo="play">
      <LegendGameDemo key={`${slug}-${state}-${entry}-${stress}-${reveal ? "r" : ""}`} legend={legend} state={state} stress={stress} reveal={reveal} />
    </AppShellView>
  );
}

function StateIndex() {
  return (
    <GalleryFrame title="Legend Game Demo">
      <p className="mb-4 text-body text-cb-text-soft">The legend practice game (phase-08 plan S3/S4) in each state, with a real legend block.</p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1" data-testid="learn-game-demo-index">
        {GAME_DEMO_STATES.map((s) => (
          <li key={s}>
            <Link className="font-mono text-label underline" href={`/dev/ui/learn/game?state=${s}`} prefetch={false}>
              {s}
            </Link>
          </li>
        ))}
        <li>
          <Link className="font-mono text-label underline" href="/dev/ui/learn/game?stress=1" prefetch={false}>
            stress=1
          </Link>
        </li>
      </ul>
    </GalleryFrame>
  );
}
