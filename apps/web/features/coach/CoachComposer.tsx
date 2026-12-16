"use client";

// The question box (phase-07 plan §4.2.2, §4.2.4, §4.2.5; V3CoachTyping): a form with a visually hidden label "Your
// question", a 48 px textarea that grows with its text up to a few lines (CSS `field-sizing`; placeholder "Ask about
// this position", "Needs a connection" offline, "Membership ended" in the paywall), a counter from 450 characters (red
// and Send disabled over 500: the text is never cut, round 7 D4), and one 48 px solid button that is "Send question" or, while an answer streams, "Stop answer". Enter sends (never
// Stop: a second Enter while the answer starts does nothing), Shift+Enter adds a line; ↑ in an empty box recalls the
// last question. The box is `data-testid="coach-composer"` (the one-viewport rule 2: it is always inside the viewport
// outside the paywall).
import { ArrowRight, Square } from "lucide-react";
import type { RefObject } from "react";
import { COACH_QUESTION_MAX_CHARS } from "@repo/contracts/limits";
import { IconButton } from "@/components/ui/icon-button";
import { OFFLINE_PLACEHOLDER } from "@/lib/coach/copy";

/** The counter shows from this many characters on (§4.2.2). */
export const COUNTER_FROM = 450;

/** What a key in the question box does (staging m4): Enter sends once, Shift+Enter is a new line, ↑ recalls. */
export function composerKey(
  e: { key: string; shiftKey: boolean; isComposing: boolean },
  value: string,
  canSend: boolean,
): "send" | "block" | "recall" | null {
  if (e.isComposing) return null;
  if (e.key === "ArrowUp") return value ? null : "recall";
  // Enter never adds a line and never submits the form itself (while an answer starts the button is Stop): it sends
  // when sending is possible, otherwise it does nothing.
  return e.key !== "Enter" || e.shiftKey ? null : canSend ? "send" : "block";
}

const PLACEHOLDER = {
  ask: "Ask about this position",
  general: "Ask about your games",
  offline: OFFLINE_PLACEHOLDER,
  ended: "Membership ended",
  paused: "Paused for fair use",
  wait: "One moment",
} as const;

export function CoachComposer({
  value,
  scope,
  inputDisabled,
  sendEnabled,
  mode,
  placeholder,
  inputRef,
  onChange,
  onSubmit,
  onStop,
  onRecall,
}: {
  value: string;
  scope: "game" | "general";
  inputDisabled: boolean;
  sendEnabled: boolean;
  mode: "send" | "stop";
  placeholder: "ask" | "offline" | "ended" | "paused" | "wait";
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (text: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onRecall: () => string | null;
}) {
  const shown = placeholder === "ask" && scope === "general" ? PLACEHOLDER.general : PLACEHOLDER[placeholder];
  // (The length typed, as the counter shows it: over 500 the counter is red and Send is disabled.)
  const length = value.length;
  const counting = length >= COUNTER_FROM;
  return (
    <form
      className="co-form"
      data-testid="coach-composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (mode === "stop") onStop();
        else if (sendEnabled) onSubmit();
      }}
    >
      <label htmlFor="coach-q" className="co-vh">
        Your question
      </label>
      <textarea
        ref={inputRef}
        id="coach-q"
        className="co-input"
        value={value}
        aria-invalid={length > COACH_QUESTION_MAX_CHARS || undefined}
        disabled={inputDisabled}
        placeholder={shown}
        enterKeyHint="send"
        aria-describedby={counting ? "coach-q-count" : undefined}
        data-testid="coach-input"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          const k = composerKey(e.nativeEvent, value, mode === "send" && sendEnabled);
          const last = k === "recall" && onRecall();
          if (last) onChange(last);
          else if (k === "send") onSubmit();
          else if (k !== "block") return;
          e.preventDefault();
        }}
      />
      {mode === "stop" ? (
        <IconButton variant="solid" size="lg" type="submit" label="Stop answer" icon={<Square />} className="co-send" data-testid="coach-stop" />
      ) : (
        <IconButton
          variant="solid"
          size="lg"
          type="submit"
          label="Send question"
          icon={<ArrowRight />}
          className="co-send"
          disabled={!sendEnabled}
          data-testid="coach-send"
        />
      )}
      {counting ? (
        <span id="coach-q-count" className="co-vh" aria-live="polite">
          {length} of {COACH_QUESTION_MAX_CHARS} characters
        </span>
      ) : null}
    </form>
  );
}

/**
 * The visible counter under the box ("452 / 500"), only from 450 characters on; red from 500 (over it Send is disabled
 * until the question is shortened: nothing is cut, round 7 D4).
 */
export function ComposerCounter({ length }: { length: number }) {
  if (length < COUNTER_FROM) return null;
  return (
    <span className="co-count" aria-hidden="true" data-over={length >= COACH_QUESTION_MAX_CHARS ? "" : undefined} data-testid="coach-counter">
      {length} / {COACH_QUESTION_MAX_CHARS}
    </span>
  );
}
