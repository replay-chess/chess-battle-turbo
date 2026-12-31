// Redaction for everything the production smoke prints or uploads (phase-13 plan §11, release-prod.yml "nothing secret
// or personal lands in a log or an artifact"). The repository is public: the job log and the failure artifact are
// readable by anyone.
//
// Why a redaction pass at all: when an APIRequestContext call throws (refused, reset, timeout, DNS), Playwright appends
// a "Call log:" to the error message that lists every request header, including `x-vercel-protection-bypass` (from
// extraHTTPHeaders) and, on the signed-in probes, the `cookie` header built from the smoke account's storageState.
// GitHub masks the registered bypass secret in the log, but not the decoded cookie values, and never in an artifact.
//
// The rules, in order:
//   1. Everything from a "Call log:" line on is dropped (it is request plumbing, never the assertion that failed).
//   2. Any line that carries a sensitive header (cookie, set-cookie, authorization, x-vercel-*, x-clerk-*, proxy-auth*)
//      is replaced by "[redacted header]".
//   3. Every known secret value (the bypass secret, each cookie value of the storageState file) is replaced by
//      "[redacted]" wherever it still occurs (a URL query, a stack frame, an echoed body).
//   4. Clerk-shaped tokens that are not in the list (a fresh `__session` JWT, a `__clerk_db_jwt`) are caught by shape.
import fs from "node:fs";

type Env = Record<string, string | undefined>;

const SENSITIVE_HEADER =
  /^(?:\s*[-•]?\s*)?(?:cookie|set-cookie|authorization|proxy-authorization|x-vercel-[\w-]+|x-clerk[\w-]*)\s*:/i;
const CALL_LOG = /^\s*Call log:\s*$/i;
/** JWT shape (three base64url parts, the first starting with eyJ). */
const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g;
/** A cookie pair whose name says it is a session or Clerk cookie: `__session=…`, `__client=…`, `__clerk_db_jwt=…`. */
const SESSION_PAIR = /\b(__session|__client(?:_uat)?|__clerk[\w]*|__refresh[\w]*)(=)[^;\s"']+/gi;
/** Shortest value worth redacting by value: shorter strings would redact ordinary words. */
const MIN_SECRET_LENGTH = 8;

export const REDACTED = "[redacted]";

/** The secret values of this run: the bypass secret and every cookie value of the smoke account's storageState. */
export function secretsFromEnv(env: Env = process.env, readFile: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): string[] {
  const out = new Set<string>();
  const add = (v: string | undefined) => {
    if (v && v.length >= MIN_SECRET_LENGTH) out.add(v);
  };
  add(env.VERCEL_AUTOMATION_BYPASS_SECRET);
  const statePath = env.PROD_SMOKE_STORAGE_STATE;
  if (statePath) {
    try {
      const state = JSON.parse(readFile(statePath)) as {
        cookies?: { value?: string }[];
        origins?: { localStorage?: { value?: string }[] }[];
      };
      for (const c of state.cookies ?? []) add(c.value);
      for (const o of state.origins ?? []) for (const item of o.localStorage ?? []) add(item.value);
    } catch {
      // An unreadable state file cannot have been sent either; the shape rules still apply.
    }
  }
  // Longest first, so a value that contains another is replaced whole.
  return [...out].sort((a, b) => b.length - a.length);
}

/** Redacts one block of text (an error message, a stack, a line of test output). */
export function redactText(text: string, secrets: readonly string[]): string {
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (CALL_LOG.test(line)) break;
    kept.push(SENSITIVE_HEADER.test(line) ? "[redacted header]" : line);
  }
  let out = kept.join("\n");
  for (const s of secrets) out = out.split(s).join(REDACTED);
  out = out.replace(JWT, REDACTED).replace(SESSION_PAIR, `$1$2${REDACTED}`);
  return out;
}

/** True when the text still carries something the redaction must have removed (used by the tests and the self-check). */
export function leaks(text: string, secrets: readonly string[]): string | null {
  for (const s of secrets) if (text.includes(s)) return "a secret value";
  for (const line of text.split("\n")) if (SENSITIVE_HEADER.test(line)) return `a header line (${line.trim().split(":")[0]})`;
  if (/Call log:/i.test(text)) return "a Playwright call log";
  if (new RegExp(JWT.source).test(text)) return "a JWT";
  return null;
}
