"use client";

// One coach answer (phase-07 plan §4.2.2, §4.2.3): the "C" avatar, the verified sentences (SanText: SAN in Geist Mono,
// React text nodes only; each fades in over 120 ms, none under reduced motion), then by status:
// - complete: CoachAnswerActions (VERIFIED, Show on board, Listen, Copy, ⋯ Report);
// - stopped: the sentences shown so far, the "Stopped" caption and Try again (CO-4);
// - fallback: EngineLineNote with the server's text (first line in bold, the reason line under it) and Try again;
// - failed (an `error` frame, the idle watchdog, a dropped connection): "Connection lost. The part above was checked."
//   when sentences arrived, otherwise "The coach couldn't answer.", with the engine line from `plyView` (no request)
//   and Try again.
// A stored answer streamed again (`meta.replay`: a chip or a typed question asked again at the same ply) carries
// `data-replay` and the caption "Same answer as before" above its text (round 9 item L: run 8 saw no caption on a typed
// repeat), so it is not taken for a fresh one.
// A bubble is either a turn of this screen or a message from the thread cache; `bubbleOf*` give both one shape.
import { RotateCcw } from "lucide-react";
import type { Annotation, CoachCheck, CoachFallbackView, CoachFeedback, CoachMessageView, EngineLine } from "@repo/contracts/http/coach";
import { Button } from "@/components/ui/button";
import { SanText } from "@/components/coach/SanText";
import { CONNECTION_LOST_NOTE } from "@/lib/coach/copy";
import { turnAnnotation, type CoachTurn } from "./coachMachine";
import { CoachAnswerActions } from "./CoachAnswerActions";
import { EngineLineNote, lineText } from "./EngineLineNote";

export const COULD_NOT_ANSWER = "The coach couldn’t answer.";

export interface BubbleView {
  /** A turn id or a message ref (React key, the Show on board key). */
  key: string;
  /** The coach message ref (feedback), when the server made one. */
  ref: string | null;
  /** FIX-3 S2: each sentence with the moves the server's verifier checked in it (live frame `checks`, stored `c`). */
  sentences: { text: string; checks: CoachCheck[] }[];
  status: "pending" | "streaming" | "complete" | "fallback" | "stopped" | "failed";
  verified: boolean;
  fallback: CoachFallbackView | null;
  annotation: Annotation | null;
  createdAt: number;
  /** A failed stream, fallback or stopped answer that may be tried again (CO-4 can answer it). */
  retryable: boolean;
  /** A stored answer streamed again (`meta.replay`), not a fresh one. */
  replay?: boolean;
  /**
   * fix-r8 (A7): the ply the answer is about (a stored message's `ply`; a turn of this screen is about the board's ply,
   * undefined). Its arrows are drawn from that position, so they are shown only on it.
   */
  ply?: number | null;
}

export function bubbleOfTurn(turn: CoachTurn): BubbleView {
  return {
    key: turn.id,
    ref: turn.coachMessageRef,
    sentences: turn.sentences.map((s) => ({ text: s.text, checks: s.checks })),
    status: turn.status,
    verified: turn.done?.verified ?? false,
    fallback: turn.fallback,
    annotation: turnAnnotation(turn),
    createdAt: turn.endedAt ?? turn.startedAt,
    retryable: turn.status === "failed" ? (turn.error?.retryable ?? true) : true,
    replay: turn.replay,
  };
}

export function bubbleOfMessage(m: CoachMessageView): BubbleView {
  const status: BubbleView["status"] =
    m.status === "aborted" ? "stopped" : m.status === "failed" ? "failed" : m.status === "fallback" ? "fallback" : m.status === "streaming" ? "streaming" : "complete";
  return {
    key: m.ref,
    ref: m.ref,
    sentences: m.sentences.filter((s) => s.v).map((s) => ({ text: s.t, checks: s.c ?? [] })),
    status,
    verified: m.verified,
    fallback: m.fallback,
    annotation: m.annotations,
    createdAt: Date.parse(m.createdAt),
    ply: m.ply,
    // Round 11 (judge 13): Try again only for an answer the server can answer again (an older payload: as before).
    retryable: m.retryable ?? true,
  };
}

/** The fallback text split into the board's two lines: "… (+2.7)." and the reason line after it. */
export function fallbackLines(text: string): [string, string | null] {
  const m = /^([\s\S]*?\)\.)\s+([\s\S]+)$/.exec(text);
  return m ? [m[1]!, m[2]!] : [text, null];
}

export interface BubbleActions {
  canRetry: boolean;
  onRetry: () => void;
  shown: boolean;
  onShow: () => void;
  /** fix-r8 (A7): the answer is about another position: its button goes there instead of drawing here. */
  showElsewhere?: boolean;
  /** fix-r9 item 2: whether the answer has anything the board on screen may draw (unset: it has an annotation). */
  canShow?: boolean;
  listening: boolean | null;
  onListen: () => void;
  onCopy: () => void;
  onReport: ((f: CoachFeedback) => void) | null;
}

export function CoachBubble({ view, engineLine, actions }: { view: BubbleView; engineLine: EngineLine | null; actions: BubbleActions }) {
  const done = view.status === "complete" || view.status === "stopped";
  const hasText = view.sentences.length > 0;
  if (!hasText && !view.fallback && view.status !== "failed" && view.status !== "stopped") return null;
  const failedNote = hasText ? CONNECTION_LOST_NOTE : COULD_NOT_ANSWER;
  return (
    <div
      className="co-coach"
      data-testid="coach-bubble"
      data-status={view.status}
      data-verified={view.verified ? "" : undefined}
      data-replay={view.replay ? "" : undefined}
    >
      <span className="co-av" aria-hidden="true">
        C
      </span>
      <div className="co-coach__body">
        {view.replay && hasText ? (
          <span className="co-coach__replay" data-testid="coach-replay-caption">
            Same answer as before
          </span>
        ) : null}
        {hasText ? (
          <p className="co-coach__text" data-testid="coach-answer">
            {view.sentences.map((s, i) => (
              <span key={i} className="co-fade" data-testid="coach-sentence">
                <SanText text={s.text} checks={s.checks} />{" "}
              </span>
            ))}
          </p>
        ) : null}
        {view.fallback ? (
          <EngineLineNote
            text={fallbackLines(view.fallback.text)[0]}
            reasonLine={fallbackLines(view.fallback.text)[1]}
            engineLine={view.fallback.engineLine}
            onRetry={view.retryable ? actions.onRetry : undefined}
            retryDisabled={!actions.canRetry}
            testId="coach-fallback"
          />
        ) : null}
        {view.status === "failed" ? (
          <EngineLineNote
            text={engineLine ? `${failedNote} Here is the engine’s best line instead: ${lineText(engineLine)}.` : failedNote}
            engineLine={engineLine}
            onRetry={view.retryable ? actions.onRetry : undefined}
            retryDisabled={!actions.canRetry}
            testId="coach-stream-error"
          />
        ) : null}
        {done && (hasText || view.status === "stopped") ? (
          <CoachAnswerActions
            verified={view.status === "complete" && view.verified}
            stopped={view.status === "stopped"}
            shown={actions.shown}
            canShow={(actions.canShow ?? view.annotation !== null) && view.status === "complete"}
            listening={hasText ? actions.listening : null}
            onShow={actions.onShow}
            showElsewhere={actions.showElsewhere ?? false}
            onListen={actions.onListen}
            onCopy={actions.onCopy}
            onReport={view.status === "complete" && view.ref ? actions.onReport : null}
          />
        ) : null}
        {view.status === "stopped" && view.retryable ? (
          <Button
            variant="secondary"
            size="sm"
            className="co-act self-start"
            iconStart={<RotateCcw aria-hidden="true" />}
            onClick={actions.onRetry}
            disabled={!actions.canRetry}
            data-testid="coach-try-again"
          >
            Try again
          </Button>
        ) : null}
      </div>
    </div>
  );
}
