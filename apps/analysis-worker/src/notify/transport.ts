// The email transports (phase-10 plan §7.9 Resend, §7.11 EMAIL_TRANSPORT; build plan rule 6): `resend` sends one
// `POST https://api.resend.com/emails` per message; `dry-run` records the rendered message (subject, headers, a masked
// recipient and a short text excerpt) and never calls out. The dispatcher, P10-WP5's purge confirmation and the export
// emails all send through `emailTransportFor(settings)`. APP_ENV=test refuses `resend` at boot (config/env.ts), so no
// test can reach Resend.
import type { AccountSettings } from "../config/env";
import type { Attributes, MetricKind } from "../obs/telemetry";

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
  /** The template's name (a notification kind, `account_deleted`): the `template` of `email.send`. Never sent out. */
  template?: string;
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

// ── fix-r27 (audit item 7): `email.send{template,outcome,code}` and `email.send_ms{outcome}` ─────────────────────

/** What sends the two series: the worker's `telemetry.metric` (obs/telemetry.ts). */
export type EmailMetricSink = (kind: MetricKind, name: string, value: number, attributes?: Attributes) => void;

export type EmailSendOutcome = "ok" | "error" | "skipped";

/** `template` as an attribute: a short lower-case name, else `other` (never free text). */
export function emailTemplateAttr(template: string | undefined): string {
  const t = (template ?? "").toLowerCase();
  return /^[a-z][a-z0-9_]{0,39}$/.test(t) ? t : "other";
}

/**
 * The outcome of a send and, for an error, a coarse code: `timeout`, `network`, `rate_limited` (429), `http_4xx`,
 * `http_5xx`. `skipped` = the dry-run transport recorded the message and nothing left the worker.
 */
export function emailSendOutcome(result: SendResult): { outcome: EmailSendOutcome; code: string | null } {
  if (result.ok) return { outcome: result.record ? "skipped" : "ok", code: null };
  if (result.status === null) return { outcome: "error", code: /timeout|abort/i.test(result.error) ? "timeout" : "network" };
  if (result.status === 429) return { outcome: "error", code: "rate_limited" };
  return { outcome: "error", code: result.status >= 500 ? "http_5xx" : "http_4xx" };
}

/**
 * Counts every send of `inner` and times the ones that called out. The result is `inner`'s, untouched; a failing sink
 * never fails a send.
 */
export function instrumentEmailTransport(inner: EmailTransport, metric: EmailMetricSink, now: () => number = () => performance.now()): EmailTransport {
  return {
    name: inner.name,
    async send(message) {
      const started = now();
      const result = await inner.send(message);
      try {
        const { outcome, code } = emailSendOutcome(result);
        metric("count", "email.send", 1, { template: emailTemplateAttr(message.template), outcome, ...(code ? { code } : {}) });
        if (outcome !== "skipped") metric("distribution", "email.send_ms", Math.max(0, Math.round(now() - started)), { outcome });
      } catch {
        // Telemetry never fails a send.
      }
      return result;
    },
  };
}

/** The transport the settings name (`EMAIL_TRANSPORT`); one per worker. With `metric`, its sends are counted and timed. */
export function emailTransportFor(settings: AccountSettings, opts: { fetchImpl?: typeof fetch; metric?: EmailMetricSink } = {}): EmailTransport {
  const transport: EmailTransport =
    settings.email.transport === "resend" && settings.email.resendApiKey
      ? new ResendTransport({ apiKey: settings.email.resendApiKey, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) })
      : new DryRunTransport();
  return opts.metric ? instrumentEmailTransport(transport, opts.metric) : transport;
}

/** The From header (EMAIL_FROM, or the documented default for dry-run). */
export function emailFrom(settings: AccountSettings): string {
  return settings.email.from ?? DEFAULT_EMAIL_FROM;
}
