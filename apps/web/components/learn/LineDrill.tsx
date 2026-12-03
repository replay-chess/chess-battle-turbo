"use client";

/**
 * LineDrill (P8 plan S11, §8.8, `V3LearnOpenings`): play one side of an opening line from memory. The other side
 * replies by itself 400 ms after each correct move; a wrong move stays on the board for 600 ms with red squares, then
 * slides back (instantly under reduced motion), and its status "{san} is a fine move, but it isn't the Italian. {idea}"
 * (`role="status"`) stays until the next move, hint or restart; "Show the Move" draws a blue arrow. A move is correct when its UCI is the line's, or when it reaches the
 * same EPD (a transposition, rct-b L7). Black-side lines start with White's first move playing by itself.
 *
 * Everything runs locally: the script (`OpeningDrill`, from the cached `getDrill(slug)`) has every FEN, and the
 * interactive board, chess.js (legal targets) and the judge (`@repo/chess-training/opening/accept`) load as one
 * lazy chunk once the drill mounts (plan §9.5: chess.js only on the drill pages, never in the public catalogue). Until
 * then the static board shows the start position.
 *
 * Completion: `onComplete({mistakes, hintsUsed, timeMs})` once per run, and the completion view. By default:
 * - `member` (P8a `complete_local`): "Line complete." + Study the Ideas + Again (saving lights up in P8b);
 * - `out` / `none` / `lapsed` (`complete_out|none|lapsed`): "Line complete. Start your free trial to get this line
 *   back tomorrow." (or the renew copy) + the visitor's CTA + Again, and `learn_paywall_hit {surface: "drill_save"}`.
 * A signed-out completion makes **no request**. The `completion` render prop lets WP-8 light the member save (P8b
 * `complete_member`, `complete_saving`, `complete_save_failed`) without touching these internals: it gets the result,
 * the visitor, `again()` and the default view, and returns a view (or null for the default).
 *
 * Layout: by default a `BoardStage` (top bar "{other} · replies automatically", bottom bar "You · {colour}" + "Move
 * {pl} of {n}", the panel as the aside); the `layout` prop hands the parts to another frame (P5's runner item, S15).
 */
import { Lightbulb, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useEffect, useReducer, useRef, useState } from "react";
import type { OpeningDrill } from "@repo/contracts/http/learn";
import { StaticBoard } from "@/components/board/StaticBoard";
import type { BoardMove, Sq } from "@/components/board/types";
import { BoardStage } from "@/components/layout/BoardStage";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { currentClientHint, type VisitorKind } from "@/lib/auth/client-hint";
import { cn } from "@/lib/utils";
import { MemberCta } from "./MemberCta";
import { trackLearn } from "./openings-telemetry";
import { useVisitor } from "./useVisitor";
// The interactive board's stylesheet rides with the page, not with the lazy kit chunk: a stylesheet inside a lazily
// loaded chunk puts webpack's CSS chunk loader into the runtime every route downloads (+0.7 kB First Load JS on all
// routes, INTEGRATE-2) and is inserted at runtime, where WebKit rejects a cut load with an uncaught "[object Event]"
// (regression: webkit-lazy-css-event). scripts/check-bundle-budgets.mjs fails a build whose lazy chunks load CSS.
import "@/components/board/board.css";
import "./line-drill.css";

import {
  colorName,
  drillIdea,
  drillProgress,
  drillReducer,
  drillResult,
  drillStateName,
  expectedPly,
  HINT_ARROW,
  initDrill,
  isComplete,
  isUserTurn,
  openingShortName,
  REPLY_MS,
  replyDue,
  WRONG_FROM,
  WRONG_MS,
  WRONG_TO,
  type DrillAction,
  type DrillColor,
  type DrillResult,
  type DrillScript,
  type DrillState,
} from "./line-drill-core";

export * from "./line-drill-core";

// ── the lazy interactive kit (chess.js lives only here) ────────────────────────────────────────────────────────────

type BoardComponent = (typeof import("@/components/board/Board"))["Board"];
type ChessCtor = (typeof import("chess.js"))["Chess"];
type Accept = typeof import("@repo/chess-training/opening/accept");
export type DrillKit = { Board: BoardComponent; Chess: ChessCtor; judgeDrillMove: Accept["judgeDrillMove"]; wrongMoveStatus: Accept["wrongMoveStatus"] };

let kitPromise: Promise<DrillKit> | null = null;

/** The board, chess.js and the judge, loaded once (a separate chunk). */
export function loadDrillKit(): Promise<DrillKit> {
  kitPromise ??= Promise.all([import("@/components/board/Board"), import("chess.js"), import("@repo/chess-training/opening/accept")]).then(
    ([board, chess, accept]) => ({ Board: board.Board, Chess: chess.Chess, judgeDrillMove: accept.judgeDrillMove, wrongMoveStatus: accept.wrongMoveStatus }),
  );
  kitPromise.catch(() => {
    kitPromise = null;
  });
  return kitPromise;
}

function destsOf(Chess: ChessCtor, fen: string): Map<string, Sq[]> {
  const map = new Map<string, Sq[]>();
  try {
    for (const m of new Chess(fen).moves({ verbose: true })) {
      const list = map.get(m.from) ?? [];
      if (!list.includes(m.to as Sq)) list.push(m.to as Sq);
      map.set(m.from, list);
    }
  } catch {
    // A malformed FEN has no moves; the board stays still.
  }
  return map;
}

// ── the component ──────────────────────────────────────────────────────────────────────────────────────────────────

export type DrillCompletionView = { body: React.ReactNode; actions?: React.ReactNode };

export type DrillCompletionContext = {
  result: DrillResult;
  visitor: VisitorKind;
  slug: string;
  /** Start the drill again (practice repeat). */
  again: () => void;
  /** The opening page (S10), "Study the Ideas". */
  studyHref: string;
  /** What the drill shows when the render prop returns null. */
  defaultView: DrillCompletionView;
};

export type DrillLayoutParts = {
  board: React.ReactNode;
  top: React.ReactNode;
  bottom: React.ReactNode;
  /** Instructions, progress, idea, status, completion and `extra`. */
  panel: React.ReactNode;
  actions: React.ReactNode;
  state: string;
};

export type LineDrillProps = {
  drill: OpeningDrill;
  /** Telemetry surface (`opening_drill_started`). */
  surface: "guide" | "drill_page" | "runner";
  /** The panel's heading (the page's one h1 on the drill pages); default "Drill the {short name}". */
  title?: string;
  eyebrow?: string;
  /** Heading level of `title`; default 1. */
  titleLevel?: 1 | 2;
  /** Default `/openings/<slug>`. */
  studyHref?: string;
  /** Called once per finished run. */
  onComplete?: (result: DrillResult) => void;
  completion?: (ctx: DrillCompletionContext) => DrillCompletionView | null;
  /** More panel content under the drill (the guide's table of contents and parts). */
  extra?: React.ReactNode;
  /** Another frame for the parts (default: BoardStage). */
  layout?: (parts: DrillLayoutParts) => React.ReactNode;
};

export function LineDrill({ drill, surface, title, eyebrow, titleLevel = 1, studyHref, onComplete, completion, extra, layout }: LineDrillProps) {
  const script: DrillScript = drill;
  const [state, dispatch] = useReducer((s: DrillState, a: DrillAction) => drillReducer(s, a, script), script, (sc) => initDrill(sc));
  const [kit, setKit] = useState<DrillKit | null>(null);
  const [kitFailed, setKitFailed] = useState(false);
  const visitor = useVisitor();
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const reported = useRef(-1);
  const started = useRef(-1);
  const study = studyHref ?? `/openings/${drill.slug}`;
  const n = drill.plies.uci.length;

  // Load the interactive kit, then start the run.
  useEffect(() => {
    let live = true;
    loadDrillKit().then(
      (k) => {
        if (!live) return;
        setKit(k);
        dispatch({ type: "start", at: Date.now() });
      },
      () => live && setKitFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);

  // opening_drill_started: once per run, when it can be played.
  useEffect(() => {
    if (state.startedAt === null || started.current === state.run) return;
    started.current = state.run;
    trackLearn("opening_drill_started", { slug: drill.slug, visitor: currentClientHint().kind, surface });
  }, [state.startedAt, state.run, drill.slug, surface]);

  // The other side replies 400 ms after a correct move (and opens a Black-side line).
  const due = replyDue(state, script);
  useEffect(() => {
    if (!due) return;
    const t = window.setTimeout(() => dispatch({ type: "reply", at: Date.now() }), REPLY_MS);
    return () => window.clearTimeout(t);
  }, [due, state.pl, state.run]);

  // A wrong move stays 600 ms, then slides back.
  const wrongShown = state.wrong !== null;
  useEffect(() => {
    if (!wrongShown) return;
    const t = window.setTimeout(() => dispatch({ type: "revert" }), WRONG_MS);
    return () => window.clearTimeout(t);
  }, [wrongShown, state.mistakes]);

  // Completion: once per run.
  const result = drillResult(state);
  useEffect(() => {
    if (!result || reported.current === state.run) return;
    reported.current = state.run;
    trackLearn("opening_drill_completed", {
      slug: drill.slug,
      mistakes_count: Math.min(50, result.mistakes),
      hints_count: Math.min(20, result.hintsUsed),
      duration_s: Math.min(86_400, Math.round(result.timeMs / 1000)),
      visitor: currentClientHint().kind,
    });
    onComplete?.(result);
  });

  const again = () => dispatch({ type: "restart", at: kit ? Date.now() : null });

  const onMove = (m: BoardMove) => {
    if (!kit) return;
    const expected = expectedPly(state, script);
    if (!expected) return;
    const judgement = kit.judgeDrillMove(state.fen, m.uci, expected);
    const status = judgement.san ? kit.wrongMoveStatus(judgement.san, openingShortName(drill.name), drill.ideas[state.pl] ?? null) : "";
    dispatch({ type: "move", judgement, status, at: Date.now() });
  };

  const userTurn = isUserTurn(state, script);
  const complete = isComplete(state, script);
  const expected = expectedPly(state, script);
  const boardFen = state.wrong ? state.wrong.fen : state.fen;
  const last = (state.wrong ? [state.wrong.from, state.wrong.to] : state.last) as readonly [Sq, Sq] | null;
  const user = drill.userColor;
  const other: DrillColor = user === "w" ? "b" : "w";
  const progress = drillProgress(state, script);
  const stateName = drillStateName(state, script, visitor);
  const boardLabel = `${drill.name} drill. You play ${colorName(user)}. Move ${state.pl} of ${n}.`;

  const dests = kit ? destsOf(kit.Chess, boardFen) : null;
  const board =
    kit && dests ? (
      <kit.Board
        fen={boardFen}
        orientation={user}
        mover={userTurn ? user : null}
        dests={(from: Sq) => dests.get(from) ?? []}
        onMove={onMove}
        lastMove={last}
        highlights={state.wrong ? { [state.wrong.from]: WRONG_FROM, [state.wrong.to]: WRONG_TO } : undefined}
        arrows={state.hint && expected ? [{ from: expected.uci.slice(0, 2) as Sq, to: expected.uci.slice(2, 4) as Sq, color: HINT_ARROW }] : undefined}
        animationMs={reduceMotion ? 0 : 180}
        label={boardLabel}
        testId="drill-board"
      />
    ) : (
      <StaticBoard fen={boardFen} orientation={user} label={boardLabel} data-testid="drill-board-static" />
    );

  const defaultView = defaultCompletion({ visitor, again, studyHref: study, slug: drill.slug });
  const view = complete && result ? (completion?.({ result, visitor, slug: drill.slug, again, studyHref: study, defaultView }) ?? defaultView) : null;

  const Heading = titleLevel === 1 ? "h1" : "h2";
  const heading = title ?? `Drill the ${openingShortName(drill.name)}`;
  const top = (
    <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase" data-testid="drill-top">
      {colorName(other)} · replies automatically
    </span>
  );
  const bottom = (
    <div className="flex w-full items-center justify-between gap-2.5">
      <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text uppercase">You · {colorName(user)}</span>
      <span className="font-mono text-ui" data-testid="drill-step">
        Move {state.pl} of {n}
      </span>
    </div>
  );

  const actions = view ? (
    (view.actions ?? null)
  ) : (
    <div className="flex w-full gap-1.5">
      <Button
        variant="secondary"
        size="lg"
        className="flex-1"
        iconStart={<Lightbulb />}
        onClick={() => dispatch({ type: "hint" })}
        disabled={!userTurn}
        data-testid="drill-hint"
      >
        Show the Move
      </Button>
      <Button variant="secondary" size="lg" iconStart={<RotateCcw />} onClick={again} data-testid="drill-restart">
        {/* FIX-3: icon only under 300 px (phones at 150 % zoom), where "Show the Move" and "Restart" overflowed the bar. */}
        <span className="max-[299px]:sr-only">Restart</span>
      </Button>
    </div>
  );

  const panel = (
    <div className="flex flex-col gap-3">
      {view ? (
        <div className="flex items-start gap-2.5 border border-cb-good/30 bg-cb-good/7 px-3.5 py-3 text-ui leading-[1.45]" data-testid="drill-complete">
          {view.body}
        </div>
      ) : null}
      <p className="m-0 tabbar:hidden">
        Play {colorName(user)}&apos;s moves from memory. {colorName(other)} replies by itself. A wrong move slides back.
      </p>
      <div className="flex flex-col gap-1.5">
        <ProgressBar
          value={progress.done}
          max={Math.max(1, progress.total)}
          label="Drill progress"
          valueText={`${progress.done} of ${progress.total} ${colorName(user)} moves`}
          data-testid="drill-progress"
        />
        <span className="font-mono text-xs" data-testid="drill-progress-label">
          {progress.done} of {progress.total} {colorName(user)} {progress.total === 1 ? "move" : "moves"}
        </span>
      </div>
      <p key={`${state.run}:${state.pl}`} className="m-0 animate-rc-fade text-[1.0625rem] motion-reduce:animate-none tabbar:text-body" aria-live="polite" data-testid="drill-idea">
        {drillIdea(state, script)}
      </p>
      <div role="status" data-testid="drill-status">
        {state.notice ? (
          <p className="m-0 border border-cb-bad/30 bg-cb-bad/6 px-3.5 py-3 text-ui leading-[1.45]" data-testid="drill-wrong-status">
            {state.notice}
          </p>
        ) : kitFailed ? (
          <p className="m-0 border border-cb-bad/30 bg-cb-bad/6 px-3.5 py-3 text-ui leading-[1.45]">
            The board didn&apos;t load. Check your connection and reload the page.
          </p>
        ) : null}
      </div>
      {extra}
    </div>
  );

  if (layout) return <>{layout({ board, top, bottom, panel, actions, state: stateName })}</>;

  return (
    <div className="rc-learn-s11 contents" data-testid="line-drill" data-state={stateName} data-run={state.run} data-ready={kit ? "" : undefined}>
      <BoardStage
        label="Drill board"
        asideWidth="hub"
        bars="labels"
        top={top}
        bottom={bottom}
        board={board}
        footer={<div className="flex w-full items-center px-3">{actions}</div>}
        aside={
          <div className="flex h-full min-h-0 w-full flex-col border border-cb-border bg-cb-surface" data-testid="drill-panel">
            {/* Phones (plan S11 P/A): progress and status sit directly under the board, so the header (eyebrow and the
                page's h1) is visually hidden there and stays in the accessibility tree. */}
            <header className="flex flex-col gap-1 border-b border-cb-border p-3.5 tabbar:sr-only">
              {eyebrow ? <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">{eyebrow}</span> : null}
              <Heading className="m-0 font-serif text-[2rem] leading-[1.15] font-normal tabbar:text-[1.5rem]" data-testid="drill-title">
                {heading}
              </Heading>
            </header>
            <ScrollRegion label="Drill" className="flex-1 p-3.5 tabbar:px-4 tabbar:py-2.5">
              {panel}
            </ScrollRegion>
            <div className="flex-none border-t border-cb-border p-2.5" data-rc-side-only="">
              {actions}
            </div>
          </div>
        }
      />
    </div>
  );
}

/** The P8a completion views (the visitor table of §4; `learn_paywall_hit` for non-members). */
function defaultCompletion({ visitor, again, studyHref, slug }: { visitor: VisitorKind; again: () => void; studyHref: string; slug: string }): DrillCompletionView {
  const drillHref = `/learn/openings/drill/${slug}`;
  const againButton = (
    <Button variant="secondary" size="lg" onClick={again} data-testid="drill-again">
      Again
    </Button>
  );
  if (visitor === "member") {
    return {
      body: <CompleteNote text="Line complete." />,
      actions: (
        <div className="flex w-full gap-1.5">
          <Button asChild size="lg" className="flex-1">
            <Link href={studyHref} data-testid="drill-study">
              Study the Ideas
            </Link>
          </Button>
          {againButton}
        </div>
      ),
    };
  }
  const text =
    visitor === "lapsed"
      ? "Line complete. Renew your membership to get this line back tomorrow."
      : "Line complete. Start your free trial to get this line back tomorrow.";
  return {
    body: <PaywallNote text={text} visitor={visitor} />,
    actions: (
      <div className="flex w-full gap-1.5">
        <MemberCta memberHref={drillHref} memberLabel="Again" returnTo={drillHref} block className="flex-1" visitor={visitor} data-testid="drill-cta" />
        {againButton}
      </div>
    ),
  };
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0 text-cb-good">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function CompleteNote({ text }: { text: string }) {
  return (
    <>
      <CheckIcon />
      <span>{text}</span>
    </>
  );
}

/** A non-member's completion: the copy, and `learn_paywall_hit {surface: "drill_save"}` once when it shows. */
function PaywallNote({ text, visitor }: { text: string; visitor: VisitorKind }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    trackLearn("learn_paywall_hit", { surface: "drill_save", visitor });
  }, [visitor]);
  return (
    <span className={cn("contents")}>
      <CheckIcon />
      <span data-testid="drill-paywall-copy">{text}</span>
    </span>
  );
}
