// Who of these members has a live socket now (phase-10 plan §8.11; FIX-1 verify-1 M7): the socket's signed
// `POST /internal/presence` (kid `web`), answered from its in-memory presence. Used before a CHALLENGE notification: the
// creator watching their link page sees the game start live and needs no push or email. Fails open: when the socket
// cannot answer within PRESENCE_TIMEOUT_MS everyone counts as offline (the notification goes out). Server-only.
import "server-only";
import { randomUUID } from "node:crypto";
import { PresenceAnswer } from "@repo/contracts/socket/internal";
import { internalFetch } from "@/lib/internal/fetch";

export const PRESENCE_TIMEOUT_MS = 800;

let transport: typeof fetch | undefined;
/** Test seam for the socket call. */
export function setPresenceTransport(next: typeof fetch | undefined): () => void {
  const previous = transport;
  transport = next;
  return () => {
    transport = previous;
  };
}

/** The refs among `userRefs` that are online; an empty set when the socket cannot be asked. */
export async function onlineUsers(userRefs: readonly string[]): Promise<Set<string>> {
  if (userRefs.length === 0) return new Set();
  try {
    const res = await internalFetch("/internal/presence", {
      body: { v: 1, userRefs: [...new Set(userRefs)].slice(0, 50), nonce: randomUUID() },
      timeoutMs: PRESENCE_TIMEOUT_MS,
      ...(transport ? { fetchImpl: transport } : {}),
    });
    if (!res.ok) {
      await res.arrayBuffer().catch(() => undefined);
      return new Set();
    }
    const parsed = PresenceAnswer.safeParse(await res.json());
    return new Set(parsed.success ? parsed.data.online : []);
  } catch {
    return new Set();
  }
}
