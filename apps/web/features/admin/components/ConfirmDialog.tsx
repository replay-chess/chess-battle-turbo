"use client";
// A confirm for destructive admin actions (phase-12 plan §4.9 "ConfirmDialog", §4.11 archive, §4.15 suspend). Wraps the
// kit's AlertDialog (Radix focuses Cancel, the safe action, on open). The action itself runs the mutation; the caller
// wraps it in Clerk's `useReverification` (the server answers 403 `reverification_required` without a fresh step-up,
// Clerk shows its dialog and the call runs once more). The dialog stays open while it runs and closes on success.
import { useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  busyLabel?: string;
  tone?: "danger" | "primary";
  /** Resolves when done (the dialog closes); a rejection keeps it open and shows `error`. */
  onConfirm: () => Promise<void>;
  error?: string | null;
  /** Where focus goes when it closes; by default the element that had focus when it opened (WCAG 2.4.3). */
  returnFocusTo?: () => HTMLElement | null;
};

export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, busyLabel, tone = "danger", onConfirm, error, returnFocusTo }: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  // The control that opened it (a nav link held by the leave guard, a row's menu, a button): focus goes back there on
  // Esc or Cancel instead of falling to <body> (verify-2 UI finding 5).
  const opener = useRef<HTMLElement | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // The caller shows the error (prop) and keeps the dialog open.
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <AlertDialogContent
        title={title}
        description={description}
        data-testid="admin-confirm"
        onOpenAutoFocus={() => {
          const active = document.activeElement;
          opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
        }}
        onCloseAutoFocus={(e) => {
          const back = returnFocusTo?.() ?? opener.current;
          opener.current = null;
          if (!back || !back.isConnected) return;
          e.preventDefault();
          back.focus();
        }}
      >
        {error ? (
          <p role="alert" className="mr-auto text-ui text-cb-bad">
            {error}
          </p>
        ) : null}
        <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
        <Button variant={tone === "danger" ? "danger" : "primary"} loading={busy} loadingLabel={busyLabel ?? confirmLabel} onClick={() => void run()}>
          {confirmLabel}
        </Button>
      </AlertDialogContent>
    </AlertDialog>
  );
}
