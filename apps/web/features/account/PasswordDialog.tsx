"use client";
// Settings › Account › Password (phase-10 plan §4.12, §5.2): [Change password] → current + new + repeat; a member who
// signs in with Google only gets [Set a password] (no current field). Clerk `user.updatePassword(…,
// signOutOfOtherSessions: true)` inside `useReverification`. Loaded with next/dynamic by the Account page (only when
// opened), so the dialog never weighs on the page's first load.
import { useState } from "react";
import { useUser } from "@clerk/nextjs";
import { useStepUp } from "@/components/auth/StepUp";
import { stepUpOutcomeCopy } from "@/components/auth/step-up-flow";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { notify } from "@/components/ui/toast";
import { trackSettings } from "@/features/settings/telemetry";
import {
  FlowError,
  savePassword,
  type ClerkUserLike,
  type PasswordInput,
} from "./clerk-flows";
import { ACCOUNT_COPY as C } from "./copy";

export default function PasswordDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { user } = useUser();
  const hasPassword = !!user?.passwordEnabled;
  const [input, setInput] = useState<PasswordInput>({
    current: "",
    next: "",
    repeat: "",
  });
  const [error, setError] = useState<FlowError | null>(null);
  const [busy, setBusy] = useState(false);
  // fix-r17 F1: Clerk's own step-up (`session_reverification_required`) through our "confirm it's you" dialog.
  const [save, stepUpDialog] = useStepUp(
    (i: PasswordInput) => savePassword(user as unknown as ClerkUserLike, i),
    { action: "change your password" },
  );

  const close = (next: boolean) => {
    if (busy) return;
    if (!next) {
      setInput({ current: "", next: "", repeat: "" });
      setError(null);
    }
    onOpenChange(next);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await save(input);
      trackSettings("account_password_changed", { wasSet: hasPassword });
      notify.success(C.pwdSaved, { id: "account:password" });
      setBusy(false);
      close(false);
    } catch (err) {
      setBusy(false);
      if (err instanceof FlowError) setError(err);
      else
        setError(new FlowError(stepUpOutcomeCopy(err) ?? C.pwdGeneric, "form"));
    }
  };

  const fieldError = (f: FlowError["field"]) =>
    error && error.field === f ? error.message : null;
  return (
    <>
      {stepUpDialog}
      <ResponsiveDialog
        open={open}
        onOpenChange={close}
        title={hasPassword ? C.pwdTitleChange : C.pwdTitleSet}
        size="sm"
        data-testid="account-password-dialog"
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {hasPassword ? (
            <Field label={C.pwdCurrent} error={fieldError("current")}>
              <Input
                type="password"
                autoComplete="current-password"
                value={input.current}
                onChange={(e) =>
                  setInput({ ...input, current: e.target.value })
                }
              />
            </Field>
          ) : null}
          <Field label={C.pwdNew} hint={C.pwdHint} error={fieldError("new")}>
            <Input
              type="password"
              autoComplete="new-password"
              value={input.next}
              onChange={(e) => setInput({ ...input, next: e.target.value })}
            />
          </Field>
          <Field label={C.pwdConfirm}>
            <Input
              type="password"
              autoComplete="new-password"
              value={input.repeat}
              onChange={(e) => setInput({ ...input, repeat: e.target.value })}
            />
          </Field>
          {error?.field === "form" ? (
            <p className="m-0 text-ui text-cb-bad" role="alert">
              {error.message}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => close(false)}
              disabled={busy}
            >
              {C.cancel}
            </Button>
            <Button type="submit" loading={busy}>
              {C.pwdSave}
            </Button>
          </div>
        </form>
      </ResponsiveDialog>
    </>
  );
}
