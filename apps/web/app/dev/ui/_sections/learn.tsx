"use client";

/**
 * Learn kit gallery (P8 plan §13.2 WP-2 acceptance: every Learn component, light and dark). Static specimens from
 * the repo's own catalogue data: the legends and positions of `packages/db/prisma/fixtures/design-legend-positions.ts`
 * (the rows `seed-content.ts` writes) and the openings of `public/openings/*.tsv` (the rows `opening-seed.ts` writes),
 * with the shapes of `@repo/contracts/http/catalog`. The pages that render these components from Postgres are WP-3/4's.
 *
 * `MemberCta` is shown in all four visitor variants side by side (forced with `visitor`): the e2e spec
 * (e2e/specs/learn/learn-kit.spec.ts) checks that the four boxes are identical. Landmark names are unique (axe
 * landmark-unique): every nav specimen gets its own label.
 */
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import type { OpeningCard as OpeningCardData, PositionCard } from "@repo/contracts/http/catalog";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { LearnSubNav } from "@/components/marketing/LearnSubNav";
import { EnginePrefetch } from "@/components/learn/EnginePrefetch";
import { FamilyChips } from "@/components/learn/FamilyChips";
import { FamousGameCard } from "@/components/learn/FamousGameCard";
import { LegendCard, type LegendCardProps } from "@/components/learn/LegendCard";
import { LegendHero } from "@/components/learn/LegendHero";
import { MemberCta } from "@/components/learn/MemberCta";
import { MiniBoardClient } from "@/components/learn/MiniBoardClient";
import { OpeningCard } from "@/components/learn/OpeningCard";
import { Portrait } from "@/components/learn/Portrait";
import { PositionRow } from "@/components/learn/PositionRow";
import { SearchField } from "@/components/learn/SearchField";
import { StarRating } from "@/components/learn/StarRating";
import { VISITOR_KINDS } from "@/lib/auth/client-hint";
import { Specimen } from "../_components/Specimen";

const TC_53 = { initialSeconds: 300, incrementSeconds: 3 };
const TC_100 = { initialSeconds: 600, incrementSeconds: 0 };
const TC_32 = { initialSeconds: 180, incrementSeconds: 2 };

// FIXTURE_POSITIONS (packages/db/prisma/fixtures/design-legend-positions.ts): players, events, years, FENs, themes.
const POSITIONS: PositionCard[] = [
  {
    slug: "kasparov-topalov-1999",
    title: "Kasparov vs Topalov",
    white: "Kasparov",
    black: "Topalov",
    event: "Wijk aan Zee",
    year: 1999,
    fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24",
    sideToMove: "w",
    heroSide: "w",
    themes: ["sacrifice"],
    blurb: null,
    tc: TC_53,
    label: "Kasparov vs Topalov, Wijk aan Zee 1999. White to move.",
    availableFrom: null,
  },
  {
    slug: "byrne-fischer-1956",
    title: "D. Byrne vs Fischer",
    white: "D. Byrne",
    black: "Fischer",
    event: "Rosenwald Memorial, New York",
    year: 1956,
    fen: "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17",
    sideToMove: "b",
    heroSide: "b",
    themes: ["sacrifice"],
    blurb: null,
    tc: TC_53,
    label: "D. Byrne vs Fischer, Rosenwald Memorial, New York 1956. Black to move.",
    availableFrom: null,
  },
  {
    slug: "anderssen-kieseritzky-1851",
    title: "Anderssen vs Kieseritzky",
    white: "Anderssen",
    black: "Kieseritzky",
    event: "London",
    year: 1851,
    fen: "rnb1k1nr/p2p1ppp/8/1pbN1N1P/4PBP1/3P1Q2/PqP5/R4KR1 w kq - 0 18",
    sideToMove: "w",
    heroSide: "w",
    themes: ["attack"],
    blurb: null,
    tc: TC_100,
    label: "Anderssen vs Kieseritzky, London 1851. White to move.",
    availableFrom: null,
  },
  {
    slug: "topalov-shirov-1998",
    title: "Topalov vs Shirov",
    white: "Topalov",
    black: "Shirov",
    event: "Linares",
    year: 1998,
    fen: "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47",
    sideToMove: "b",
    heroSide: "b",
    themes: ["endgame"],
    blurb: null,
    tc: TC_32,
    label: "Topalov vs Shirov, Linares 1998. Black to move.",
    availableFrom: null,
  },
];

const OPERA_FEN = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10";
const OPERA: PositionCard = {
  slug: "opera-game",
  title: "The Opera Game",
  white: "Morphy",
  black: "Duke Karl of Brunswick and Count Isouard",
  event: "Paris Opera",
  year: 1858,
  fen: OPERA_FEN,
  sideToMove: "w",
  heroSide: "w",
  themes: ["attack"],
  blurb: null,
  tc: TC_53,
  label: "Morphy vs Duke Karl of Brunswick and Count Isouard, Paris Opera 1858. White to move.",
  availableFrom: null,
};

// FIXTURE_LEGENDS: names, life years, eras. `style` is null: the seed has no short style tag (only a sentence), and
// the catalogue never invents one (interface-check §7.5). Counts: the seeded practice positions per legend.
const LEGENDS: LegendCardProps["legend"][] = [
  { slug: "paul-morphy", name: "Paul Morphy", initials: "PM", years: "1837–1884", eraKey: "romantic", style: null, portrait: null, positionsCount: 1, lessonsCount: 1 },
  { slug: "adolf-anderssen", name: "Adolf Anderssen", initials: "AA", years: "1818–1879", eraKey: "romantic", style: null, portrait: null, positionsCount: 1, lessonsCount: 0 },
  { slug: "bobby-fischer", name: "Bobby Fischer", initials: "BF", years: "1943–2008", eraKey: "modern", style: null, portrait: null, positionsCount: 1, lessonsCount: 0 },
  { slug: "garry-kasparov", name: "Garry Kasparov", initials: "GK", years: "born 1963", eraKey: "modern", style: null, portrait: null, positionsCount: 1, lessonsCount: 0 },
];

// public/openings/*.tsv (opening-seed.ts): ECO, name, the first 8 plies, the final placement.
const OPENINGS: OpeningCardData[] = [
  { slug: "italian-game", eco: "C50", name: "Italian Game", line: "1.e4 e5 2.Nf3 Nc6 3.Bc4", placement: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R", sideToMove: "b" },
  { slug: "ruy-lopez", eco: "C60", name: "Ruy Lopez", line: "1.e4 e5 2.Nf3 Nc6 3.Bb5", placement: "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R", sideToMove: "b" },
  { slug: "sicilian-defense-najdorf-variation", eco: "B90", name: "Sicilian Defense: Najdorf Variation", line: "1.e4 c5 2.Nf3 d6 3.d4 cxd4 4.Nxd4 Nf6", placement: "rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R", sideToMove: "w" },
  { slug: "queen-s-gambit-declined", eco: "D30", name: "Queen's Gambit Declined", line: "1.d4 d5 2.c4 e6", placement: "rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/8/PP2PPPP/RNBQKBNR", sideToMove: "w" },
  { slug: "king-s-indian-defense", eco: "E61", name: "King's Indian Defense", line: "1.d4 Nf6 2.c4 g6 3.Nc3", placement: "rnbqkb1r/pppppp1p/5np1/8/2PP4/2N5/PP2PPPP/R1BQKBNR", sideToMove: "b" },
];

const PLAY_KT = "/play/legend/kasparov-topalov-1999?entry=catalogue";

function SearchDemo() {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex w-full flex-col gap-2">
      <SearchField label="Search legends" value={q} onChange={setQ} busy={busy} data-testid="learn-ui-search" />
      <label className="flex min-h-11 items-center gap-2 text-ui text-cb-text-soft">
        <input type="checkbox" checked={busy} onChange={(e) => setBusy(e.target.checked)} />
        Searching (S9 spinner)
      </label>
    </div>
  );
}

export function LearnSection() {
  return (
    <section id="learn" data-testid="gallery-learn" aria-labelledby="gallery-learn-title" className="flex flex-col gap-6">
      <h2 id="gallery-learn-title" className="font-serif text-heading">
        Learn
      </h2>

      <Specimen title="MarketingTopNav · signed out (static HTML)" testId="learn-ui-topnav-out" className="w-full">
        <div className="w-full border border-cb-border">
          <MarketingTopNav current="learn" navLabel="Main, signed-out preview" authPreview="signed-out" />
        </div>
      </Specimen>
      <Specimen title="MarketingTopNav · signed in (Play) and on the positions catalogue (Home)" testId="learn-ui-topnav-in" className="w-full">
        <div className="flex w-full flex-col gap-3">
          <div className="w-full border border-cb-border">
            <MarketingTopNav current="learn" navLabel="Main, signed-in preview" authPreview="signed-in" />
          </div>
          <div className="w-full border border-cb-border">
            <MarketingTopNav current="learn" signedInCta="home" navLabel="Main, catalogue preview" authPreview="signed-in" />
          </div>
        </div>
      </Specimen>
      <Specimen title="MarketingTopNav · live (the cookie hint of this browser)" testId="learn-ui-topnav-live" className="w-full">
        <div className="w-full border border-cb-border">
          <MarketingTopNav current="learn" navLabel="Main, live preview" />
        </div>
      </Specimen>
      <Specimen title="LearnSubNav" testId="learn-ui-subnav" className="w-full" note="Scrolls sideways on phones; the page never does.">
        <div className="flex w-full flex-col gap-3">
          <LearnSubNav current="legends" label="Learn, legends preview" />
          <LearnSubNav current="openings" label="Learn, openings preview" />
          <LearnSubNav current="guide-openings" label="Learn, guide preview" />
        </div>
      </Specimen>

      <Specimen
        title="MemberCta · out / none / lapsed / member"
        testId="learn-ui-member-cta"
        note="One box for all four (no layout shift when the visitor resolves after hydration)."
      >
        {VISITOR_KINDS.map((k) => (
          <MemberCta
            key={k}
            visitor={k}
            memberHref={PLAY_KT}
            memberLabel="Play This Position"
            iconEnd={<ArrowRight />}
            data-testid={`learn-ui-cta-${k}`}
          />
        ))}
      </Specimen>
      <Specimen title="MemberCta · secondary, detected visitor, inside EnginePrefetch" testId="learn-ui-member-cta-live">
        <EnginePrefetch>
          <MemberCta memberHref="/play/legend/opera-game?entry=detail" memberLabel="Play as Morphy" data-testid="learn-ui-cta-live" />
        </EnginePrefetch>
        <MemberCta variant="secondary" size="md" memberHref="/learn/lessons/morphy-opera-game?from=legend" memberLabel="Lessons with Morphy" data-testid="learn-ui-cta-secondary" />
      </Specimen>

      <Specimen title="MiniBoardClient · 56 / 120 / fill, last move, orientation" testId="learn-ui-miniboard">
        <MiniBoardClient fen={POSITIONS[0]!.fen} label={POSITIONS[0]!.label} />
        <MiniBoardClient fen={POSITIONS[1]!.fen} orientation="b" size={120} label={POSITIONS[1]!.label} />
        <MiniBoardClient fen={OPERA_FEN} size={120} lastMove={["d4", "f4"]} label="Opera Game, move 10, with a last-move highlight" />
        <span className="block w-[200px]">
          <MiniBoardClient fen={OPENINGS[0]!.placement} size="fill" label="Italian Game position" />
        </span>
      </Specimen>

      <Specimen title="PositionRow · board (selected, default, disabled) and compact" testId="learn-ui-position-row" className="w-full">
        <div className="flex w-full flex-wrap gap-6">
          <div className="w-full max-w-[420px] border border-cb-border bg-cb-surface" role="listbox" aria-label="Featured positions preview">
            {POSITIONS.map((p, i) => (
              <PositionRow key={p.slug} position={p} role="option" id={`learn-ui-pos-${i}`} aria-selected={i === 0} selected={i === 0} disabled={i === 3} />
            ))}
          </div>
          <div className="w-full max-w-[420px] border border-cb-border bg-cb-surface">
            <PositionRow
              position={OPERA}
              layout="compact"
              title="Opera Game, move 10"
              action={<MemberCta variant="secondary" size="md" memberHref="/play/legend/opera-game?entry=legend" memberLabel="Play" data-testid="learn-ui-row-play" />}
            />
            <PositionRow
              position={POSITIONS[2]!}
              layout="compact"
              title="Immortal Game, move 18"
              action={<MemberCta variant="secondary" size="md" visitor="member" memberHref="/play/legend/anderssen-kieseritzky-1851?entry=legend" memberLabel="Play" data-testid="learn-ui-row-play-member" />}
            />
          </div>
        </div>
      </Specimen>

      <Specimen title="LegendCard · grid" testId="learn-ui-legend-card" className="w-full">
        <div className="grid w-full grid-cols-4 gap-3 narrow:grid-cols-3 tablet-portrait:grid-cols-2 tabbar:grid-cols-1">
          {LEGENDS.map((l) => (
            <LegendCard key={l.slug} legend={l} />
          ))}
        </div>
      </Specimen>

      <Specimen title="LegendHero + FamousGameCard" testId="learn-ui-legend-hero" className="w-full">
        <div className="grid w-full grid-cols-2 gap-12 narrow:grid-cols-1">
          <LegendHero
            name="Paul Morphy"
            initials="PM"
            portrait={null}
            years="1837–1884"
            eraKey="romantic"
            style={null}
            bio="American prodigy who beat Europe's leading players in 1858 and showed how quickly development wins."
            positionsCount={1}
            lessonsCount={1}
            themes={["attack"]}
            actions={
              <>
                <MemberCta memberHref="/play/legend/opera-game?entry=legend" memberLabel="Play as Morphy" data-testid="learn-ui-hero-play" />
              </>
            }
          />
          <div className="flex flex-col gap-4">
            <section className="border border-cb-border bg-cb-surface" aria-labelledby="learn-ui-famous">
              <h3 id="learn-ui-famous" className="m-0 px-4 pt-3.5 pb-1.5 text-overline">
                Famous games
              </h3>
              <FamousGameCard
                href="/learn/lessons/morphy-opera-game?from=legend"
                title="Opera Game"
                sub="Morphy vs Duke Karl & Count Isouard · Paris 1858"
                fen={OPERA_FEN}
              />
            </section>
            <div className="flex items-center gap-3">
              <Portrait name="Garry Kasparov" initials="GK" portrait={null} size={72} />
              <Portrait name="Adolf Anderssen" initials="AA" portrait={null} size={52} />
              <span className="text-ui text-cb-text-soft">Portrait: initials until a licensed portrait exists (D8-18).</span>
            </div>
          </div>
        </div>
      </Specimen>

      <Specimen title="OpeningCard + FamilyChips" testId="learn-ui-opening-card" className="w-full">
        <div className="flex w-full flex-col gap-3">
          <FamilyChips current={null} />
          <FamilyChips current="c" />
          <div className="grid w-full grid-cols-5 gap-3 narrow:grid-cols-3 tablet-portrait:grid-cols-2 tabbar:grid-cols-1">
            {OPENINGS.map((o) => (
              <OpeningCard key={o.slug} opening={o} />
            ))}
          </div>
        </div>
      </Specimen>

      <Specimen title="SearchField" testId="learn-ui-search-field" className="w-full" note="/ focuses it; Esc clears, then blurs.">
        <SearchDemo />
      </Specimen>

      <Specimen title="StarRating · 0–3, 44 px and 16 px" testId="learn-ui-stars">
        {[0, 1, 2, 3].map((n) => (
          <StarRating key={n} stars={n} data-testid={`learn-ui-stars-${n}`} />
        ))}
        <StarRating stars={2} size={16} animate data-testid="learn-ui-stars-small" />
      </Specimen>
    </section>
  );
}
