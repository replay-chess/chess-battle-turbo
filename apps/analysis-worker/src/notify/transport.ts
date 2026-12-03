// The email transports (phase-10 plan §7.9 Resend, §7.11 EMAIL_TRANSPORT; build plan rule 6): `resend` sends one
// `POST https://api.resend.com/emails` per message; `dry-run` records the rendered message (subject, headers, a masked
// recipient and a short text excerpt) and never calls out. The dispatcher, P10-WP5's purge confirmation and the export
// emails all send through `emailTransportFor(settings)`. APP_ENV=test refuses `resend` at boot (config/env.ts), so no
// test can reach Resend.
import type { AccountSettings } from "../config/env";

export const RESEND_URL = "https://api.resend.com/emails";
export const RESEND_TIMEOUT_MS = 8_000;
/** The From of a dry-run message when EMAIL_FROM is not set (the production value of plan §7.10). */
export const DEFAULT_EMAIL_FROM = "ReplayChess <hello@playchess.tech>";

export interface EmailMessage {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  /** Extra headers (`List-Unsubscribe`, `List-Unsubscribe-Post`). */
  headers: Record<string, string>;
  /** Makes a retried send one delivery (Resend `Idempotency-Key`): the notification's ref and medium. */
  idempotencyKey: string;
}

/** What the dry-run transport keeps of a message: no address in clear, no HTML. */
export interface DryRunRecord {
  transport: "dry-run";
  to: string;
  from: string;
  subject: string;
  headers: Record<string, string>;
  /** The first 280 characters of the text part. */
  text: string;
  htmlBytes: number;
  textBytes: number;
}

export type SendResult =
  | { ok: true; id: string | null; record: DryRunRecord | null }
  | { ok: false; retryable: boolean; status: number | null; error: string };

export interface EmailTransport {
  readonly name: "resend" | "dry-run";
  send(message: EmailMessage): Promise<SendResult>;
}

/** `ab***@example.com`: what logs and dry-run records show of an address. */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf("@");
  if (at < 1) return "***";
  const local = address.slice(0, at);
  return `${local.slice(0, Math.min(2, local.length))}***${address.slice(at)}`;
}

export function dryRunRecord(m: EmailMessage): DryRunRecord {
  return {
    transport: "dry-run",
    to: maskEmail(m.to),
    from: m.from,
    subject: m.subject,
    headers: { ...m.headers },
    text: m.text.slice(0, 280),
    htmlBytes: Buffer.byteLength(m.html, "utf8"),
    textBytes: Buffer.byteLength(m.text, "utf8"),
  };
}

/** Records every message in `sent` (newest last) and answers success; never touches the network. */
export class DryRunTransport implements EmailTransport {
  readonly name = "dry-run" as const;
  readonly sent: DryRunRecord[] = [];
  /** A test can make the next sends fail (`retryable` true = a 5xx, false = a 4xx). */
  failNext: { count: number; retryable: boolean } | null = null;

  async send(message: EmailMessage): Promise<SendResult> {
    if (this.failNext && this.failNext.count > 0) {
      this.failNext.count -= 1;
      return { ok: false, retryable: this.failNext.retryable, status: this.failNext.retryable ? 503 : 422, error: "dry_run_fault" };
    }
    const record = dryRunRecord(message);
    this.sent.push(record);
    return { ok: true, id: null, record };
  }
}

export interface ResendOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Resend's `POST /emails` (no SDK). 429 and 5xx are retryable; any other 4xx is not (a bad address, a bad key). */
export class ResendTransport implements EmailTransport {
  readonly name = "resend" as const;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: ResendOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async send(m: EmailMessage): Promise<SendResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(RESEND_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.opts.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": m.idempotencyKey,
        },
        body: JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, html: m.html, text: m.text, headers: m.headers }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? RESEND_TIMEOUT_MS),
      });
    } catch (error) {
      return { ok: false, retryable: true, status: null, error: error instanceof Error ? error.name : "network" };
    }
    const body = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown } | null;
    if (res.ok) return { ok: true, id: typeof body?.id === "string" ? body.id : null, record: null };
    const retryable = res.status === 429 || res.status >= 500;
    return { ok: false, retryable, status: res.status, error: typeof body?.name === "string" ? body.name.slice(0, 60) : `http_${res.status}` };
  }
}

/** The transport the settings name (`EMAIL_TRANSPORT`); one per worker. */
export function emailTransportFor(settings: AccountSettings, opts: { fetchImpl?: typeof fetch } = {}): EmailTransport {
  if (settings.email.transport === "resend" && settings.email.resendApiKey) {
    return new ResendTransport({ apiKey: settings.email.resendApiKey, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });
  }
  return new DryRunTransport();
}

/** The From header (EMAIL_FROM, or the documented default for dry-run). */
export function emailFrom(settings: AccountSettings): string {
  return settings.email.from ?? DEFAULT_EMAIL_FROM;
}
