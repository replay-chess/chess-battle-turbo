// Non-canonical hosts say noindex (phase-13 plan §7.1 R5; owner P13-G). In production, any host other than the public
// host (fix-r22 A: the host of NEXT_PUBLIC_SITE_URL, lib/public-origin.ts; www.playchess.tech in production, as written) answers
// with `X-Robots-Tag: noindex, nofollow`: every generated *.vercel.app URL and any other alias. It used to be a fixed
// list, which said noindex on every response while production was briefly on another host (2026-12-25). Outside
// production every response already carries it (lib/auth/route-classes/rules.ts noindexFor), so this only adds the
// production case. middleware.ts finish() applies it on a LAUNCH_EDGE build.
import { noindexFor } from "@/lib/auth/route-classes/rules";
import { publicHost } from "@/lib/public-origin";
import { bareHost, requestHostsOf } from "./prelaunch-gate";

type Env = Readonly<Record<string, string | undefined>>;

/** The canonical host of this deployment (the host of NEXT_PUBLIC_SITE_URL). */
export function canonicalHost(env: Env = {}): string {
  return publicHost(env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_SITE_URL);
}

export function isCanonicalHost(host: string | null | undefined, env: Env = {}): boolean {
  return bareHost(host) === canonicalHost(env);
}

/**
 * The host a request was made to, for the noindex rule: the platform's forwarded host first, then Host. (The pre-launch
 * gate reads every host the request names instead, lib/launch/prelaunch-gate.ts requestHostsOf, so a forged header
 * can only add the gate. Noindex keeps the platform's view: requiring every header to agree could noindex www if the
 * platform ever passed an internal Host, and the lane's own answers carry noindex from the gate anyway.)
 */
export function requestHostOf(headers: Pick<Headers, "get">): string {
  return bareHost(headers.get("x-forwarded-host")?.split(",")[0] ?? headers.get("host"));
}

/** Whether the response needs the extra noindex header: production, on a host that is not canonical. */
export function nonCanonicalNoindex(host: string | null | undefined, env: Env): boolean {
  return !noindexFor(env) && !isCanonicalHost(host, env);
}

export { requestHostsOf };
