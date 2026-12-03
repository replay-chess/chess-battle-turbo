// What every email template receives (phase-10 plan §7.9, §12.1 `templates.test`). Built by ../../email.ts from the
// notification row (title, body, url, data) and the member's first name; `base` is WEB_APP_URL.
export interface TemplateInput {
  base: string;
  firstName: string | null;
  /** The page link of a bulk email's unsubscribe, absolute; null for transactional emails. */
  unsubscribeUrl: string | null;
  title: string;
  body: string;
  url: string | null;
  data: Readonly<Record<string, unknown>>;
}

export const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
export const int = (v: unknown, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback);
