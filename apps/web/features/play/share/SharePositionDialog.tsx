"use client";

// The Share Position dialog (phase-09 plan §4.8; not designed, built from the kit). Desktop: `Dialog size="sm"`;
// phones and iPad portrait: a bottom `Sheet` (ResponsiveDialog). Body: a 96 px MiniBoard with the title and subtitle,
// "Note (optional)" with a 140-character counter and the hint "Links and contact details are removed.", Create Link.
// After success the body becomes the link field, Copy Link, Share… (the native sheet, where there is one) and "Anyone
// with the link can see this position. You can stop sharing it at any time." Errors inline: 409 `live_game`, 422, the
// daily cap and the burst countdown (§5.6). SP-1 goes through `useCreatePositionShare` (Idempotency-Key per option
// hash in sessionStorage, so a double click or a reload never makes two links). Lazy-loaded by its menus.
import { useEffect, useRef, useState } from "react";
import type { SharePositionCreateInput } from "@repo/contracts/http/position-share";
import { SHARE_NOTE_MAX } from "@repo/contracts/http/play-paths";
import { MiniBoard } from "@/components/board/MiniBoard";
import { RetryCountdown } from "@/components/system/RetryCountdown";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { useCreatePositionShare } from "@/features/play/api/shares";
import { ApiError } from "@/lib/api/errors";
import { DIALOG_COPY } from "./copy";
import { trackShare } from "./telemetry";

export type ShareSource = { sourceGameRef: string; sourcePly: number } | { positionSlug: string } | { fen: string };

export type SharePositionDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  source: ShareSource;
  preview: { fen: string; orientation: "w" | "b"; title: string; subtitle: string | null };
  /** `shared_position_created.from`. */
  from: "review" | "compare" | "practice" | "legend";
};

/** The inline message of an SP-1 error, or null when the countdown row says it (the burst limit). */
export function shareErrorText(err: unknown): string | null {
  if (!err) return null;
  if (err instanceof ApiError) {
    const reason = (err.details as { reason?: string } | undefined)?.reason;
    if (err.code === "conflict" && reason === "live_game") return DIALOG_COPY.liveGame;
    if (err.code === "illegal_position") return DIALOG_COPY.illegal;
    if (err.code === "rate_limited") return reason === "share_daily_limit" ? DIALOG_COPY.dailyCap : null;
  }
  return DIALOG_COPY.failed;
}

/** The link as people read it (no scheme). */
function shown(url: string): string {
  return url.replace(/^https?:\/\//, "");
}

export default function SharePositionDialog({ open, onOpenChange, source, preview, from }: SharePositionDialogProps) {
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const create = useCreatePositionShare();
  const link = create.data?.url ?? null;
  const err = create.error;
  const burst = err instanceof ApiError && err.code === "rate_limited" && shareErrorText(err) === null ? err : null;
  const message = shareErrorText(err);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  // The link replaces the form (and the focused Create Link button): focus moves to Copy Link (verify-2 UI #7).
  const copyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (link) copyRef.current?.focus();
  }, [link]);

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setNote("");
      setCopied(false);
      create.reset();
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (create.isPending) return;
    const trimmed = note.trim();
    const body: SharePositionCreateInput = { ...source, ...(trimmed ? { note: trimmed } : {}) };
    create.mutate(body, { onSuccess: () => trackShare("shared_position_created", { from, has_note: trimmed.length > 0 }) });
  };

  const copy = () => {
    if (!link) return;
    navigator.clipboard.writeText(link).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  const shareNative = () => {
    if (!link || !canShare) return;
    navigator.share({ title: preview.title, url: link }).catch(() => undefined);
  };

  return (
    <ResponsiveDialog open={open} onOpenChange={close} title={DIALOG_COPY.title} size="sm" sheetHeight="auto" data-testid="share-position-dialog">
      <div className="flex flex-col gap-4" data-state={link ? "created" : create.isPending ? "creating" : "idle"}>
        <div className="flex items-center gap-3">
          <MiniBoard fen={preview.fen} orientation={preview.orientation} size={96} label={`${preview.title}. ${preview.subtitle ?? ""}`.trim()} testId="share-dialog-board" />
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium text-cb-text" data-testid="share-dialog-title">
              {preview.title}
            </span>
            {preview.subtitle ? <span className="font-mono text-label text-cb-text-soft">{preview.subtitle}</span> : null}
          </div>
        </div>

        {link ? (
          <>
            <Field label={DIALOG_COPY.linkLabel}>
              <Input readOnly value={shown(link)} onFocus={(e) => e.currentTarget.select()} data-testid="share-dialog-link" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button ref={copyRef} onClick={copy} data-testid="share-dialog-copy">
                {copied ? DIALOG_COPY.copied : DIALOG_COPY.copy}
              </Button>
              {canShare ? (
                <Button variant="secondary" onClick={shareNative} data-testid="share-dialog-native">
                  {DIALOG_COPY.share}
                </Button>
              ) : null}
            </div>
            <p className="m-0 text-ui text-cb-text-soft">{DIALOG_COPY.after}</p>
            <p className="sr-only" role="status" aria-live="polite">
              {copied ? "Link copied to the clipboard." : ""}
            </p>
          </>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <Field label={DIALOG_COPY.noteLabel} hint={`${DIALOG_COPY.noteHint} ${note.length}/${SHARE_NOTE_MAX}`}>
              <Textarea
                value={note}
                maxLength={SHARE_NOTE_MAX}
                rows={3}
                placeholder={DIALOG_COPY.notePlaceholder}
                onChange={(e) => setNote(e.currentTarget.value)}
                data-testid="share-dialog-note"
              />
            </Field>
            {message ? (
              <Banner tone="bad" layout="note" data-testid="share-dialog-error">
                {message}
              </Banner>
            ) : null}
            {burst ? <RetryCountdown error={burst} data-testid="share-dialog-countdown" /> : null}
            <Button type="submit" size="lg" block loading={create.isPending} loadingLabel={DIALOG_COPY.creating} data-testid="share-dialog-create">
              {DIALOG_COPY.create}
            </Button>
          </form>
        )}
      </div>
    </ResponsiveDialog>
  );
}
