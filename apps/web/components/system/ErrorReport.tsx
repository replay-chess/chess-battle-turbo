"use client";

// The 500 page's report form (phase-11 plan §4 S17 `report_form`; board V3Error500): "What were you doing?
// (optional)", placeholder "I opened my last game review…", at most 2,000 characters, "Send report" and "Cancel" (also
// Esc). A failed send keeps the form and its text with "Couldn't send the report. Try again." (§5.2 S17).
import { useEffect, useId, useRef, useState } from "react";
import { MKT_BTN_PRIMARY, MKT_BTN_TEXT } from "@/components/marketing/styles";
import { REPORT_MESSAGE_MAX } from "@/lib/errors/route-error";
import { cn } from "@/lib/utils";

export const REPORT_FAILED_COPY = "Couldn’t send the report. Try again.";

export function ErrorReport({
  onSend,
  onCancel,
  failed = false,
  sending = false,
}: {
  onSend: (message: string) => void;
  onCancel: () => void;
  failed?: boolean;
  sending?: boolean;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);

  return (
    <form
      className="flex w-full max-w-[420px] flex-col gap-1.5 text-left"
      data-testid="error-report"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sending) onSend(message.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <label htmlFor={`report-${id}`} className="text-[0.8125rem] font-medium text-cb-text">
        What were you doing? (optional)
      </label>
      <textarea
        ref={field}
        id={`report-${id}`}
        rows={3}
        maxLength={REPORT_MESSAGE_MAX}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder="I opened my last game review…"
        aria-describedby={failed ? `report-err-${id}` : undefined}
        data-testid="error-report-message"
        className="min-h-11 w-full resize-y rounded-none border border-cb-border-input bg-cb-surface px-3 py-2.5 text-[0.9375rem] leading-normal text-cb-text placeholder:text-cb-text-soft focus:outline-2 focus:-outline-offset-1 focus:outline-cb-text pointer-coarse:text-base"
      />
      {failed ? (
        <p id={`report-err-${id}`} role="alert" className="m-0 text-[0.8125rem] text-cb-bad">
          {REPORT_FAILED_COPY}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2.5 pt-1">
        <button type="submit" aria-disabled={sending || undefined} className={cn(MKT_BTN_PRIMARY, "aria-disabled:bg-cb-accent/35")} data-testid="error-report-send">
          Send report
        </button>
        <button type="button" onClick={onCancel} className={MKT_BTN_TEXT}>
          Cancel
        </button>
      </div>
    </form>
  );
}
