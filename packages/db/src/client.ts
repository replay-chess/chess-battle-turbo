// The one place a PrismaClient is constructed (phase-02 plan 6.9). The web app wraps it with its timing
// extension (apps/web/lib/prisma.ts); the socket server and scripts create their own with their own URL.
import { PrismaClient, type Prisma } from "#generated";

export interface CreatePrismaClientOptions {
  /** Prisma log levels. Default: `["error", "warn"]` in development, `["error"]` otherwise. */
  log?: Prisma.LogLevel[];
  /** Overrides `DATABASE_URL` from the schema's datasource (scripts that target DIRECT_URL, tests). */
  datasourceUrl?: string;
}

/**
 * Global omit (phase-08 plan 6.1, D8-7; data-model convention 10): the authored explanation JSON of positions and
 * openings (~20 KB a row) is never read unless a query asks for it with `select: { explanation: true }` or
 * `omit: { explanation: false }`. B4 moves it to the media bucket (`explanationUrl`, `hasExplanation`); contract step
 * C5 drops the columns once nothing reads them. Raw SQL is unaffected.
 *
 * The result type stays `PrismaClient` (every package annotates clients with it), so the omit is not visible to the
 * compiler: a reader that needs the column must ask for it explicitly, as the A9/A11 readers already do.
 */
export const GLOBAL_OMIT = {
  chessPosition: { explanation: true },
  opening: { explanation: true },
} as const satisfies Prisma.GlobalOmitConfig;

export function createPrismaClient(options: CreatePrismaClientOptions = {}): PrismaClient {
  const log = options.log ?? (process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"]);
  const client = new PrismaClient({
    log,
    omit: GLOBAL_OMIT,
    ...(options.datasourceUrl ? { datasourceUrl: options.datasourceUrl } : {}),
  });
  return client as unknown as PrismaClient;
}

/**
 * Pool bounds the web adds to its pooled `DATABASE_URL` when the URL does not set them itself (fix-r2, staging
 * 2026-12-04 F2/M3: navigations of 19-21 s, 503s after 8-10 s). The Rust engine's defaults leave one wait unbounded:
 * without `socket_timeout` a statement written to a pooled connection the network silently dropped (an idle Fluid
 * compute instance resumed after minutes; a NAT that forgot the flow) waits for the kernel to give up, minutes later.
 *   - `max_idle_connection_lifetime=60`: an idle pooled connection older than 60 s is closed and re-opened instead of
 *     being reused, so a request never meets a connection that sat idle past a NAT / load-balancer idle timeout
 *     (AWS NAT: 350 s; the engine's default lifetime is 300 s).
 *   - `socket_timeout=30`: a statement that gets no answer at all is abandoned after 30 s (P1008 → the read retry in
 *     apps/web/lib/prisma.ts). Above every statement budget the app uses on purpose (the role's statement_timeout is
 *     15 s, account deletion's SET LOCAL is 25 s), so a slow but alive statement is never cut.
 *   - `connect_timeout=10`, `pool_timeout=10`: the engine's own 5 s / 10 s defaults written down (architecture E6/§1.12
 *     asks 15/15 for the dev URL; a URL that states them keeps its values).
 * Parameters already in the URL always win; a URL that does not parse is returned unchanged.
 */
export const POOL_BOUNDS: Readonly<Record<string, string>> = {
  max_idle_connection_lifetime: "60",
  socket_timeout: "30",
  connect_timeout: "10",
  pool_timeout: "10",
};

/** `url` with every POOL_BOUNDS parameter it does not set. Never throws; never logs the URL. */
export function withPoolBounds(url: string | undefined, bounds: Readonly<Record<string, string>> = POOL_BOUNDS): string | undefined {
  if (!url) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!/^postgres(ql)?:$/i.test(parsed.protocol)) return url;
  let changed = false;
  for (const [k, v] of Object.entries(bounds)) {
    if (parsed.searchParams.has(k)) continue;
    parsed.searchParams.set(k, v);
    changed = true;
  }
  return changed ? parsed.toString() : url;
}

/**
 * Dev-only global cache: a dev server that hot-reloads its modules reuses the client under `key` instead of
 * opening a new pool on every reload (https://pris.ly/d/help/next-js-best-practices). In production every call
 * runs `create` (module scope keeps one instance per process anyway).
 */
export function cachedPrismaClient<T>(key: string, create: () => T): T {
  const store = globalThis as unknown as Record<string, T | undefined>;
  const existing = store[key];
  if (existing) return existing;
  const client = create();
  if (process.env.NODE_ENV !== "production") store[key] = client;
  return client;
}
