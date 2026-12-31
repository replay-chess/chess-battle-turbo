// P19 · Chess.com terms (plan §8.1 P19; P4 OD-2, D4-26; interface check N37). Until the owner's legal review of the
// Chess.com User Agreement is recorded (tick P19.chesscom-review), images.chesscomfiles.com must be absent from
// next.config.js `images.remotePatterns` and from any CSP `img-src` (the launch CSP in config/build/csp.mjs allows exactly
// the remotePatterns hosts, so it follows; a literal in that module counts on its own), and provider avatars stay off
// (lib/accounts/avatars.ts PROVIDER_AVATARS_ENABLED = false), so avatars render as initials. Reports only; never edits.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { tickPart } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const CHESSCOM_IMAGE_HOST = "images.chesscomfiles.com";

/** JS/TS source without comments; string and template literals are kept (a "/**" glob inside a string is not a comment). */
export function stripJsComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const start = i++;
      while (i < src.length && src[i] !== c) i += src[i] === "\\" ? 2 : 1;
      out += src.slice(start, ++i);
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Where the host is allowed today (empty = nowhere). */
export function chesscomExposure(webRoot: string): string[] {
  const out: string[] = [];
  const cfg = path.join(webRoot, "next.config.js");
  if (existsSync(cfg) && stripJsComments(readFileSync(cfg, "utf8")).includes(CHESSCOM_IMAGE_HOST)) out.push("next.config.js images.remotePatterns");
  for (const f of ["middleware.ts", "next.config.js"]) {
    const p = path.join(webRoot, f);
    if (!existsSync(p)) continue;
    const src = stripJsComments(readFileSync(p, "utf8"));
    if (/img-src[^"'`]*images\.chesscomfiles\.com/.test(src)) out.push(`${f} CSP img-src`);
  }
  // The launch CSP (P13-D31) takes its img-src hosts from remotePatterns; a host written into the module itself is an
  // exposure of its own (verify-1 re-run N3).
  const csp = path.join(webRoot, "config/build/csp.mjs");
  if (existsSync(csp) && stripJsComments(readFileSync(csp, "utf8")).includes(CHESSCOM_IMAGE_HOST)) out.push("config/build/csp.mjs CSP img-src");
  const av = path.join(webRoot, "lib/accounts/avatars.ts");
  if (existsSync(av) && /PROVIDER_AVATARS_ENABLED\s*=\s*true/.test(readFileSync(av, "utf8"))) out.push("lib/accounts/avatars.ts PROVIDER_AVATARS_ENABLED");
  return out;
}

export default defineCheck({
  id: "P19",
  title: "Chess.com terms: legal review recorded, else images.chesscomfiles.com absent (avatars as initials)",
  kind: "owner",
  ticks: [{ id: "P19.chesscom-review", what: "the owner's legal review of the Chess.com User Agreement is recorded (OD-2)" }],
  async run(ctx) {
    const exposure = chesscomExposure(path.join(ctx.root, "apps/web"));
    const review = tickPart(ctx, "P19.chesscom-review", "legal review of the Chess.com User Agreement recorded (OD-2)");
    const parts: Part[] = [];
    // Absent host = the D4-26 launch state (initials), green whether or not the review is done; exposed = needs the review.
    if (exposure.length === 0) parts.push(pass("avatars", `${CHESSCOM_IMAGE_HOST} absent; provider avatars render as initials (review ${review.status === "pass" ? "recorded" : "not recorded"})`));
    else if (review.status === "pass") parts.push(pass("avatars", `${CHESSCOM_IMAGE_HOST} allowed in ${exposure.join(", ")} after the recorded review`));
    else parts.push(fail("avatars", `${CHESSCOM_IMAGE_HOST} is allowed in ${exposure.join(", ")} while the review (OD-2) is not recorded: remove it, or record the review (${review.detail})`));
    return result(parts);
  },
});
