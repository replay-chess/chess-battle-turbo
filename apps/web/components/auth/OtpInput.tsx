"use client";

// Six-box email code (phase-11 plan S13; V3VerifyEmail): a fieldset with the legend "Verification code", boxes
// labelled "Digit n of 6" (`inputmode="numeric"`, the first one `autocomplete="one-time-code"` so the OS can fill the
// code from the email). Typing advances, Backspace on an empty box goes back, ←/→ move between boxes, a pasted or
// autofilled 6-digit string fills every box, Enter submits; `onComplete` fires when the sixth digit arrives.
import { useRef } from "react";
import { AUTH_INPUT_CLASS } from "./PasswordField";

export const OTP_LENGTH = 6;

/** The digits of a pasted or typed string (non-digits dropped), at most six. */
export function otpDigits(text: string): string[] {
  return text.replace(/\D/g, "").slice(0, OTP_LENGTH).split("");
}

export type OtpInputProps = {
  value: string;
  onChange: (value: string) => void;
  onComplete: (code: string) => void;
  onEnter?: () => void;
  invalid?: boolean;
  disabled?: boolean;
  describedBy?: string;
};

export function OtpInput({ value, onChange, onComplete, onEnter, invalid, disabled, describedBy }: OtpInputProps) {
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: OTP_LENGTH }, (_, i) => value[i] ?? "");

  const focusBox = (i: number) => {
    const el = boxes.current[Math.max(0, Math.min(OTP_LENGTH - 1, i))];
    el?.focus();
    el?.select();
  };

  const write = (next: string[], focusAt: number) => {
    const code = next.join("").slice(0, OTP_LENGTH);
    onChange(code);
    if (code.length === OTP_LENGTH && /^\d{6}$/.test(code)) onComplete(code);
    else focusBox(focusAt);
  };

  const onInput = (i: number, raw: string) => {
    const typed = otpDigits(raw);
    if (!typed.length) return;
    if (typed.length >= OTP_LENGTH - i || typed.length > 1) {
      // A paste or the OS autofill: fill from this box on (from the first box for a whole code).
      const start = typed.length === OTP_LENGTH ? 0 : i;
      const next = [...digits];
      typed.forEach((d, k) => {
        if (start + k < OTP_LENGTH) next[start + k] = d;
      });
      write(next, Math.min(OTP_LENGTH - 1, start + typed.length));
      return;
    }
    const next = [...digits];
    next[i] = typed[0]!;
    // Keep the boxes contiguous: a digit typed past a gap lands in the first empty box.
    const compact = next.join("").split("");
    write(compact, Math.min(OTP_LENGTH - 1, i + 1));
  };

  const onKeyDown = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace") {
      e.preventDefault();
      const next = [...digits];
      if (next[i]) {
        next[i] = "";
        onChange(next.join(""));
        return;
      }
      if (i > 0) {
        next[i - 1] = "";
        onChange(next.join(""));
        focusBox(i - 1);
      }
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      focusBox(i - 1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      focusBox(i + 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      onEnter?.();
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    const pasted = otpDigits(text);
    if (!pasted.length) return;
    e.preventDefault();
    const next = Array.from({ length: OTP_LENGTH }, (_, k) => pasted[k] ?? "");
    write(next, Math.min(OTP_LENGTH - 1, pasted.length));
  };

  return (
    <div className="auth-code" data-testid="otp-boxes">
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => {
            boxes.current[i] = el;
          }}
          className={AUTH_INPUT_CLASS}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete={i === 0 ? "one-time-code" : "off"}
          name={i === 0 ? "code" : undefined}
          maxLength={i === 0 ? OTP_LENGTH : 1}
          aria-label={`Digit ${i + 1} of ${OTP_LENGTH}`}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          disabled={disabled}
          value={d}
          onChange={(e) => onInput(i, e.target.value.replace(d, "") || e.target.value)}
          onKeyDown={(e) => onKeyDown(i, e)}
          onPaste={onPaste}
          onFocus={(e) => e.target.select()}
        />
      ))}
    </div>
  );
}
