"use client";

// "Let the Coach Use AI?" (docs/native R16, docs/native/BACKEND-COMPLIANCE.md C5): shown when the server holds a
// question back with 403 `ai_permission_required`, which the website gets only with COACH_AI_PERMISSION=everyone. It
// says what is sent and to whom before anything is sent. "Allow" sends the question that was held; "Not Now" stores a
// no, and the next question asks again. Closing it stores nothing. Loaded with next/dynamic by CoachScreen.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { AI_PROVIDER } from "@/lib/coach/ai-provider";
import type { AiPermissionAnswer } from "./ai-permission";

export type AiPermissionDialogProps = {
  open: boolean;
  onClose: () => void;
  /** Saves the answer; a rejection keeps the dialog open with the error. */
  onAnswer: (answer: AiPermissionAnswer) => Promise<void>;
};

export default function AiPermissionDialog({ open, onClose, onAnswer }: AiPermissionDialogProps) {
  const [sending, setSending] = useState<AiPermissionAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const answer = (a: AiPermissionAnswer) => {
    setSending(a);
    setFailed(false);
    onAnswer(a)
      .catch(() => setFailed(true))
      .finally(() => setSending(null));
  };
  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => (o ? undefined : onClose())} title="Let the Coach Use AI?" data-testid="ai-permission-dialog">
      <div className="flex flex-col gap-3 text-body text-cb-text-secondary">
        <p className="m-0">
          An AI model writes the coach’s answers. We send your question, the moves and engine results of the game, and the range your rating is in to{" "}
          {AI_PROVIDER.name}, which passes them to the company that runs the model.
        </p>
        <p className="m-0">Your name, username and email address are not sent. Everything except the coach works without this.</p>
        <p className="m-0">
          <a href={AI_PROVIDER.privacyHref} target="_blank" rel="noopener noreferrer" className="text-cb-text underline underline-offset-3">
            What we send and to whom
          </a>
        </p>
        {failed ? (
          <p className="m-0 text-ui text-cb-bad" role="alert" data-testid="ai-permission-error">
            Couldn’t save your answer. Try again.
          </p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="text" loading={sending === "declined"} disabled={sending !== null} onClick={() => answer("declined")} data-testid="ai-permission-decline">
            Not Now
          </Button>
          <Button type="button" variant="primary" loading={sending === "allowed"} disabled={sending !== null} onClick={() => answer("allowed")} data-testid="ai-permission-allow">
            Allow
          </Button>
        </div>
      </div>
    </ResponsiveDialog>
  );
}
