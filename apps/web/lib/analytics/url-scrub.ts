// Query strings never carry a secret into PostHog (fix-r29). A payment return lands on
// `/onboarding/activating?checkout=success&plan=…&checkout_id=…&customer_session_token=polar_cst_…`; posthog-js copied
// that URL into `$current_url`, `$session_entry_url` and the person's `$initial_current_url`. The named redactions of
// ./share-redaction.ts only know the parameters somebody listed, so a new provider parameter leaked until it was added.
//
// This is the ALLOW-LIST: in every string of a PostHog event (properties, `$set`, `$set_once`), each `?query` keeps
// only the parameters named in ALLOWED_QUERY_PARAMS (and `utm_*`), and only when the value is a short plain word; every
// other parameter is removed, name and value. A `#fragment` that carries `name=value` pairs is removed too. What is
// kept is what the app's own analytics and dashboards read: campaign tags, the tab / plan / source / step of a page.
// The deny-list in ./share-redaction.ts (`redactSecretParams`) still runs first, for Sentry and for strings this
// module does not see as a query.
// Pure and dependency-free: it ships with the PostHog boot.
import { posthogRedactShareCodes } from "./share-redaction";

/** Query parameters that may stay in a URL sent to PostHog (exact names, lower case). `utm_*` is allowed as well. */
export const ALLOWED_QUERY_PARAMS: ReadonlySet<string> = new Set([
  // Where the visitor came from and what they were offered.
  "source",
  "from",
  "ref",
  "plan",
  "tc",
  "pos",
  // Which state of a page was shown.
  "tab",
  "view",
  "step",
  "modal",
  "type",
  "kind",
  "topic",
  "page",
  "m",
  "v",
  "orient",
  // Outcome flags of a return (never the provider's ids).
  "checkout",
  "payment",
  "portal",
  "status",
  "reason",
  "cancelled",
  "retry",
  // The deployment id on a script URL (not a secret; Sentry and PostHog only see it in asset URLs).
  "dpl",
]);

/** A kept value: a short plain word (letters, digits and `_ . - + ~ : ,`), after decoding. Anything else is dropped. */
const SAFE_VALUE = /^[\w.\-+~:,]{0,64}$/;
/** A value that is itself named like a credential is dropped even under an allowed name. */
const SECRET_LOOKING = /^(?:polar_|sk_|pk_|phc_|phx_|whsec_|eyJ)|token|secret/i;

function allowedPair(pair: string): boolean {
  const eq = pair.indexOf("=");
  const rawName = eq === -1 ? pair : pair.slice(0, eq);
  const rawValue = eq === -1 ? "" : pair.slice(eq + 1);
  let name: string;
  let value: string;
  try {
    name = decodeURIComponent(rawName.replace(/\+/g, " ")).toLowerCase();
    value = decodeURIComponent(rawValue.replace(/\+/g, " "));
  } catch {
    return false;
  }
  if (!(ALLOWED_QUERY_PARAMS.has(name) || /^utm_[a-z]{1,16}$/.test(name))) return false;
  return SAFE_VALUE.test(value) && !SECRET_LOOKING.test(value);
}

/** `a=1&token=x&tab=2` → `a`-less `tab=2`: the allowed pairs of a raw query string, in order, as they were written. */
export function allowedQuery(query: string): string {
  return query
    .split("&")
    .filter((pair) => pair !== "" && allowedPair(pair))
    .join("&");
}

/**
 * A `?query` (up to a `#`, whitespace, a quote or an angle bracket), with an optional `#fragment` after it. Square
 * brackets stay inside it: the named redactions that ran before write `name=[redacted]`.
 */
const QUERY = /\?([^\s"'<>#]*)(#[^\s"'<>]*)?/g;
/** A `#fragment` with no query before it that carries `name=value` (an OAuth implicit return, `#access_token=…`). */
const PAIR_FRAGMENT = /#[^\s"'<>]*=[^\s"'<>]*/g;

/**
 * Removes every query parameter that is not allow-listed from each `?query` inside `value`; a string without `?` or
 * `#` is returned unchanged. `/a?x=1` → `/a`; `/a?tab=2&code=9#top` → `/a?tab=2#top`.
 */
export function scrubUrlQuery(value: string): string {
  if (!value.includes("?") && !value.includes("#")) return value;
  let out = value;
  if (out.includes("?")) {
    out = out.replace(QUERY, (_m, query: string, hash: string | undefined) => {
      const kept = allowedQuery(query);
      const fragment = hash && !hash.includes("=") ? hash : "";
      return `${kept ? `?${kept}` : ""}${fragment}`;
    });
  }
  if (out.includes("#") && out.includes("=")) out = out.replace(PAIR_FRAGMENT, "");
  return out;
}

const MAX_DEPTH = 10;

/** `scrubUrlQuery` on every string inside `value` (plain objects and arrays in place). */
export function scrubUrlQueryDeep<T>(value: T, depth = 0): T {
  if (typeof value === "string") return scrubUrlQuery(value) as T;
  if (value === null || typeof value !== "object" || depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = scrubUrlQueryDeep(value[i], depth + 1);
    return value;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) obj[key] = scrubUrlQueryDeep(obj[key], depth + 1);
  return value;
}

/**
 * PostHog `before_send` (both boots): the named redactions (share codes, usernames, secret parameters), then the
 * query allow-list, on the event's properties, `$set` and `$set_once`: `$current_url`, `$referrer`,
 * `$session_entry_url`, `$initial_current_url`, `$initial_referrer` and any app property that holds a URL.
 */
export function posthogScrubEvent<E extends { properties?: unknown; $set?: unknown; $set_once?: unknown } | null>(event: E): E {
  if (!event) return event;
  posthogRedactShareCodes(event);
  scrubUrlQueryDeep(event.properties);
  scrubUrlQueryDeep(event.$set);
  scrubUrlQueryDeep(event.$set_once);
  return event;
}
