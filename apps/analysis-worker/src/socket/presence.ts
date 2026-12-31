// The socket's `POST /internal/presence` from the worker (kid `wk`; phase-10 plan §8.11 REVIEW_READY "no live socket at
// completion"; FIX-1 verify-1 M7). The notification drain asks it once per batch for the members of its REVIEW_READY
// rows: a member with a live socket sees the review land on the site, so the push or email is skipped. Fails open:
// an unreachable socket (restarting, or none in this environment) counts everyone as offline, so they are notified.
import { randomUUID } from "node:crypto";
import { signInternal, type KeyRing } from "@repo/contracts/internal/auth";
import { PresenceAnswer, PRESENCE_QUERY_MAX } from "@repo/contracts/socket/internal";

export const PRESENCE_PATH = "/internal/presence";
const PRESENCE_TIMEOUT_MS = 1_000;

export function socketPresence(opts: { baseUrl: string; keys: KeyRing; nowMs: () => number; fetchImpl?: typeof fetch }) {
  const doFetch = opts.fetchImpl ?? fetch;
  return async function online(userRefs: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    const refs = [...new Set(userRefs)];
    for (let i = 0; i < refs.length; i += PRESENCE_QUERY_MAX) {
      const body = JSON.stringify({ v: 1, userRefs: refs.slice(i, i + PRESENCE_QUERY_MAX), nonce: randomUUID() });
      try {
        const res = await doFetch(`${opts.baseUrl}${PRESENCE_PATH}`, {
          method: "POST",
          headers: { ...signInternal({ keys: opts.keys, method: "POST", path: PRESENCE_PATH, body, nowMs: opts.nowMs() }), "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(PRESENCE_TIMEOUT_MS),
        });
        if (!res.ok) {
          await res.arrayBuffer().catch(() => undefined);
          continue;
        }
        const parsed = PresenceAnswer.safeParse(await res.json());
        if (parsed.success) for (const r of parsed.data.online) out.add(r);
      } catch {
        // offline for everyone in this chunk: they are notified
      }
    }
    return out;
  };
}
