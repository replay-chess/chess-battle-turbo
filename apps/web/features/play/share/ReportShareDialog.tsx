"use client";

// The report dialog of `/s/<code>` (docs/native/BACKEND-COMPLIANCE.md C14), the shape of the profile's ReportDialog: a
// reason, a note ≤ 500, `POST /api/reports` with a fresh Idempotency-Key per send. A repeat within 24 h answers
// `duplicate: true` with the same thanks; 429 shows when to try again; 404 means the sharer stopped sharing.
import { useState } from "react";
import type { SharedPositionReportBody } from "@repo/contracts/http/reports";
import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/field";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { notify } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { isApiError } from "@/lib/api/errors";
import { REPORT_COPY } from "./copy";

const REASONS = ["abuse", "inappropriate_name", "other"] as const satisfies readonly SharedPositionReportBody["reason"][];

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function errorText(err: unknown): string {
  if (isApiError(err) && err.status === 429) return REPORT_COPY.limited(Math.ceil((err.retryAfterSec ?? 60) / 60));
  if (isApiError(err) && err.status === 404) return REPORT_COPY.gone;
  return REPORT_COPY.failed;
}

export type ReportShareDialogProps = { open: boolean; onOpenChange: (open: boolean) => void; code: string; demo?: boolean };

export default function ReportShareDialog({ open, onOpenChange, code, demo = false }: ReportShareDialogProps) {
  const [reason, setReason] = useState<SharedPositionReportBody["reason"]>("abuse");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setSending(true);
    setError(null);
    const trimmed = note.trim();
    const body: SharedPositionReportBody = { targetType: "shared_position", targetRef: code, reason, ...(trimmed ? { note: trimmed } : {}) };
    try {
      if (!demo) await api("/api/reports", { method: "POST", body, idempotencyKey: newKey() });
      notify.success(REPORT_COPY.thanks);
      onOpenChange(false);
      setNote("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} title={REPORT_COPY.title} data-testid="share-report-dialog">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <fieldset className="flex flex-col gap-1" data-testid="share-report-reasons">
          <legend className="mb-2 text-label text-cb-text-soft uppercase">{REPORT_COPY.reason}</legend>
          {REASONS.map((r) => (
            <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3 text-body text-cb-text">
              <input type="radio" name="share-report-reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="size-4 accent-current" />
              {REPORT_COPY.reasons[r]}
            </label>
          ))}
        </fieldset>
        <Field label={REPORT_COPY.note}>
          <Textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} rows={3} data-testid="share-report-note" />
        </Field>
        {error ? (
          <p className="text-ui text-cb-bad" role="alert" data-testid="share-report-error">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="text" onClick={() => onOpenChange(false)}>
            {REPORT_COPY.cancel}
          </Button>
          <Button type="submit" loading={sending} data-testid="share-report-send">
            {REPORT_COPY.send}
          </Button>
        </div>
      </form>
    </ResponsiveDialog>
  );
}
