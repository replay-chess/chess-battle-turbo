// The page behind the apps' Lichess redirect (docs/native R8, 11-profile-settings-onboarding.md §4.3, B1b). When the
// phone opens https://<site>/native/lichess in the app (a verified link), nobody sees it. When it does not (the link is
// not verified yet, or the browser kept it), the visitor lands here with the authorization code in the URL, and the
// button hands it to the app through the app's own scheme.
//
// Plain HTML from a route handler, not a React page: no root layout, so no Clerk, no analytics and no error reporter
// ever loads on a URL that holds a code. The code is useless without the PKCE verifier, which only the app has. Only
// the parameters an OAuth answer has, in the shape it has them, are copied into the link; nothing else is echoed.
import { createHash } from "node:crypto";

/** The app's custom scheme (RFC 8252 §7.1); the same string is in NATIVE_LICHESS_REDIRECTS. */
export const LICHESS_APP_RETURN = "tech.playchess.app:/lichess";

const SHAPES: readonly (readonly [name: string, shape: RegExp])[] = [
  ["code", /^[\x21-\x7e]{1,512}$/],
  ["state", /^[\x21-\x7e]{1,512}$/],
  ["error", /^[a-z_]{1,64}$/],
];

/** The app link for an OAuth answer, or null when the query holds neither a code nor an error. */
export function lichessAppLink(query: URLSearchParams): string | null {
  const out = new URLSearchParams();
  for (const [name, shape] of SHAPES) {
    const v = query.get(name);
    if (v && shape.test(v)) out.set(name, v);
  }
  if (!out.has("code") && !out.has("error")) return null;
  // `+` for a space is a form rule; neither value can hold one, and everything else is percent-encoded.
  return `${LICHESS_APP_RETURN}?${out.toString()}`;
}

const CSS = `html,body{margin:0;height:100%}
body{display:flex;align-items:center;justify-content:center;background:#faf9f6;color:#1a1a1a;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{box-sizing:border-box;width:100%;max-width:420px;padding:32px 24px;text-align:center}
.mark{margin:0 0 24px;font:22px/1.2 Georgia,"Times New Roman",serif}
h1{margin:0 0 8px;font:400 28px/1.2 Georgia,"Times New Roman",serif}
p{margin:0 0 24px;color:rgba(0,0,0,.65)}
.btn{display:flex;align-items:center;justify-content:center;min-height:48px;background:#3d3229;color:#fff;text-decoration:none;font-weight:500}
.btn:focus-visible{outline:2px solid #1a1a1a;outline-offset:2px}
.note{margin:16px 0 0;font-size:14px}
@media (prefers-color-scheme:dark){body{background:#000;color:#fff}p{color:rgba(255,255,255,.72)}.btn{background:#fff;color:#000}.btn:focus-visible{outline-color:#fff}}`;

const STYLE_HASH = createHash("sha256").update(CSS).digest("base64");

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function lichessReturnHtml(query: URLSearchParams): string {
  const link = lichessAppLink(query);
  const body = link
    ? `<h1>Return to the App</h1>
<p>Lichess has answered. Open ReplayChess to finish linking your account.</p>
<a class="btn" href="${escapeHtml(link)}">Open ReplayChess</a>
<p class="note">Nothing happens? Go back to the app and start the link again.</p>`
    : `<h1>Start in the App</h1>
<p>This page finishes linking a Lichess account to the ReplayChess app. Open the app, go to Settings · Connected accounts and choose Lichess.</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>Return to ReplayChess</title>
<style>${CSS}</style>
</head>
<body>
<main>
<p class="mark">ReplayChess</p>
${body}
</main>
</body>
</html>
`;
}

/** No script, no request to anything, never framed, never stored. X-Robots-Tag and Referrer-Policy: next.config.js. */
export const LICHESS_RETURN_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
};
