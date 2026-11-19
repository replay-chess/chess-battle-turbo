"use client";

// The review's coach lights-up (phase-07 plan §4.5, §5.6, D17, D24-D25), in one module so ReviewScreen, the ⋯ menu,
// the key moment and the phone top bar agree on where "Ask the coach" goes:
//
//   useReviewCoachHref(from)  the coach URL for what the board shows now: in a key moment its ply with the explain
//                             card; otherwise the move on the board, with the explain card when it was an inaccuracy or
//                             worse. Null while the coach is off for the viewer (flag off or not a member), in demos and
//                             before the analysis is done (D12: the coach answers from the stored analysis).
//   ReviewCoachLive           the A key's section in the `?` list, the palette's target (⌘K Ask opens this move), and
//                             `review:text_ready` (D25 a: the verified text swaps in; it waits for the narration).
//   CoachTopBarLink           the phone / iPad-portrait top bar's coach icon (V3iPhoneReview).
//   AskAboutMove              "Ask about this move" in an answered key moment (V3KeyMoments).
//
// With the flags off none of this renders (no disabled stubs); the P3 template text still does.
import Link from "next/link";
import { useEffect } from "react";
import { useStore } from "zustand";
import { useFlag } from "@/lib/flags/client";
import { useCoachEntry, useCoachPrefetch } from "@/lib/api/queries/coach";
import { coachGamePath, explainWorthy, setCoachTarget, type CoachEntrySource } from "@/lib/coach/links";
import { useReviewTextEvents } from "@/lib/realtime/handlers/coach";
import { REVIEW_COACH_SHORTCUTS } from "@/lib/shell/shortcuts";
import { useReview } from "../context";
import { useReviewShortcuts } from "../keys/useReviewShortcuts";
import { judgementAt } from "../model";
import { useNarration } from "../useNarration";

// Title Case on buttons and menu items (the P1 rule `features/review/copy.ts` follows; the boards write sentence case).
export const COACH_COPY = {
  ask: "Ask the Coach",
  askMove: "Ask About This Move",
  writing: "THE COACH IS WRITING…",
} as const;

/** What the coach should open on for the board's current state (null: start at the first key moment). */
export function useReviewCoachTarget(): { ply: number; explain: boolean } {
  const { dto, store } = useReview();
  const mode = useStore(store, (v) => v.mode);
  const momentIndex = useStore(store, (v) => v.momentIndex);
  const ply = useStore(store, (v) => v.ply);
  const moment = mode === "moment" ? dto.review?.moments[momentIndex] : undefined;
  if (moment) return { ply: moment.ply, explain: true };
  const shown = Math.max(0, ply);
  return { ply: shown, explain: ply >= 0 && explainWorthy(judgementAt(dto.analysis, ply)) };
}

/** The coach URL for the board's current state, or null while no coach entry point may render. */
export function useReviewCoachHref(from: CoachEntrySource): string | null {
  const { refId, phase, demo } = useReview();
  const entry = useCoachEntry();
  const target = useReviewCoachTarget();
  if (!entry || demo || phase.kind !== "done") return null;
  return coachGamePath(refId, { ply: target.ply, explain: target.explain, from });
}

/** True while the summary's template text is waiting for the coach's (A1 `textStatus` + `textJobQueued`, §5.6). */
export function textQueued(review: { textStatus: string; textJobQueued?: boolean } | null | undefined): boolean {
  return review?.textStatus === "template" && review.textJobQueued === true;
}

function ReviewCoachShortcuts() {
  useReviewShortcuts("coach", REVIEW_COACH_SHORTCUTS);
  return null;
}

/** The ⌘K Ask target: this game at the board's move while the review is mounted. */
function PaletteTarget() {
  const { refId } = useReview();
  const { ply, explain } = useReviewCoachTarget();
  useEffect(() => setCoachTarget({ gameRef: refId, ply, explain }), [refId, ply, explain]);
  return null;
}

/** `review:text_ready` for this game (flag `review-llm-text`): swap in the coach's text, after the narration. */
function TextLive() {
  const { refId, dto, phase } = useReview();
  const narration = useNarration();
  useReviewTextEvents(refId, {
    enabled: phase.kind === "done",
    queued: textQueued(dto.review),
    hold: narration.status === "playing" || narration.status === "paused",
  });
  return null;
}

/** Everything the review screen mounts for the coach (renders nothing; each part only with its flag). */
export function ReviewCoachLive() {
  const { demo } = useReview();
  const entry = useCoachEntry();
  const llmText = useFlag("review-llm-text");
  if (demo) return null;
  return (
    <>
      {entry ? (
        <>
          <ReviewCoachShortcuts />
          <PaletteTarget />
        </>
      ) : null}
      {llmText ? <TextLive /> : null}
    </>
  );
}

function ChatIcon({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
    </svg>
  );
}

/** The phone top bar's coach icon (V3iPhoneReview `aria-label="Ask the coach"`), next to the title. */
export function CoachTopBarLink() {
  const { refId } = useReview();
  const href = useReviewCoachHref("phone_topbar");
  const prefetch = useCoachPrefetch(refId, href ?? "", href !== null);
  if (!href) return null;
  return (
    <Link
      href={href}
      prefetch={false}
      className="inline-flex size-11 shrink-0 items-center justify-center text-cb-text focus-visible:-outline-offset-2"
      aria-label={COACH_COPY.ask}
      title={COACH_COPY.ask}
      data-testid="review-topbar-coach"
      {...prefetch}
    >
      <ChatIcon />
    </Link>
  );
}

/** "Ask about this move" in an answered key moment (V3KeyMoments): the moment's ply with the explain card. */
export function AskAboutMove({ ply }: { ply: number }) {
  const { refId, demo } = useReview();
  const entry = useCoachEntry();
  const href = coachGamePath(refId, { ply, explain: true, from: "moment" });
  const prefetch = useCoachPrefetch(refId, href, entry && !demo);
  if (!entry || demo) return null;
  return (
    <Link href={href} prefetch={false} className="rv-btn-s" style={{ minHeight: 44 }} data-testid="moment-ask-coach" {...prefetch}>
      <ChatIcon size={14} />
      {COACH_COPY.askMove}
    </Link>
  );
}
