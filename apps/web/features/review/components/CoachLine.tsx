"use client";

// CoachLine (plan §4.1): the `C` avatar and the template sentences. While the narration plays, the sentence being
// spoken gets the amber wash plus weight and the others dim (never colour alone, §8.10). The VERIFIED tag shows only
// when the text passed the LLM verifier, never for template text (P3-D16). The narration controls load lazily (§9.6)
// and only where the Web Speech API exists.
//
// P7 (phase-07 plan §4.5, §5.6) refines the tag per block: it shows when every sentence of THIS block is model-written
// and passed the verifier (`v`), with textStatus "ready", or "fallback" for a block that passed while another field
// fell back to its template. While REVIEW_TEXT is queued (`writing`), the template shows with the mono line "THE COACH
// IS WRITING…" (aria-live polite); when `review:text_ready` swaps the text in, it fades in (150 ms, `rv-fadein`).
// With `review-llm-text` on, the summary reports `review_text_viewed` once per text source it showed.

import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import type { Sentence, TextStatus } from "@repo/contracts/http/review";
import { trackCoach } from "@/lib/analytics/coach-events";
import { useFlag } from "@/lib/flags/client";
import { useReview } from "../context";
import { useNarration } from "../useNarration";
import { COACH_COPY } from "./ReviewCoach";

const NarrationControls = dynamic(() => import("./NarrationControls"), { ssr: false });

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12l5 5 9-10" />
    </svg>
  );
}

/** The VERIFIED rule for one text block (P3-D16, refined per block by P7 §4.5). */
export function blockVerified(sentences: readonly Sentence[], textStatus: TextStatus | null): boolean {
  return (textStatus === "ready" || textStatus === "fallback") && sentences.length > 0 && sentences.every((s) => s.v);
}

export function CoachLine({
  sentences,
  textStatus,
  context,
  writing = false,
}: {
  sentences: readonly Sentence[];
  textStatus: TextStatus | null;
  context: "summary" | "moment";
  /** P7: the coach's text is being written for this review (template on screen until `review:text_ready`). */
  writing?: boolean;
}) {
  const { narrator, demo } = useReview();
  const narration = useNarration();
  const narrating = narration.status === "playing" || narration.status === "paused";
  const verified = blockVerified(sentences, textStatus);
  const llmText = useFlag("review-llm-text");
  // The text fades in only when it changes source after the first paint (the swap), never on load.
  const firstVerified = useRef(verified);
  const swapped = verified !== firstVerified.current;
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!llmText || demo || context !== "summary" || sentences.length === 0) return;
    const source = sentences.every((s) => s.v) ? "llm" : "template";
    if (reported.current === source) return;
    reported.current = source;
    trackCoach("review_text_viewed", { source, verified, surface: "review" });
  }, [llmText, demo, context, sentences, verified]);
  return (
    <div className="rv-coach" data-testid="coach-line" data-verified={verified ? "" : undefined}>
      <span className="rv-av" data-ink="" data-size="28" aria-hidden="true">
        C
      </span>
      <div className="rv-coach__body">
        <p key={verified ? "llm" : "template"} className={swapped ? "rv-coach__text rv-fadein" : "rv-coach__text"} data-narrating={narrating ? "" : undefined}>
          {sentences.map((s, i) => (
            <span key={i} className="rv-sent" data-on={narrating && i === narration.sentence ? "" : undefined}>
              {s.t}{" "}
            </span>
          ))}
        </p>
        {verified ? (
          <span className="rv-ver" data-testid="coach-line-verified">
            <CheckIcon />
            VERIFIED
          </span>
        ) : null}
        <span aria-live="polite" className="font-mono text-[0.625rem] tracking-[0.12em] text-cb-text-soft empty:hidden" data-testid="coach-line-writing">
          {writing && llmText && !verified ? COACH_COPY.writing : ""}
        </span>
        {narrator ? <NarrationControls context={context} /> : null}
      </div>
    </div>
  );
}
