"use client";

// "New answer ↓" (phase-07 plan §4.1 rule 3): new sentences auto-scroll the conversation only when the member is within
// 48 px of its bottom; otherwise this chip appears in a row under the log (never over the reply) and scrolls down on press.
import { ArrowDown } from "lucide-react";
import { Button } from "@/components/ui/button";

export function NewAnswerChip({ onClick }: { onClick: () => void }) {
  return (
    <Button
      variant="secondary"
      size="sm"
      className="co-newchip"
      iconEnd={<ArrowDown aria-hidden="true" />}
      onClick={onClick}
      data-testid="coach-new-answer"
    >
      New answer
    </Button>
  );
}
