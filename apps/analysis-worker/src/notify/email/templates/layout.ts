// The shared email layout (phase-10 plan §7.9: plain HTML + text, no React Email). Every link is absolute to
// WEB_APP_URL. Bulk emails carry an unsubscribe line (and the List-Unsubscribe headers, ../../email.ts); transactional
// ones carry only the link to notification settings. No email address appears in the body: the greeting uses the
// member's first name at most.
export interface LayoutInput {
  /** WEB_APP_URL without a trailing slash. */
  base: string;
  /** "Hi Martin," — or "Hi," without a name. */
  firstName: string | null;
  /** The preheader (inbox preview line). */
  preview: string;
  heading: string;
  paragraphs: readonly string[];
  /** The one call to action. */
  action: { label: string; path: string } | null;
  /** Small print under the action (a note, a date). */
  note?: string | null;
  /** The page link of a bulk email's one-click unsubscribe (`/email/unsubscribe?t=…`), absolute. */
  unsubscribeUrl: string | null;
  /** The footer's link to notification settings (default true; false once the account is gone). */
  settingsLink?: boolean;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** An absolute link to a same-origin path (`/train` → `https://…/train`). */
export function absolute(base: string, path: string): string {
  if (!/^\/(?!\/)/.test(path)) throw new Error(`email link must be a same-origin path: ${path}`);
  return `${base.replace(/\/+$/, "")}${path}`;
}

export const SETTINGS_PATH = "/settings/notifications";

export function firstNameOf(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  // Never an address-like token (a member whose name is their email).
  if (!first || first.includes("@") || first.length > 40) return null;
  return first;
}

export function layout(input: LayoutInput): { html: string; text: string } {
  const greet = input.firstName ? `Hi ${input.firstName},` : "Hi,";
  const settings = absolute(input.base, SETTINGS_PATH);
  const showSettings = input.settingsLink !== false;
  const action = input.action ? { label: input.action.label, href: absolute(input.base, input.action.path) } : null;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(input.heading)}</title></head>
<body style="margin:0;padding:0;background:#f4f1ea;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d1b16">
<span style="display:none;max-height:0;overflow:hidden">${escapeHtml(input.preview)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px">
<tr><td style="padding:24px 28px 8px;font-size:14px;font-weight:700;letter-spacing:.04em">ReplayChess</td></tr>
<tr><td style="padding:8px 28px 0"><h1 style="margin:0 0 12px;font-size:22px;line-height:1.3">${escapeHtml(input.heading)}</h1>
<p style="margin:0 0 12px;font-size:16px;line-height:1.5">${escapeHtml(greet)}</p>
${input.paragraphs.map((p) => `<p style="margin:0 0 12px;font-size:16px;line-height:1.5">${escapeHtml(p)}</p>`).join("\n")}
${
  action
    ? `<p style="margin:20px 0"><a href="${escapeHtml(action.href)}" style="display:inline-block;background:#1d1b16;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">${escapeHtml(action.label)}</a></p>`
    : ""
}
${input.note ? `<p style="margin:0 0 12px;font-size:13px;color:#6b665c">${escapeHtml(input.note)}</p>` : ""}
</td></tr>
<tr><td style="padding:16px 28px 24px;font-size:12px;line-height:1.5;color:#6b665c;border-top:1px solid #ece7dc">
${[
  ...(showSettings ? [`<a href="${escapeHtml(settings)}" style="color:#6b665c">Notification settings</a>`] : []),
  ...(input.unsubscribeUrl ? [`<a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#6b665c">Unsubscribe from these emails</a>`] : []),
  ...(showSettings || input.unsubscribeUrl ? [] : ["ReplayChess"]),
].join(" · ")}
</td></tr></table></td></tr></table></body></html>`;
  const text = [
    "ReplayChess",
    "",
    input.heading,
    "",
    greet,
    "",
    ...input.paragraphs.flatMap((p) => [p, ""]),
    ...(action ? [`${action.label}: ${action.href}`, ""] : []),
    ...(input.note ? [input.note, ""] : []),
    ...(showSettings ? [`Notification settings: ${settings}`] : []),
    ...(input.unsubscribeUrl ? [`Unsubscribe from these emails: ${input.unsubscribeUrl}`] : []),
  ].join("\n");
  return { html, text };
}
