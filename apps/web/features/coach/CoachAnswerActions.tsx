"use client";

// The row under a verified answer (phase-07 plan §4.2.2, §4.2.4): the VERIFIED tag, "Show on board" ↔ "Hide arrows"
// (the answer's annotation on the board), "Listen" (Web Speech, flag `coach-voice`, hidden without speechSynthesis,
// never auto-plays), "Copy answer" (the text, a newline, this screen's absolute URL with `ply`; toast "Copied") and the
// ⋯ menu with "Report a wrong answer" (flag `coach-feedback`): reason chips and an optional 300-character note → CO-7,
// optimistic, toast "Thanks. We review flagged answers every month". A stopped answer shows the "Stopped" caption
// instead of the tag.
import { Check, Copy, Volume2 } from "lucide-react";
import dynamic from "next/dynamic";
import type { CoachFeedback } from "@repo/contracts/http/coach";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { STOPPED_CAPTION } from "@/lib/coach/copy";
import { useCoachVoiceEnabled } from "@/lib/sound/voice";

// The ⋯ menu and its report popover load on first need (flag `coach-feedback`): the menu, popover and toggle
// primitives stay out of the coach's first load (§9.1 route budget).
const ReportMenu = dynamic(() => import("./CoachReportMenu").then((m) => m.CoachReportMenu), {
  ssr: false,
  loading: () => <span className="inline-block size-9" aria-hidden="true" />,
});

export function CoachAnswerActions({
  verified,
  stopped,
  shown,
  canShow,
  listening,
  onShow,
  showElsewhere = false,
  onListen,
  onCopy,
  onReport,
}: {
  verified: boolean;
  stopped: boolean;
  /** The answer's arrows are on the board. */
  shown: boolean;
  /** The answer has an annotation to draw. */
  canShow: boolean;
  /** Listen is offered (flag on, speech available) and whether this answer is being read. */
  listening: boolean | null;
  onShow: () => void;
  /** fix-r8 (A7): the answer is about another position; the button opens it (its arrows belong there only). */
  showElsewhere?: boolean;
  onListen: () => void;
  onCopy: () => void;
  /** Null hides the ⋯ menu (flag `coach-feedback` off, or nothing stored to report). */
  onReport: ((f: CoachFeedback) => void) | null;
}) {
  // Phase 10 (Settings › Sounds and voice, "Read coach lines aloud"): off hides Listen; true without account-v3.
  const voiceOn = useCoachVoiceEnabled();
  return (
    <div className="co-actions co-fade" data-testid="coach-answer-actions">
      {stopped ? (
        <span className="co-caption" data-testid="coach-stopped">
          {STOPPED_CAPTION}
        </span>
      ) : verified ? (
        // The DS tag look (V3Coach `.ver`), as a span: the kit Tag's variants are not worth a module on the first load.
        <span className="co-ver" data-testid="coach-verified">
          <Check aria-hidden="true" strokeWidth={3} />
          VERIFIED
        </span>
      ) : null}
      {canShow ? (
        <Button variant="secondary" size="sm" className="co-act" pressed={shown && !showElsewhere} onClick={onShow} data-testid="coach-show-on-board" data-elsewhere={showElsewhere ? "" : undefined}>
          {showElsewhere ? "Go to This Position" : shown ? "Hide arrows" : "Show on board"}
        </Button>
      ) : null}
      {listening !== null && voiceOn ? (
        <Button
          variant="secondary"
          size="sm"
          className="co-act"
          pressed={listening}
          iconStart={<Volume2 aria-hidden="true" />}
          onClick={onListen}
          data-testid="coach-listen"
        >
          Listen
        </Button>
      ) : null}
      <IconButton label="Copy answer" icon={<Copy />} size="sm" className="co-act" onClick={onCopy} data-testid="coach-copy" />
      {onReport ? <ReportMenu onReport={onReport} /> : null}
    </div>
  );
}
