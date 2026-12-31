"use client";
// "Have an invite link?" (phase-12 plan §4.1 `InvitePasteDialog`; `I` opens it): ResponsiveDialog + Field "Paste the
// link or code". Accepts a full URL, a `/t/…/join?c=` link, a short share link or a bare 8-character code; anything
// else is an inline error. Only same-site paths are opened (derive.ts `inviteTarget`). Focus (WCAG 2.4.3; verify-1 UI
// finding 6): the field on open, and back to the control that opened it (the button, or the list for `I`) on close.
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { TOURNAMENT_BUTTONS as B, TOURNAMENT_HEADINGS as H } from "../copy";
import { inviteTarget } from "../derive";

export function InvitePasteDialog({
  open,
  onOpenChange,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The control to focus when the dialog closes (else Radix's default: whatever had focus when it opened). */
  returnFocusTo?: () => HTMLElement | null;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const target = inviteTarget(value);
    if (!target) {
      setError(H.invitePasteError);
      return;
    }
    onOpenChange(false);
    router.push(target);
  };
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={H.invitePaste}
      size="sm"
      data-testid="invite-paste"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        input.current?.focus();
      }}
      onCloseAutoFocus={(e) => {
        const back = returnFocusTo?.();
        if (!back || !back.isConnected) return;
        e.preventDefault();
        back.focus();
      }}
    >
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 14 }} noValidate>
        <Field label={H.invitePasteField} hint={H.invitePasteHint} error={error ?? undefined}>
          <Input
            ref={input}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
            autoComplete="off"
            spellCheck={false}
            inputMode="url"
            invalid={!!error}
            data-testid="invite-paste-input"
          />
        </Field>
        <Button type="submit" block data-testid="invite-paste-open">
          {B.openInvite}
        </Button>
      </form>
    </ResponsiveDialog>
  );
}
