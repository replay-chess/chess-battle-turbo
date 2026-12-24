"use client";
// Settings › Account › Email (phase-10 plan §4.12 `verifying_email`, §5.2): [Change] opens an inline "New email
// address" field; [Send code] adds the address in Clerk and mails it a 6-digit code; the `verifying_email` group then
// takes the code ("Your old address keeps working until you confirm.", resend after 45 s, one announcement when the
// resend is ready). Success → toast "Email changed to …" and the row shows the new masked address. The database follows
// from Clerk's `user.updated` webhook. Every Clerk call runs inside `useReverification` (Clerk's step-up dialog when it
// asks). The view is pure (`EmailRowView`) so /dev/ui/account renders it on fixtures.
import { useEffect, useRef, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { useStepUp } from "@/components/auth/StepUp";
import { stepUpOutcomeCopy } from "@/components/auth/step-up-flow";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { notify } from "@/components/ui/toast";
import { SettingRow } from "@/features/settings/SettingsDetail";
import { trackSettings } from "@/features/settings/telemetry";
import {
  confirmEmailChange,
  FlowError,
  resendEmailCode,
  startEmailChange,
  type ClerkUserLike,
  type EmailAddressLike,
} from "./clerk-flows";
import { ACCOUNT_COPY as C } from "./copy";
import { EMAIL_RESEND_SEC, maskAddress } from "./model";

export type EmailPhase = "idle" | "editing" | "verifying";

export interface EmailRowViewProps {
  emailMasked: string;
  phase: EmailPhase;
  newEmail: string;
  code: string;
  error: { field: "email" | "code" | "form"; text: string } | null;
  busy: boolean;
  /** Seconds until [Resend] is allowed (0 = now). */
  resendIn: number;
  disabled?: boolean;
  onStart?: () => void;
  onCancel?: () => void;
  onNewEmail?: (v: string) => void;
  onCode?: (v: string) => void;
  onSend?: () => void;
  onConfirm?: () => void;
  onResend?: () => void;
}

export function EmailRowView(p: EmailRowViewProps) {
  const emailErr = p.error && p.error.field !== "code" ? p.error.text : null;
  const codeErr = p.error && p.error.field === "code" ? p.error.text : null;
  return (
    <>
      <SettingRow id="ac-email" label={C.email} description={p.emailMasked}>
        {p.phase === "idle" ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={p.onStart}
            disabled={p.disabled}
            data-testid="account-email-change"
          >
            {C.change}
          </Button>
        ) : (
          <Button
            variant="text"
            size="sm"
            onClick={p.onCancel}
            disabled={p.busy}
            data-testid="account-email-cancel"
          >
            {C.cancel}
          </Button>
        )}
      </SettingRow>
      {p.phase === "editing" ? (
        <form
          className="ac-inline"
          aria-label={C.newEmailLabel}
          onSubmit={(e) => {
            e.preventDefault();
            p.onSend?.();
          }}
          data-testid="account-email-form"
        >
          <Field label={C.newEmailLabel} error={emailErr}>
            <Input
              type="email"
              autoComplete="email"
              value={p.newEmail}
              onChange={(e) => p.onNewEmail?.(e.target.value)}
              autoFocus
              data-testid="account-email-input"
            />
          </Field>
          <div className="ac-actions">
            <Button
              type="submit"
              size="md"
              loading={p.busy}
              disabled={!p.newEmail.trim()}
              data-testid="account-email-send"
            >
              {C.sendCode}
            </Button>
          </div>
        </form>
      ) : null}
      {p.phase === "verifying" ? (
        <form
          className="ac-inline"
          role="group"
          aria-label="Verify new email"
          onSubmit={(e) => {
            e.preventDefault();
            p.onConfirm?.();
          }}
          data-testid="account-email-verify"
        >
          <p className="m-0 text-ui">
            {C.sentCode} <span className="font-medium">{p.newEmail}</span>.{" "}
            {C.oldKeepsWorking}
          </p>
          {p.error?.field === "form" ? (
            <p className="m-0 text-ui text-cb-bad" role="alert">
              {p.error.text}
            </p>
          ) : null}
          <div className="ac-actions">
            <Field label={C.codeLabel} error={codeErr} className="ac-code">
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                maxLength={6}
                value={p.code}
                onChange={(e) =>
                  p.onCode?.(e.target.value.replace(/\D+/g, "").slice(0, 6))
                }
                className="font-mono tracking-[0.3em]"
                autoFocus
                data-testid="account-email-code"
              />
            </Field>
            <Button
              type="submit"
              loading={p.busy}
              disabled={p.code.length !== 6}
              data-testid="account-email-confirm"
            >
              {C.confirm}
            </Button>
            <Button
              type="button"
              variant="text"
              disabled={p.resendIn > 0 || p.busy}
              onClick={p.onResend}
              data-testid="account-email-resend"
            >
              <span aria-live="off">
                {p.resendIn > 0 ? C.resendIn(p.resendIn) : C.resend}
              </span>
            </Button>
          </div>
          <span className="sr-only" aria-live="polite">
            {p.resendIn === 0 ? C.resendReady : ""}
          </span>
        </form>
      ) : null}
    </>
  );
}

/** The connected row: Clerk's user, the flows of ./clerk-flows.ts inside `useReverification`. */
export function EmailChange({ emailMasked }: { emailMasked: string }) {
  const { isLoaded, user } = useUser();
  const [phase, setPhase] = useState<EmailPhase>("idle");
  const [shown, setShown] = useState(emailMasked);
  const [newEmail, setNewEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<EmailRowViewProps["error"]>(null);
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const address = useRef<EmailAddressLike | null>(null);

  // fix-r17 F1: Clerk's own step-up (`session_reverification_required`) through our "confirm it's you" dialog.
  const [start, startStepUp] = useStepUp(
    (email: string) =>
      startEmailChange(user as unknown as ClerkUserLike, email),
    { action: "change your email" },
  );
  const [resend, resendStepUp] = useStepUp(
    (a: EmailAddressLike) => resendEmailCode(a),
    { action: "change your email" },
  );
  const [confirm, confirmStepUp] = useStepUp(
    (a: EmailAddressLike, c: string) =>
      confirmEmailChange(user as unknown as ClerkUserLike, a, c),
    {
      action: "change your email",
    },
  );

  useEffect(() => {
    if (phase !== "verifying") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase]);

  const fail = (err: unknown) => {
    if (err instanceof FlowError)
      setError({
        field:
          err.field === "code"
            ? "code"
            : err.field === "email"
              ? "email"
              : "form",
        text: err.message,
      });
    else
      setError({
        field: "form",
        text: stepUpOutcomeCopy(err) ?? C.emailGeneric,
      });
    if (err instanceof FlowError && err.field === "code")
      trackSettings("account_email_code_failed", {});
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));
  return (
    <>
      {startStepUp}
      {resendStepUp}
      {confirmStepUp}
      <EmailRowView
        emailMasked={shown}
        phase={phase}
        newEmail={newEmail}
        code={code}
        error={error}
        busy={busy}
        resendIn={resendIn}
        disabled={!isLoaded || !user}
        onStart={() => {
          setPhase("editing");
          setError(null);
          trackSettings("account_email_change_started", {});
        }}
        onCancel={() => {
          setPhase("idle");
          setNewEmail("");
          setCode("");
          setError(null);
          address.current = null;
        }}
        onNewEmail={setNewEmail}
        onCode={setCode}
        onSend={() =>
          void run(async () => {
            address.current = await start(newEmail);
            setResendAt(Date.now() + EMAIL_RESEND_SEC * 1000);
            setNow(Date.now());
            setPhase("verifying");
          })
        }
        onResend={() =>
          void run(async () => {
            if (!address.current) return;
            await resend(address.current);
            setResendAt(Date.now() + EMAIL_RESEND_SEC * 1000);
            setNow(Date.now());
          })
        }
        onConfirm={() =>
          void run(async () => {
            if (!address.current) return;
            const email = await confirm(address.current, code);
            const masked = maskAddress(email);
            setShown(masked);
            setPhase("idle");
            setNewEmail("");
            setCode("");
            address.current = null;
            trackSettings("account_email_changed", {});
            notify.success(C.emailChanged(masked), { id: "account:email" });
          })
        }
      />
    </>
  );
}
