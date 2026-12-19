"use client";

// The conversation (phase-07 plan §4.1 rules 3–4, §4.2.2, §4.2.3, §4.2.7): the one scroller of the coach screen
// (`[data-rc-scroll]`, `role="log"`). In order: the explain card (`explain=1`), the empty intro (desktop) and the
// starter (phones) on an empty thread, the not-ready / analysis-failed note, the thread's cached messages (oldest
// first; older pages load when the member scrolls to the top), then this screen's turns and engine notes, and the
// thinking row of the answer in progress.
//
// Scrolling: new content follows the bottom only when the member is within 48 px of it; otherwise "New answer ↓"
// appears in its own row under the log. Loading an older page keeps the visible messages where they were. Screen readers: the log itself is not
// live (sentences would be read one by one); a hidden status region reads each finished answer once (§12.8).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CoachMessageView, CoachSuggestion, EngineLine, PlyView } from "@repo/contracts/http/coach";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ANALYSIS_FAILED_NOTE } from "@/lib/coach/copy";
import { SanText } from "@/components/coach/SanText";
import { isBusy, turnText, type CoachState, type CoachTurn } from "./coachMachine";
import { bubbleOfMessage, bubbleOfTurn, CoachBubble, type BubbleActions, type BubbleView } from "./CoachBubble";
import { CoachEmptyIntro } from "./CoachEmptyIntro";
import { CoachStarter } from "./CoachStarter";
import { lineText } from "./EngineLineNote";
import { ExplainCard } from "./ExplainCard";
import { NewAnswerChip } from "./NewAnswerChip";
import { RECHECKING_LABEL, ThinkingRow } from "./ThinkingRow";
import { UserBubble } from "./UserBubble";

/** Within this many px of the bottom, new sentences scroll the log (§4.1 rule 3). */
export const FOLLOW_PX = 48;
/** The thinking row stays at least this long (research §13.6). */
export const THINKING_MIN_MS = 400;

export const NOT_READY_NOTE = "The coach can answer once the review is ready";

export interface ConversationProps {
  scope: "game" | "general";
  plyView: PlyView | null;
  state: CoachState;
  history: readonly CoachMessageView[];
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
  canAsk: boolean;
  onPick: (s: CoachSuggestion, index: number) => void;
  onExplain: () => void;
  /** Actions of one bubble; `question` is the question it answered (for a cached message's Try again). */
  actionsFor: (view: BubbleView, retry: { turnId: string } | { message: CoachMessageView; question: string }) => BubbleActions;
  onRetryAnalysis: (() => void) | null;
  retryingAnalysis: boolean;
  backHref: string | null;
  /** Phones: the conversation sheet covers the board ("Expand conversation"). */
  sheetExpanded?: boolean;
}

function thinkingLabel(state: CoachState, turn: CoachTurn): string | null {
  if (state.phase === "retracting") return RECHECKING_LABEL;
  if (state.phase === "engine") return turn.statusLabel;
  return null;
}

/** True while `on`, and for at least `ms` after it turned on. */
function useMinVisible(on: boolean, ms: number): boolean {
  const [hold, setHold] = useState(false);
  const since = useRef<number | null>(null);
  useEffect(() => {
    if (on) {
      since.current = performance.now();
      setHold(true);
      return;
    }
    if (since.current === null) return;
    const left = ms - (performance.now() - since.current);
    since.current = null;
    if (left <= 0) {
      setHold(false);
      return;
    }
    const t = setTimeout(() => setHold(false), left);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on || hold;
}

export function CoachConversation(p: ConversationProps) {
  const { state, plyView, scope } = p;
  const log = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);
  // The log's bottom (scrollHeight − clientHeight) when it was last seen: by a pin, a resize or a scroll event. A scroll
  // in the same frame as new content (the member scrolls up, then a sentence lands) has not dispatched its scroll event
  // yet, so the bottom effect also compares scrollTop with it before it follows (regression round 3: coach-sheet chip).
  const seenBottom = useRef(0);
  const pin = (el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    seenBottom.current = el.scrollTop;
  };
  const [newBelow, setNewBelow] = useState(false);
  const turns = state.entries;
  const empty = p.history.length === 0 && turns.length === 0;
  const active = state.active === null ? null : (turns.find((e): e is CoachTurn => e.type === "turn" && e.clientId === state.active) ?? null);
  const busy = isBusy(state.phase) && active !== null;
  const needsThinkingRow = busy && (active.sentences.length === 0 || state.phase === "retracting" || state.phase === "engine");
  const showThinking = useMinVisible(needsThinkingRow, THINKING_MIN_MS) && busy;

  // What changed at the bottom: the number of entries, sentences, the phase.
  const sentenceCount = turns.reduce((n, e) => n + (e.type === "turn" ? e.sentences.length + (e.fallback ? 1 : 0) + (e.error ? 1 : 0) : 1), 0);
  const tail = `${turns.length}:${sentenceCount}:${p.history.length}:${state.phase}`;
  // On mount the log opens at the newest message when there is a history, at the top otherwise (the intro, the
  // starter and the explain card read from their first line).
  const mounted = useRef(false);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    if (!mounted.current) {
      mounted.current = true;
      if (p.history.length > 0 || turns.length > 0) {
        pin(el);
        // The explain card after a history is read from its first line: when it is taller than the log (a phone at 150 %
        // zoom), the bottom pin hid its overline and title above the fold (verify-2 UI-8), so its top is aligned instead.
        const card = el.querySelector<HTMLElement>('[data-testid="coach-explain-card"]');
        if (card) {
          const above = card.getBoundingClientRect().top - el.getBoundingClientRect().top;
          if (above < 0) el.scrollTop += above;
        }
      }
      return;
    }
    if (following.current && seenBottom.current - el.scrollTop > FOLLOW_PX) following.current = false;
    if (following.current) {
      pin(el);
      setNewBelow(false);
    } else {
      setNewBelow(true);
    }
    // `tail` sums up what changed at the bottom; the counts it is built from are read here on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tail]);

  // The log's box changes size under it (the phone sheet expanded or collapsed, the keyboard collapsing the board, a
  // limit note in the footer): a log that followed the newest message keeps following it (§4.1 rule 3). The toggle is
  // pinned in a layout effect, before the browser's own scroll event can mark the log as scrolled away. An empty
  // thread (only the intro, the starter or the explain card) has no newest message to follow: it stays at its first
  // line, on mount (this effect runs then too) and after Expand → Show board.
  const hasMessages = useRef(false);
  useLayoutEffect(() => {
    hasMessages.current = !empty;
  });
  useLayoutEffect(() => {
    const el = log.current;
    if (el && mounted.current && following.current && hasMessages.current) pin(el);
  }, [p.sheetExpanded]);
  useEffect(() => {
    const el = log.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight === height) return;
      height = el.clientHeight;
      if (following.current && hasMessages.current) el.scrollTop = el.scrollHeight;
      seenBottom.current = el.scrollHeight - el.clientHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // fix-r13 item 5 (coach-explain.spec:18 on desktop: the explain card opened 15 % below the fold; coach-sheet.spec:40 on
  // phones: the log opened 50 px above the newest message): the log is pinned on mount, but its messages finish laying
  // out after that (their action rows, the card's body), so the bottom moved away from a log that was following it.
  // Content that grows under a following log keeps it at the bottom; an explain card taller than the log stays read
  // from its first line (verify-2 UI-8).
  useEffect(() => {
    const el = log.current;
    if (!el || typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined") return;
    let last = el.scrollHeight;
    const repin = () => {
      const h = el.scrollHeight;
      if (h === last) return;
      const grew = h > last;
      last = h;
      if (!grew || !mounted.current || !following.current || !hasMessages.current) return;
      const card = el.querySelector<HTMLElement>('[data-testid="coach-explain-card"]');
      if (card && card.offsetHeight > el.clientHeight) return;
      pin(el);
    };
    const ro = new ResizeObserver(repin);
    const watch = () => {
      for (const c of Array.from(el.children)) ro.observe(c);
    };
    watch();
    const mo = new MutationObserver(() => {
      watch();
      repin();
    });
    mo.observe(el, { childList: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, []);

  // Older pages are prepended: keep the first visible message in place.
  const firstRef = p.history[0]?.ref ?? null;
  const beforeLoad = useRef<{ height: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = log.current;
    const before = beforeLoad.current;
    if (!el || !before) return;
    beforeLoad.current = null;
    el.scrollTop = before.top + (el.scrollHeight - before.height);
  }, [firstRef]);

  const onScroll = () => {
    const el = log.current;
    if (!el) return;
    seenBottom.current = el.scrollHeight - el.clientHeight;
    following.current = seenBottom.current - el.scrollTop <= FOLLOW_PX;
    if (following.current) setNewBelow(false);
    if (el.scrollTop < 40 && p.hasOlder && !p.loadingOlder) {
      beforeLoad.current = { height: el.scrollHeight, top: el.scrollTop };
      p.loadOlder();
    }
  };

  const toBottom = () => {
    const el = log.current;
    if (!el) return;
    following.current = true;
    seenBottom.current = el.scrollTop; // followed from here until the smooth scroll's own events say otherwise
    el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setNewBelow(false);
  };

  // The finished answer, read once by screen readers.
  const lastDone = [...turns].reverse().find((e): e is CoachTurn => e.type === "turn" && (e.status === "complete" || e.status === "fallback"));
  const announce = lastDone ? (lastDone.status === "fallback" ? (lastDone.fallback?.text ?? "") : turnText(lastDone)) : "";

  const explain = scope === "game" && state.explainOpen && plyView?.explain ? plyView.explain : null;
  const explainCard = explain ? <ExplainCard explain={explain} disabled={!p.canAsk} onExplain={p.onExplain} /> : null;
  const starter = plyView?.starter?.sentences ?? null;
  const suggestions = plyView?.suggestions ?? [];
  const engineLine: EngineLine | null = plyView?.engineLine ?? null;

  return (
    <>
      <div
        ref={log}
        className="rc-scroll co-log"
        data-rc-scroll=""
        role="log"
        aria-live="off"
        aria-label="Conversation with the coach"
        tabIndex={0}
        onScroll={onScroll}
        data-testid="coach-log"
      >
        {p.loadingOlder ? (
          <div className="flex justify-center" role="status" aria-label="Loading older messages">
            <Spinner size="sm" />
          </div>
        ) : null}
        {explainCard && p.history.length === 0 ? explainCard : null}
        {state.phase === "not_ready" || state.analysis.status === "failed" ? (
          <NotReadyNote
            failed={state.analysis.status === "failed"}
            pct={state.analysis.pct}
            onRetry={p.onRetryAnalysis}
            retrying={p.retryingAnalysis}
            backHref={p.backHref}
          />
        ) : empty && !explain ? (
          <>
            <CoachEmptyIntro scope={scope} />
            {starter && starter.length > 0 ? (
              <CoachStarter sentences={starter} suggestions={suggestions} disabled={!p.canAsk} onPick={p.onPick} />
            ) : null}
          </>
        ) : null}
        {p.history.map((m, i) => {
          if (m.role === "user") return <UserBubble key={m.ref} text={m.text ?? ""} />;
          const view = bubbleOfMessage(m);
          const prev = p.history[i - 1];
          const question = prev && prev.role === "user" ? (prev.text ?? "") : "";
          return <CoachBubble key={m.ref} view={view} engineLine={engineLine} actions={p.actionsFor(view, { message: m, question })} />;
        })}
        {/* With a history the log opens at the newest message, so the explain card (`explain=1`) sits right after it,
            in view, instead of above the fold (§4.2.7). */}
        {explainCard && p.history.length > 0 ? explainCard : null}
        {turns.map((e) => {
          if (e.type === "engine_note") {
            return (
              <div key={e.id} className="co-coach co-fade" data-testid="coach-engine-line">
                <span className="co-av" aria-hidden="true">
                  C
                </span>
                <p className="co-coach__text">
                  <SanText text={`Engine line: ${lineText(e.engineLine)}.`} moves={e.engineLine.san} />
                </p>
              </div>
            );
          }
          const view = bubbleOfTurn(e);
          return (
            <div key={e.id} className="contents">
              {e.showQuestion ? <UserBubble text={e.question} /> : null}
              <CoachBubble view={view} engineLine={engineLine} actions={p.actionsFor(view, { turnId: e.id })} />
              {showThinking && e.clientId === state.active ? <ThinkingRow label={thinkingLabel(state, e)} /> : null}
            </div>
          );
        })}
      </div>
      {/* Below the log, not over it: the chip never covers the answer it points to (staging M5). */}
      {newBelow ? <NewAnswerChip onClick={toBottom} /> : null}
      <div role="status" className="co-vh" data-testid="coach-announce">
        {announce}
      </div>
    </>
  );
}

function NotReadyNote({
  failed,
  pct,
  onRetry,
  retrying,
  backHref,
}: {
  failed: boolean;
  pct: number | null;
  onRetry: (() => void) | null;
  retrying: boolean;
  backHref: string | null;
}) {
  if (failed) {
    return (
      <div className="co-notready" data-testid="coach-analysis-failed">
        <p className="m-0">{ANALYSIS_FAILED_NOTE}</p>
        {onRetry ? (
          <Button variant="secondary" size="md" className="self-start" loading={retrying} onClick={onRetry} data-testid="coach-retry-analysis">
            Retry analysis
          </Button>
        ) : null}
      </div>
    );
  }
  const value = pct ?? 0;
  return (
    <div className="co-notready" data-testid="coach-not-ready">
      <p className="m-0">
        {NOT_READY_NOTE}
        {pct !== null ? <span className="co-soft"> · Analysing {Math.round(value)}%</span> : null}
      </p>
      {/* native: no script for a bar that only moves with `analysis:progress` */}
      <progress className="co-progress" max={100} value={Math.round(value)} aria-label="Review progress" data-testid="coach-progress" />
      {backHref ? (
        <a href={backHref} className="inline-flex items-center self-start text-sm underline underline-offset-3 pointer-coarse:min-h-11" data-testid="coach-not-ready-back">
          Back to review
        </a>
      ) : null}
    </div>
  );
}
