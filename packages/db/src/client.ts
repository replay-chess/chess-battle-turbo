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
