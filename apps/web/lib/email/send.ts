// Transactional email through Resend's REST API (phase-11 plan §7.3 A3 step 7, §7.8 Resend, §9.5 budget; interface
// check §1: P4 chose no email, so P11 creates this module). Server-only. No SDK: one `fetch` with an 8 s timeout.
//
// - Plain text only (never HTML): the contact form carries what a stranger typed.
// - The subject loses CR/LF and other control characters (no header injection) and is capped at 200 characters.
// - Configuration: `RESEND_API_KEY`, `EMAIL_FROM` (dev `ReplayChess <onboarding@resend.dev>`, prod
//   `ReplayChess <hello@playchess.tech>`). A missing value is a failure (`not_configured`), never a silent success:
//   the caller stores the row as FAILED and the daily cron retries once the key exists.
// - It never throws: the result says what happened, with a short machine code (stored as `lastError`).

export const RESEND_ENDPOINT = "https://api.resend.com/emails";
export const EMAIL_TIMEOUT_MS = 8000;
export const EMAIL_SUBJECT_MAX = 200;

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
};

export type SendResult = { ok: true; id: string } | { ok: false; code: string };

export type SendDeps = {
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
};

/** One line, no control characters, at most 200 characters. */
export function cleanSubject(subject: string): string {
  // eslint-disable-next-line no-control-regex
  return subject.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, EMAIL_SUBJECT_MAX);
}

/** Plain text with `\n` line ends and no control characters other than newline and tab. */
export function cleanText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

export async function sendEmail(message: EmailMessage, deps: SendDeps = {}): Promise<SendResult> {
  const env = deps.env ?? process.env;
  const key = env.RESEND_API_KEY;
  const from = env.EMAIL_FROM;
  if (!key || !from) return { ok: false, code: "not_configured" };
  const doFetch = deps.fetch ?? fetch;
  try {
    const res = await doFetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        from,
        to: [message.to],
        subject: cleanSubject(message.subject),
        text: cleanText(message.text),
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
      }),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, code: `http_${res.status}` };
    const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
    const id = typeof body?.id === "string" ? body.id.slice(0, 64) : "";
    return id ? { ok: true, id } : { ok: false, code: "no_id" };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return { ok: false, code: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network" };
  }
}
