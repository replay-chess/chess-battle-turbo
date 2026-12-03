"use client";

// "Report {name}" (phase-10 plan §4.2 Report row, §7.3 SYS-6, D16): a ResponsiveDialog (560 px dialog / bottom sheet on
// phones) with the reason radio group (Cheating, Abuse, Inappropriate name, Other), a note ≤ 500 and an optional game
// (the viewer's games against this player, from the h2h rows). Goes through P5's `POST /api/reports` (not optimistic; a
// fresh Idempotency-Key per send). A repeat within 24 h answers `duplicate: true` with the same thanks; 429 shows the
// countdown inline. Loaded with next/dynamic when the menu item is chosen.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/field";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { notify } from "@/components/ui/toast";
import { isApiError } from "@/lib/api/errors";
import { COPY } from "./copy";
import { newIdempotencyKey, reportRequest, type ReportInput } from "./data";
import { trackProfile } from "./telemetry";

const REASONS = ["cheating", "abuse", "inappropriate_name", "other"] as const;
type Reason = (typeof REASONS)[number];

export type ReportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  userRef: string;
  games: { gameRef: string; playedAt: string }[];
};

export default function ReportDialog({ open, onOpenChange, name, userRef, games }: ReportDialogProps) {
  const [reason, setReason] = useState<Reason>("cheating");
  const [note, setNote] = useState("");
  const [game, setGame] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setSending(true);
    setError(null);
    const trimmed = note.trim();
    const body: ReportInput =
      game && reason !== "inappropriate_name"
        ? { targetType: "game", targetRef: game, reportedUserRef: userRef, reason, ...(trimmed ? { note: trimmed } : {}) }
        : { targetType: "user", targetRef: userRef, reason, ...(trimmed ? { note: trimmed } : {}) };
    try {
      await reportRequest(body, newIdempotencyKey());
      trackProfile("player_reported", { reason, hasNote: trimmed.length > 0, hasGame: body.targetType === "game" });
      notify.success(COPY.reportThanks);
      onOpenChange(false);
      setNote("");
      setGame("");
    } catch (err) {
      if (isApiError(err) && err.status === 429) setError(`Too many reports. Try again in ${Math.ceil((err.retryAfterSec ?? 60) / 60)} min.`);
      else setError(COPY.reportFailed);
    } finally {
      setSending(false);
    }
  };

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} title={COPY.reportTitle(name)} data-testid="report-dialog">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <fieldset className="flex flex-col gap-1" data-testid="report-reasons">
          <legend className="mb-2 text-label text-cb-text-soft uppercase">{COPY.reportReason}</legend>
          {REASONS.map((r) => (
            <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3 text-body text-cb-text">
              <input type="radio" name="report-reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="size-4 accent-current" />
              {COPY.reportReasons[r]}
            </label>
          ))}
        </fieldset>
        <Field label={COPY.reportNote}>
          <Textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} rows={3} data-testid="report-note" />
        </Field>
        {games.length > 0 && reason !== "inappropriate_name" ? (
          <Field label={COPY.reportGame}>
            <Select value={game} onChange={(e) => setGame(e.target.value)} data-testid="report-game">
              <option value="">{COPY.reportNoGame}</option>
              {games.map((g) => (
                <option key={g.gameRef} value={g.gameRef}>
                  {new Date(g.playedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {error ? (
          <p className="text-ui text-cb-bad" role="alert" data-testid="report-error">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="text" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" loading={sending} data-testid="report-send">
            {COPY.reportSend}
          </Button>
        </div>
      </form>
    </ResponsiveDialog>
  );
}
