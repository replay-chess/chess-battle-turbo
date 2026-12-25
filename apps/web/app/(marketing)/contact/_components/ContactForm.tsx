"use client";

// The contact form (phase-11 plan S9, §5.2 S9, §5.3 contact; board V3Contact states `default`, `sending`, `sent`,
// `error`). `ContactFormView` draws one state from props (the dev route reaches every state); `ContactForm` holds the
// data and effects.
//
// - A static page has no TanStack Query and no zod (D2, budget refusals): the request is a plain fetch to
//   `POST /api/contact` and the rules are lib/support/contact-rules.ts (the server validates again).
// - The draft (fields + the Idempotency-Key, a v4 UUID) lives in sessionStorage `rc.draft.contact` on every change; a
//   retry after a network failure or a 5xx sends the same key, so the server never stores the message twice; a
//   definite answer (sent, 4xx) ends that key. "Send Another" clears the draft.
// - 400 `validation_failed` → field errors from `fields`; 429 → the 429 copy; 403 (BotID), 5xx and network → the
//   error banner with every value kept.
// - `?topic=billing|importing|coach|bug|other` preselects the topic; `?ref=` (checkout support link) and the page the
//   visitor came from travel as the message's context.
// - Enter in a single-line field submits (native); Cmd/Ctrl+Enter in the message submits. After "Sent" the focus
//   moves to its heading.
import { useEffect, useRef, useState } from "react";
import { useAuthHint } from "@/components/marketing/AuthHint";
import { MKT_BTN_PRIMARY, MKT_BTN_SECONDARY } from "@/components/marketing/styles";
import { track } from "@/lib/analytics/track";
import {
  CONTACT_FIELD_COPY,
  CONTACT_FORM_LIMITS,
  CONTACT_FORM_TOPICS,
  CONTACT_TOPIC_LABELS,
  contactRefParam,
  isContactTopic,
  validateContactForm,
  type ContactFieldErrors,
  type ContactFormTopic,
} from "@/lib/support/contact-rules";
import { cn } from "@/lib/utils";
import { SUPPORT_INBOX } from "@/lib/support-inbox";

export const CONTACT_DRAFT_KEY = "rc.draft.contact";
export const CONTACT_ERROR_COPY = "Your message didn't send. Check your connection and try again; nothing was lost.";
export const CONTACT_RATE_LIMITED_COPY = `You've sent a few messages already. We'll get back to you; if it's urgent email ${SUPPORT_INBOX}.`;
const REQUEST_TIMEOUT_MS = 15_000;

export type ContactFormState = "default" | "sending" | "sent" | "error" | "rate_limited";

export type ContactFormFields = { name: string; email: string; topic: ContactFormTopic; message: string };

type Draft = ContactFormFields & { key: string };

const EMPTY: ContactFormFields = { name: "", email: "", topic: "billing", message: "" };
/** The board's sample values (dev demo only). */
const DEMO_VALUES: ContactFormFields = { name: "knightowl_88", email: "knightowl88@gmail.com", topic: "billing", message: "My membership still says activating after checkout." };

function newKey(): string {
  return crypto.randomUUID();
}

function readDraft(): Draft | null {
  try {
    const raw = sessionStorage.getItem(CONTACT_DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<Draft>;
    if (typeof d.key !== "string" || !isContactTopic(d.topic ?? "")) return null;
    return {
      name: String(d.name ?? ""),
      email: String(d.email ?? ""),
      topic: d.topic as ContactFormTopic,
      message: String(d.message ?? ""),
      key: d.key,
    };
  } catch {
    return null;
  }
}

function writeDraft(d: Draft | null): void {
  try {
    if (d) sessionStorage.setItem(CONTACT_DRAFT_KEY, JSON.stringify(d));
    else sessionStorage.removeItem(CONTACT_DRAFT_KEY);
  } catch {
    // Storage may be unavailable (private mode): the form still works, the draft is just not kept.
  }
}

/** The page the visitor came from, when it is ours (the message's context; query and hash are dropped). */
function sourcePath(): string {
  try {
    const ref = document.referrer ? new URL(document.referrer) : null;
    if (ref && ref.origin === window.location.origin && ref.pathname !== "/contact") return ref.pathname.slice(0, 200);
  } catch {
    // ignore
  }
  return "/contact";
}

// ---------------------------------------------------------------------------
// View

const LABEL = "text-ui font-medium";
const INPUT =
  "h-11 w-full rounded-none border border-cb-border-strong bg-cb-surface px-3 text-[0.9375rem] text-cb-text outline-offset-[-1px] focus:outline-2 focus:outline-cb-text aria-[invalid=true]:border-cb-bad aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--cb-bad)] disabled:bg-cb-fill disabled:text-cb-text-soft";

function FieldError({ id, text }: { id: string; text?: string }) {
  if (!text) return null;
  return (
    <span id={id} className="flex items-start gap-1.5 text-ui leading-[1.4] text-cb-bad">
      {text}
    </span>
  );
}

export type ContactFormViewProps = {
  state: ContactFormState;
  values: ContactFormFields;
  errors: ContactFieldErrors;
  reference: string | null;
  onChange?: (patch: Partial<ContactFormFields>) => void;
  onSubmit?: () => void;
  onReset?: () => void;
  /** The honeypot's value (tests fill it through the DOM). */
  honeypotRef?: React.Ref<HTMLInputElement>;
  sentHeadingRef?: React.Ref<HTMLHeadingElement>;
};

export function ContactFormView({ state, values, errors, reference, onChange, onSubmit, onReset, honeypotRef, sentHeadingRef }: ContactFormViewProps) {
  const busy = state === "sending";
  if (state === "sent") {
    return (
      <div role="status" className="flex flex-col gap-3" data-testid="contact-sent">
        <span className="inline-flex items-center gap-1 self-start border border-cb-good/45 px-1.5 py-0.5 font-mono text-2xs font-medium tracking-[0.12em] text-cb-good uppercase">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 6 9 17l-5-5" />
          </svg>
          Sent
        </span>
        <h2 ref={sentHeadingRef} tabIndex={-1} className="m-0 font-serif text-[2rem] leading-[1.05] font-normal break-words outline-none">
          Thanks. We&apos;ll reply to {values.email.trim()}.
        </h2>
        <p className="m-0 text-cb-text-secondary">
          Usually within one working day. Reference <span className="font-mono" data-testid="contact-reference">#{reference}</span>.
        </p>
        <button type="button" onClick={onReset} className={cn(MKT_BTN_SECONDARY, "cursor-pointer self-start")}>
          Send Another
        </button>
      </div>
    );
  }
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.();
      }}
      className="flex flex-col gap-3.5"
      data-testid="contact-form"
      aria-labelledby="contact-form-h"
    >
      <h2 id="contact-form-h" className="m-0 text-lg font-medium">
        Send a message
      </h2>
      {state === "error" || state === "rate_limited" ? (
        <div role="alert" className="flex items-center gap-2.5 border border-cb-border border-l-2 border-l-cb-bad bg-cb-surface px-3.5 py-2.5 text-ui leading-[1.4]" data-testid="contact-error">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none text-cb-bad">
            <path d="M12 9v4M12 17h.01" />
            <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
          </svg>
          <span>{state === "rate_limited" ? CONTACT_RATE_LIMITED_COPY : CONTACT_ERROR_COPY}</span>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="contact-name" className={LABEL}>
            Name
          </label>
          <input
            id="contact-name"
            name="name"
            className={INPUT}
            value={values.name}
            autoComplete="name"
            maxLength={CONTACT_FORM_LIMITS.nameMax}
            disabled={busy}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? "contact-name-err" : undefined}
            onChange={(e) => onChange?.({ name: e.target.value })}
          />
          <FieldError id="contact-name-err" text={errors.name} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="contact-email" className={LABEL}>
            Email
          </label>
          <input
            id="contact-email"
            name="email"
            type="email"
            className={INPUT}
            value={values.email}
            autoComplete="email"
            inputMode="email"
            maxLength={CONTACT_FORM_LIMITS.emailMax}
            disabled={busy}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? "contact-email-err" : undefined}
            onChange={(e) => onChange?.({ email: e.target.value })}
          />
          <FieldError id="contact-email-err" text={errors.email} />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="contact-topic" className={LABEL}>
          Topic
        </label>
        <div className="relative">
          <select
            id="contact-topic"
            name="topic"
            className={cn(INPUT, "cursor-pointer appearance-none pr-9")}
            value={values.topic}
            disabled={busy}
            onChange={(e) => onChange?.({ topic: e.target.value as ContactFormTopic })}
          >
            {CONTACT_FORM_TOPICS.map((t) => (
              <option key={t} value={t}>
                {CONTACT_TOPIC_LABELS[t]}
              </option>
            ))}
          </select>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="pointer-events-none absolute top-3.5 right-3 text-cb-text-soft">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="contact-message" className={LABEL}>
          Message
        </label>
        <textarea
          id="contact-message"
          name="message"
          className={cn(INPUT, "h-auto min-h-[120px] resize-y py-2.5 leading-normal vh700:min-h-[84px]")}
          value={values.message}
          maxLength={CONTACT_FORM_LIMITS.messageMax}
          disabled={busy}
          aria-invalid={errors.message ? true : undefined}
          aria-describedby={errors.message ? "contact-message-err" : undefined}
          onChange={(e) => onChange?.({ message: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onSubmit?.();
            }
          }}
        />
        <FieldError id="contact-message-err" text={errors.message} />
      </div>
      {/* Honeypot (plan S9): off-screen, out of the tab order, hidden from assistive tech. */}
      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label htmlFor="contact-website">Website</label>
        <input ref={honeypotRef} id="contact-website" name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>
      <button type="submit" disabled={busy} className={cn(MKT_BTN_PRIMARY, "min-h-12 w-full cursor-pointer disabled:cursor-not-allowed disabled:bg-cb-accent/35")} data-testid="contact-submit">
        {busy ? <span className="inline-block size-3.5 flex-none animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none" aria-hidden="true" /> : null}
        {busy ? "Sending…" : "Send Message"}
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Container

type ApiErrorBody = { error?: { code?: string; fields?: Record<string, string>; retryAfterSec?: number } };

export function ContactForm({ demoState }: { demoState?: ContactFormState }) {
  const [values, setValues] = useState<ContactFormFields>(demoState ? DEMO_VALUES : EMPTY);
  const [errors, setErrors] = useState<ContactFieldErrors>({});
  const [state, setState] = useState<ContactFormState>(demoState ?? "default");
  const [reference, setReference] = useState<string | null>(demoState === "sent" ? "RC-20418" : null);
  const keyRef = useRef<string | null>(null);
  const ctxRef = useRef<{ path: string; ref: string | null }>({ path: "/contact", ref: null });
  const honeypotRef = useRef<HTMLInputElement>(null);
  const sentRef = useRef<HTMLHeadingElement>(null);
  const hint = useAuthHint();
  const demo = demoState !== undefined;

  // Restore the draft (or start one) and read ?topic / ?ref once, after hydration.
  useEffect(() => {
    if (demo) return;
    const params = new URLSearchParams(window.location.search);
    const topicParam = params.get("topic");
    ctxRef.current = { path: sourcePath(), ref: contactRefParam(params.get("ref")) };
    const draft = readDraft();
    if (draft) {
      keyRef.current = draft.key;
      setValues({ name: draft.name, email: draft.email, topic: isContactTopic(topicParam) ? topicParam : draft.topic, message: draft.message });
    } else {
      keyRef.current = newKey();
      if (isContactTopic(topicParam)) setValues((v) => ({ ...v, topic: topicParam }));
    }
    track("contact_viewed", { topic_param: isContactTopic(topicParam) ? topicParam : "none" });
  }, [demo]);

  useEffect(() => {
    if (state === "sent") sentRef.current?.focus();
  }, [state]);

  const change = (patch: Partial<ContactFormFields>) => {
    setValues((prev) => {
      const next = { ...prev, ...patch };
      if (!demo) {
        keyRef.current ??= newKey();
        writeDraft({ ...next, key: keyRef.current });
      }
      return next;
    });
    if (state === "error" || state === "rate_limited") setState("default");
    setErrors((prev) => {
      const keys = Object.keys(patch) as (keyof ContactFieldErrors)[];
      if (!keys.some((k) => prev[k])) return prev;
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  };

  const fail = (code: string, next: ContactFormState) => {
    setState(next);
    track("contact_failed", { code });
  };

  const submit = async () => {
    if (state === "sending") return;
    const found = validateContactForm(values);
    setErrors(found);
    if (Object.keys(found).length) {
      document.getElementById(found.name ? "contact-name" : found.email ? "contact-email" : "contact-message")?.focus();
      return;
    }
    if (demo) return;
    keyRef.current ??= newKey();
    const key = keyRef.current;
    writeDraft({ ...values, key });
    setState("sending");
    const website = honeypotRef.current?.value ?? "";
    let res: Response;
    try {
      res = await fetch("/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({
          name: values.name.trim(),
          email: values.email.trim(),
          topic: values.topic,
          message: values.message.trim(),
          ...(website ? { website } : {}),
          context: { path: ctxRef.current.path, ...(ctxRef.current.ref ? { ref: ctxRef.current.ref } : {}) },
        }),
        credentials: "same-origin",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      fail("network", "error");
      return;
    }
    const body = (await res.json().catch(() => null)) as ({ data?: { reference?: string } } & ApiErrorBody) | null;
    if (res.status === 202 && body?.data?.reference) {
      setReference(body.data.reference);
      setState("sent");
      writeDraft(null);
      keyRef.current = null;
      track("contact_submitted", { topic: values.topic, signed_in: hint.signedIn });
      return;
    }
    const code = body?.error?.code ?? `http_${res.status}`;
    if (res.status >= 400 && res.status < 500) {
      // A definite answer: this key is spent (a retry is a new request).
      keyRef.current = newKey();
      writeDraft({ ...values, key: keyRef.current });
    }
    if (res.status === 400 && body?.error?.fields) {
      const f = body.error.fields;
      setErrors({
        ...(f.name ? { name: CONTACT_FIELD_COPY.name } : {}),
        ...(f.email ? { email: CONTACT_FIELD_COPY.email } : {}),
        ...(f.message ? { message: CONTACT_FIELD_COPY.message } : {}),
      });
      setState("default");
      track("contact_failed", { code });
      return;
    }
    fail(code, res.status === 429 ? "rate_limited" : "error");
  };

  const reset = () => {
    writeDraft(null);
    keyRef.current = newKey();
    setValues((v) => ({ ...EMPTY, topic: v.topic }));
    setErrors({});
    setReference(null);
    setState("default");
  };

  return (
    <ContactFormView
      state={state}
      values={values}
      errors={errors}
      reference={reference}
      onChange={change}
      onSubmit={submit}
      onReset={reset}
      honeypotRef={honeypotRef}
      sentHeadingRef={sentRef}
    />
  );
}
