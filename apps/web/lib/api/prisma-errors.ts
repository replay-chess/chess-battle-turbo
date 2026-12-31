// Central Prisma error mapping (plan §7.2 step 7). Reads the error code duck-typed, so it works for
// PrismaClientKnownRequestError (`code`) and PrismaClientInitializationError (`errorCode`) without importing the client.
//
// | P2002       | 409 conflict { target }             |
// | P2025       | 404 not_found                       |
// | P2024/P2028 | 503 unavailable, retryAfterSec 2    |
// | P1001/P1017/P1008 | GET: one retry after 300 ms; then 503 unavailable |
//
// P1008 ("operations timed out": the engine's socket_timeout, lib/prisma.ts withPoolBounds) is a dead or unanswered
// connection like P1017 (fix-r2). Every read statement also gets one retry inside the Prisma extension
// (`retryRead`, lib/prisma.ts), so a page's loaders recover too, not only route() handlers.
import { ApiError } from "./api-error";

export const CONNECTION_RETRY_DELAY_MS = 300;
export const UNAVAILABLE_RETRY_AFTER_SEC = 2;

const CONNECTION_CODES: ReadonlySet<string> = new Set(["P1001", "P1017", "P1008"]);
const POOL_CODES: ReadonlySet<string> = new Set(["P2024", "P2028"]);

/** The Prisma error code (P1001, P2002, …) of a thrown value, or null. */
export function prismaCodeOf(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const e = err as { code?: unknown; errorCode?: unknown };
  for (const value of [e.code, e.errorCode]) {
    if (typeof value === "string" && /^P\d{4}$/.test(value)) return value;
  }
  return null;
}

/** True for "can't reach the database" / "server closed the connection": worth one retry on a GET. */
export function isRetryableConnectionError(err: unknown): boolean {
  const code = prismaCodeOf(err);
  return code !== null && CONNECTION_CODES.has(code);
}

/** Codes that are an answer about the data (unique conflict, row not found), not a database fault. */
const DATA_CODES: ReadonlySet<string> = new Set(["P2002", "P2025"]);

/**
 * fix-r27 (audit item 10): the `code` of the `db.error{code,where}` counter for a thrown value, or null when it is not
 * a database fault. A Prisma code (P1001, P2024, …) other than the data answers above; `init` when the client could
 * not start (the 2026-12-31 "could not locate the Query Engine" incident), `panic` for an engine crash, `unknown` and
 * `validation` for Prisma's uncoded request errors. A fixed small set: never the message.
 */
export function dbErrorCodeOf(err: unknown): string | null {
  const code = prismaCodeOf(err);
  if (code) return DATA_CODES.has(code) ? null : code;
  const name = err && typeof err === "object" ? (err as { name?: unknown }).name : null;
  if (name === "PrismaClientInitializationError") return "init";
  if (name === "PrismaClientRustPanicError") return "panic";
  if (name === "PrismaClientUnknownRequestError") return "unknown";
  if (name === "PrismaClientValidationError") return "validation";
  return null;
}

function targetOf(err: unknown): string[] | undefined {
  const meta = (err as { meta?: { target?: unknown } }).meta;
  const target = meta?.target;
  if (Array.isArray(target)) return target.filter((t): t is string => typeof t === "string");
  if (typeof target === "string") return [target];
  return undefined;
}

/** The ApiError for a Prisma error, or null when the value is not one we map. */
export function mapPrismaError(err: unknown): ApiError | null {
  const code = prismaCodeOf(err);
  if (!code) return null;
  if (code === "P2002") {
    const target = targetOf(err);
    return new ApiError("conflict", { details: target ? { target } : undefined, cause: err });
  }
  if (code === "P2025") return new ApiError("not_found", { cause: err });
  if (POOL_CODES.has(code) || CONNECTION_CODES.has(code)) {
    return new ApiError("unavailable", { retryAfterSec: UNAVAILABLE_RETRY_AFTER_SEC, cause: err });
  }
  return null;
}

/**
 * Runs fn; for a GET, one retry after 300 ms when the first attempt fails with P1001/P1017 (Neon waking up, a dropped
 * pooled connection). Non-GETs never retry: the first attempt may have committed.
 */
export async function withConnectionRetry<T>(
  method: string,
  fn: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (method !== "GET" || !isRetryableConnectionError(err)) throw err;
    await sleep(CONNECTION_RETRY_DELAY_MS);
    return fn();
  }
}

/**
 * The same one retry for a read that runs before the handler whatever the request's method (route()'s viewer read):
 * nothing of the request has been written yet, so a retry cannot repeat a write.
 */
export function withReadRetry<T>(
  fn: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  return withConnectionRetry("GET", fn, sleep);
}

/**
 * One statement with one retry when it only reads and failed on its connection (P1001 can't reach, P1017 closed,
 * P1008 no answer within socket_timeout): lib/prisma.ts runs every Prisma operation through it (fix-r2, staging
 * 2026-12-04 F2/M3). Pages and server components have no route() retry, and `getViewer()` is React-cache()d, so a
 * retry around it would get the cached rejection: the statement itself is retried, on a fresh pooled connection
 * (the engine drops the failed one). Writes are never retried (the first attempt may have committed). Inside an
 * interactive transaction a dead connection fails the retry too, and the transaction's own error stands.
 */
export async function retryRead<T>(
  write: boolean,
  run: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onRetry: (code: string) => void = () => undefined,
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (write || !isRetryableConnectionError(err)) throw err;
    onRetry(prismaCodeOf(err)!);
    await sleep(CONNECTION_RETRY_DELAY_MS);
    return run();
  }
}
