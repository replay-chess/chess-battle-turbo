// Clerk development sessions, the way perf/k6/src/lib/clerk-sessions.ts opens them: Backend API session, then a JWT
// (60 s) from it. The JWT is verified offline by the web app, so a revoked session's last JWT works until it expires.
import { env, RigError, sleep } from "./env";
import { emailOf } from "./users";

const API = "https://api.clerk.com/v1";
const REFRESH_MS = 40_000;

async function clerk<T>(method: string, path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${API}${path}`, {
        method,
        headers: { Authorization: `Bearer ${env().CLERK_SECRET_KEY}`, "Content-Type": "application/json" },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      if (attempt >= 2) throw new RigError(`Clerk ${method} ${path.split("?")[0]} failed: ${(err as Error).message}`);
      await sleep(1000 * (attempt + 1));
      continue;
    }
    if (res.ok) return (await res.json()) as T;
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await sleep(Math.min(15_000, Number(res.headers.get("retry-after") ?? attempt + 1) * 1000));
      continue;
    }
    throw new RigError(`Clerk ${method} ${path.split("?")[0]!.replace(/(user|sess)_\w+/g, "$1_…")} answered ${res.status}`);
  }
}

export async function clerkUserId(letter: string): Promise<string> {
  const found = await clerk<Array<{ id: string }>>("GET", `/users?email_address=${encodeURIComponent(emailOf(letter))}`);
  if (!found[0]) throw new RigError(`user ${letter} does not exist in the Clerk development instance`);
  return found[0].id;
}

const open = new Set<Session>();

export class Session {
  private jwt = "";
  private at = 0;
  private constructor(
    readonly letter: string,
    private readonly id: string,
  ) {}

  static async open(letter: string): Promise<Session> {
    const { id } = await clerk<{ id: string }>("POST", "/sessions", { user_id: await clerkUserId(letter) });
    const s = new Session(letter, id);
    open.add(s);
    return s;
  }

  /** A JWT with at least 15 s left. */
  async token(fresh = false): Promise<string> {
    if (fresh || !this.jwt || Date.now() - this.at > REFRESH_MS) {
      this.jwt = (await clerk<{ jwt: string }>("POST", `/sessions/${this.id}/tokens`)).jwt;
      this.at = Date.now();
    }
    return this.jwt;
  }

  async close(): Promise<void> {
    if (!open.delete(this)) return;
    await clerk("POST", `/sessions/${this.id}/revoke`).catch(() => undefined);
  }
}

export async function closeAllSessions(): Promise<void> {
  await Promise.all([...open].map((s) => s.close()));
}

/** A single-use sign-in ticket for a debug build's `signInWithTicket` (docs/native/analysis/02 §12.2). */
export async function signInTicket(letter: string, ttlSec: number): Promise<string> {
  const user_id = await clerkUserId(letter);
  return (await clerk<{ token: string }>("POST", "/sign_in_tokens", { user_id, expires_in_seconds: ttlSec })).token;
}
