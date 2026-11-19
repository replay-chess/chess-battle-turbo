"use client";

// "Report a wrong answer" (phase-07 plan §4.2.4, flag `coach-feedback`): the ⋯ menu under a verified answer opens a
// small popover with reason chips ("Wrong move", "Wrong evaluation", "Unclear", "Other") and an optional 300-character
// note → CO-7 (optimistic; the host shows the toast "Thanks. We review flagged answers every month"). Loaded lazily by
// CoachAnswerActions.
import { Ellipsis, Flag } from "lucide-react";
import { useRef, useState } from "react";
import type { CoachFeedback } from "@repo/contracts/http/coach";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { IconButton } from "@/components/ui/icon-button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";

export const REPORT_REASONS: readonly { key: NonNullable<CoachFeedback["reason"]>; label: string }[] = [
  { key: "wrong_move", label: "Wrong move" },
  { key: "wrong_eval", label: "Wrong evaluation" },
  { key: "unclear", label: "Unclear" },
  { key: "other", label: "Other" },
];
export const REPORT_NOTE_MAX = 300;
export const REPORT_THANKS = "Thanks. We review flagged answers every month";

export function CoachReportMenu({ onReport }: { onReport: (f: CoachFeedback) => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<NonNullable<CoachFeedback["reason"]> | null>(null);
  const [note, setNote] = useState("");
  // The popover opens once the menu has closed: the menu hands focus back to its trigger on close, which the popover
  // would read as a focus outside and close at once (so it never stayed open and Esc fell through to "Back").
  const openAfterMenu = useRef(false);
  // The popover hangs off an anchor, not a trigger, so Radix has nothing to return focus to on close: it went to
  // <body> (verify-2 UI-6). Closing it (Esc, Cancel, Send) puts focus back on the ⋯ button.
  const moreButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setReason(null);
    setNote("");
  };
  return (
    <Popover open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      {/* Not modal: a modal menu aria-hides the rest of the page while focusable controls stay inside it (axe
          aria-hidden-focus); this one item needs no focus trap. */}
      <Menu modal={false}>
        <PopoverAnchor asChild>
          <MenuTrigger asChild>
            <IconButton ref={moreButton} label="More actions" icon={<Ellipsis />} size="sm" className="co-act" data-testid="coach-more" />
          </MenuTrigger>
        </PopoverAnchor>
        <MenuContent
          onCloseAutoFocus={(e) => {
            if (!openAfterMenu.current) return;
            openAfterMenu.current = false;
            e.preventDefault();
            setOpen(true);
          }}
        >
          <MenuItem icon={<Flag />} onSelect={() => (openAfterMenu.current = true)} data-testid="coach-report">
            Report a wrong answer
          </MenuItem>
        </MenuContent>
      </Menu>
      <PopoverContent
        title="Report a wrong answer"
        width={320}
        data-testid="coach-report-popover"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          moreButton.current?.focus();
        }}
      >
        <div role="group" aria-label="What was wrong" className="flex flex-wrap gap-1.5">
          {REPORT_REASONS.map((r) => (
            <Chip
              key={r.key}
              size="sm"
              pressed={reason === r.key}
              onPressedChange={(on) => setReason(on ? r.key : null)}
              data-testid={`coach-report-${r.key}`}
            >
              {r.label}
            </Chip>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-ui">
          <span className="co-soft">Anything else (optional)</span>
          <textarea
            className="min-h-20 w-full resize-none border border-cb-border-strong bg-cb-bg p-2 text-sm text-cb-text"
            maxLength={REPORT_NOTE_MAX}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            data-testid="coach-report-note"
          />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="text" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={reason === null}
            onClick={() => {
              if (!reason) return;
              const trimmed = note.trim();
              onReport({ rating: "down", reason, ...(trimmed ? { note: trimmed } : {}) });
              close();
            }}
            data-testid="coach-report-send"
          >
            Send report
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
