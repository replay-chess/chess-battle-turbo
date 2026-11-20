"use client";

// Password field (phase-11 plan S11, S12, S14): a real <input> with `name` and `autocomplete` (password managers and
// passkey autofill), a show/hide toggle (`aria-pressed`, "Show password" / "Hide password"), the hint and the error
// through the UI kit's Field (aria-describedby: hint, then error).
import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Field } from "@/components/ui/field";
import { cn } from "@/lib/utils";

export type PasswordFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  autoComplete: "current-password" | "new-password";
  hint?: string;
  error?: React.ReactNode;
  disabled?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
};

type InjectedProps = { id?: string; "aria-describedby"?: string; "aria-invalid"?: true; "aria-required"?: true };

/** The boards' `.inp` without a height utility: auth.css sizes it (48 / 44 / 40 px). */
export const AUTH_INPUT_CLASS = cn(
  "auth-input w-full min-w-0 rounded-none border border-cb-border-input bg-cb-surface px-3 text-body text-cb-text pointer-coarse:text-base",
  "focus:outline-2 focus:-outline-offset-1 focus:outline-cb-text aria-invalid:border-cb-bad aria-invalid:shadow-[inset_0_0_0_1px_var(--cb-bad)]",
  "disabled:cursor-not-allowed disabled:bg-cb-fill disabled:text-cb-text-secondary",
);

/** A text input for <Field> (it injects id and the ARIA wiring). */
export function AuthInput({ inputRef, className, ...props }: React.ComponentProps<"input"> & { inputRef?: React.Ref<HTMLInputElement> }) {
  return <input ref={inputRef} {...props} className={cn(AUTH_INPUT_CLASS, className)} />;
}

function PasswordInput({
  shown,
  onToggle,
  inputRef,
  disabled,
  ...rest
}: InjectedProps & {
  shown: boolean;
  onToggle: () => void;
  inputRef?: React.Ref<HTMLInputElement>;
  disabled?: boolean;
  value: string;
  name: string;
  autoComplete: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
}) {
  return (
    <div className="relative">
      <input
        ref={inputRef}
        type={shown ? "text" : "password"}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="none"
        {...rest}
        className={cn(AUTH_INPUT_CLASS, "pr-12")}
      />
      <button
        type="button"
        onClick={onToggle}
        aria-label={shown ? "Hide password" : "Show password"}
        aria-pressed={shown}
        aria-controls={rest.id}
        className="auth-pw-toggle absolute top-0 right-0 flex h-full w-12 items-center justify-center text-cb-text-soft hover:text-cb-text"
      >
        {shown ? <EyeOff aria-hidden="true" className="size-[18px]" /> : <Eye aria-hidden="true" className="size-[18px]" />}
      </button>
    </div>
  );
}

export function PasswordField({ id, label, value, onChange, onBlur, autoComplete, hint, error, disabled, inputRef }: PasswordFieldProps) {
  const [shown, setShown] = useState(false);
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <PasswordInput
        name="password"
        value={value}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        disabled={disabled}
        inputRef={inputRef}
        shown={shown}
        onToggle={() => setShown((s) => !s)}
      />
    </Field>
  );
}
