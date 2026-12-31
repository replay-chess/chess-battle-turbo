"use client";

/**
 * OpeningStepper (P8 plan S10, `V3OpeningDetail`): the opening detail page's board and panel — a read-only board
 * stepped through the opening's teaching line, the idea of the move just played, the line as move buttons, "Legends
 * who played it", the transport (Start position, Previous, Next, Last, Play the Line / Pause) and the CTAs.
 *
 * No chess.js and no fetch: the FENs come precomputed from the cached loader (`getOpeningDetail`), the board is P4's
 * `StaticBoard` (an SVG), and every state is local (plan §9.5: the stepper page loads no chess.js chunk).
 *
 * States (S10): `start` (pl = 0, the intro idea), `stepping`, `playing` (auto-steps every 900 ms, "Pause"), `end`;
 * member vs non-member CTAs ("Play This Opening" only for members, "Drill the Line" for everyone); no notes → "Book
 * move." per ply and the ECO family text as the intro; no legend games → the section is hidden.
 *
 * Keys: roving tabindex on the move list; Home, End, ←, →, Space (play/pause) and F (flip) anywhere on the page
 * except in a text field.
 */
import "./opening-stepper.css";
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { StaticBoard } from "@/components/board/StaticBoard";
import { BoardStage } from "@/components/layout/BoardStage";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { currentClientHint } from "@/lib/auth/client-hint";
import { cn } from "@/lib/utils";
import { ideaAfter, lastMoveOf, moveLabel, stepForKey } from "./opening-stepper-core";
import { trackLearn } from "./openings-telemetry";
import { useVisitor } from "./useVisitor";

export const AUTO_STEP_MS = 900;

export type StepperLegend = { href: string; label: string; initials: string };

export type OpeningStepperProps = {
  slug: string;
  name: string;
  eco: string;
  /** "Open game". */
  familyLabel: string;
  /** "1.e4 e5 2.Nf3 Nc6 3.Bc4" (the opening's own line). */
  line: string;
  /** The position before the first ply (the standard start). */
  startFen: string;
  plies: { san: string[]; uci: string[]; fens: string[] };
  ideas: readonly (string | null)[];
  /** Shown at pl = 0: the family description when the opening has no notes. */
  intro: string;
  hasNotes: boolean;
  legends: readonly StepperLegend[];
  /** Members: the game picker started from this opening. */
  playHref: string;
  /** The drill page, or null when the line is too short to drill. */
  drillHref: string | null;
  /** The authored narration (R2 explanation), rendered as text for readers and crawlers. */
  prose?: readonly string[];
};

export { ideaAfter, lastMoveOf, moveLabel, stepForKey } from "./opening-stepper-core";

function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

export function OpeningStepper(props: OpeningStepperProps) {
  const { slug, name, eco, familyLabel, line, startFen, plies, ideas, intro, hasNotes, legends, playHref, drillHref, prose } = props;
  const n = plies.san.length;
  const [pl, setPl] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [orientation, setOrientation] = useState<"w" | "b">("w");
  const visitor = useVisitor();
  const listRef = useRef<HTMLDivElement>(null);
  const played = useRef(false);

  // opening_viewed: once per view, after hydration (the hint is read directly: the first render is always "out").
  useEffect(() => {
    trackLearn("opening_viewed", { slug, has_notes: hasNotes, visitor: currentClientHint().kind });
  }, [slug, hasNotes]);

  const linePlayed = (mode: "step" | "auto") => {
    if (played.current) return;
    played.current = true;
    trackLearn("opening_line_played", { slug, mode });
  };

  const go = (to: number) => {
    setPlaying(false);
    setPl(Math.max(0, Math.min(n, to)));
    linePlayed("step");
  };

  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (pl >= n) setPl(0);
    setPlaying(true);
    linePlayed("auto");
  };

  // Auto-step every 900 ms; stops at the end.
  useEffect(() => {
    if (!playing) return;
    const t = window.setTimeout(() => {
      setPl((p) => {
        const next = Math.min(n, p + 1);
        if (next >= n) setPlaying(false);
        return next;
      });
    }, AUTO_STEP_MS);
    return () => window.clearTimeout(t);
  }, [playing, pl, n]);

  // Page keys: ← → Home End step, Space plays or pauses, F flips. Not while typing; Space on a button stays native.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      const target = e.target as HTMLElement | null;
      if (e.key === " ") {
        if (target && (target.tagName === "BUTTON" || target.tagName === "A")) return;
        e.preventDefault();
        togglePlay();
        return;
      }
      if (e.key === "f" || e.key === "F") {
        setOrientation((o) => (o === "w" ? "b" : "w"));
        return;
      }
      const to = stepForKey(e.key, pl, n);
      if (to === null) return;
      e.preventDefault();
      go(to);
      // Roving tabindex: keep focus on the current move when the list has it.
      if (listRef.current?.contains(document.activeElement)) {
        window.requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>("[tabindex='0']")?.focus());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const fen = pl === 0 ? startFen : (plies.fens[pl - 1] ?? startFen);
  const last = pl === 0 ? null : lastMoveOf(plies.uci[pl - 1]);
  const idea = ideaAfter(pl, ideas, intro);
  const boardLabel = pl === 0 ? `${name}: starting position` : `${name}: after ${moveLabel(pl - 1, plies.san[pl - 1] ?? "")}`;
  const stepLabel = `Move ${pl} of ${n}`;
  const top = orientation === "w" ? "Black" : "White";
  const bottom = orientation === "w" ? "White" : "Black";
  const focusIndex = pl === 0 ? 0 : pl - 1;

  const transport = (
    <div className="grid w-full grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,2fr)] gap-1.5 max-[299px]:gap-1" data-testid="stepper-transport">
      <IconButton label="Start position" icon={<ChevronFirst />} onClick={() => go(0)} disabled={pl === 0} className="w-auto" data-testid="stepper-first" />
      <IconButton label="Previous move" icon={<ChevronLeft />} onClick={() => go(pl - 1)} disabled={pl === 0} className="w-auto" data-testid="stepper-prev" />
      <IconButton label="Next move" icon={<ChevronRight />} onClick={() => go(pl + 1)} disabled={pl >= n} className="w-auto" data-testid="stepper-next" />
      <IconButton label="Last move" icon={<ChevronLast />} onClick={() => go(n)} disabled={pl >= n} className="w-auto" data-testid="stepper-last" />
      <Button variant="secondary" pressed={playing} onClick={togglePlay} iconStart={playing ? <Pause /> : <Play />} data-testid="stepper-play">
        {/* FIX-3: under 300 px (phones at 150 % zoom) the label is for screen readers only, so the five 44 px controls fit. */}
        <span className="max-[299px]:sr-only">{playing ? "Pause" : "Play the Line"}</span>
      </Button>
    </div>
  );

  const ctas = (
    <div className="flex gap-1.5" data-testid="stepper-ctas">
      {visitor === "member" ? (
        <Button asChild size="lg" className="flex-1">
          <Link href={playHref} prefetch={false} data-testid="stepper-play-opening">
            Play This Opening
          </Link>
        </Button>
      ) : null}
      {drillHref ? (
        <Button asChild variant="secondary" size="lg" className={cn(visitor !== "member" && "flex-1")}>
          <Link href={drillHref} data-testid="stepper-drill">
            Drill the Line
          </Link>
        </Button>
      ) : null}
    </div>
  );

  return (
    // display:contents keeps BoardStage the grid item of the locked page; the class scopes opening-stepper.css.
    <div className="rc-learn-s10" style={{ display: "contents" }}>
      <BoardStage
        label="Opening board"
        asideWidth="hub"
        bars="labels"
        top={
          <div className="flex w-full items-center justify-between gap-2.5 text-ui">
            <span className="font-mono" aria-live="off" data-testid="stepper-step">
              {stepLabel}
            </span>
            <span className="font-mono text-label tracking-[0.12em] text-cb-text-soft uppercase">{top}</span>
          </div>
        }
        bottom={
          <div className="flex w-full items-center justify-between gap-2.5 text-ui">
            <span className="font-mono text-label tracking-[0.12em] text-cb-text-soft uppercase">{bottom}</span>
          </div>
        }
        board={<StaticBoard fen={fen} label={boardLabel} orientation={orientation} lastMove={last} data-testid="stepper-board" />}
        footer={<div className="flex w-full items-center px-3">{transport}</div>}
        aside={
          <div className="flex h-full min-h-0 w-full flex-col border border-cb-border bg-cb-surface" data-testid="stepper-panel">
            <header className="flex flex-col gap-1 border-b border-cb-border p-3.5 tabbar:gap-0.5 tabbar:px-4 tabbar:py-2.5">
              <nav aria-label="Breadcrumb" className="font-mono text-2xs text-cb-text-soft tabbar:hidden">
                <Link href="/openings" className="inline-flex min-h-6 items-center text-cb-text-soft">
                  Openings
                </Link>{" "}
                / {eco}
              </nav>
              <h1 className="m-0 font-serif text-[2rem] leading-[1.15] font-normal tabbar:truncate tabbar:text-[1.25rem]" data-testid="opening-title">
                {name}
              </h1>
              <span className="font-mono text-label tracking-[0.12em] text-cb-text-soft uppercase tabbar:truncate tabbar:text-2xs" data-testid="opening-eco-line">
                {/* SAN is case-sensitive ("Nf3" is a knight, "NF3" nothing): the line keeps its case inside the caps eyebrow. */}
                {eco} · {familyLabel} · <span className="normal-case" data-testid="opening-eco-line-moves">{line}</span>
              </span>
            </header>
            <ScrollRegion label="Opening line" className="flex-1 p-3.5 tabbar:px-4 tabbar:py-2.5">
              <div className="flex flex-col gap-3.5 tabbar:gap-2.5">
                <p key={pl} className="m-0 animate-rc-fade text-[1.0625rem] motion-reduce:animate-none tabbar:text-body" aria-live="polite" data-testid="stepper-idea">
                  {idea}
                </p>
                <div
                  ref={listRef}
                  role="list"
                  aria-label="Line"
                  // Phones (plan S10 P/A): the horizontal strip comes first in the scroll region, so it is never cut by the
                  // CTA row; the idea follows it.
                  className="flex flex-wrap gap-1 tabbar:order-first tabbar:-my-1.5 tabbar:flex-nowrap tabbar:overflow-x-auto tabbar:py-1.5 tabbar:[scrollbar-width:none]"
                  data-testid="stepper-moves"
                >
                  {plies.san.map((san, i) => (
                    <button
                      key={i}
                      type="button"
                      role="listitem"
                      aria-current={i === pl - 1 ? "true" : undefined}
                      tabIndex={i === focusIndex ? 0 : -1}
                      onClick={() => go(i + 1)}
                      className={cn(
                        "tap-target inline-flex min-h-8 shrink-0 cursor-pointer items-center border-0 bg-transparent px-2 font-mono text-sm hover:bg-cb-fill aria-[current=true]:bg-cb-accent/15",
                        i < pl ? "text-cb-text" : "text-cb-text-soft",
                      )}
                      data-testid="stepper-move"
                    >
                      {moveLabel(i, san)}
                    </button>
                  ))}
                </div>
                {legends.length > 0 ? (
                  <section className="flex flex-col" data-testid="stepper-legends">
                    <h2 className="m-0 mb-1.5 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Legends who played it</h2>
                    {legends.map((l) => (
                      <Link
                        key={l.href + l.label}
                        href={l.href}
                        className="flex min-h-[52px] items-center gap-3 border-b border-cb-border py-1.5 text-cb-text no-underline hover:bg-cb-fill"
                      >
                        <span
                          aria-hidden="true"
                          className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-cb-accent font-mono text-label text-cb-accent-fg"
                        >
                          {l.initials}
                        </span>
                        <span className="flex-1">{l.label}</span>
                      </Link>
                    ))}
                  </section>
                ) : null}
                {prose && prose.length > 0 ? (
                  <section className="flex flex-col gap-2" data-testid="stepper-prose">
                    <h2 className="m-0 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">About the {name}</h2>
                    {prose.map((p, i) => (
                      <p key={i} className="m-0 text-body text-cb-text-soft">
                        {p}
                      </p>
                    ))}
                  </section>
                ) : null}
              </div>
            </ScrollRegion>
            <div className="flex flex-none flex-col gap-2 border-t border-cb-border p-2.5">
              <div data-rc-side-only="">{transport}</div>
              {ctas}
            </div>
          </div>
        }
      />
    </div>
  );
}
