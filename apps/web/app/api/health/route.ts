// GET /api/health (plan §7.4 A1). Public liveness with the build id. `?deep=1` also runs one statement (the only path
// that wakes Neon) and is rate-limited per IP (bucket health-deep, 6 / 60 s); the plain call touches nothing. Round 7 E:
// deep=1 also says whether the coach's engine is configured (names only) and this instance's last engine call.
//
// P13 (phase-13 plan §7.1 R1; interface check R4): the deep statement also reads the applied schema head through the
// SECURITY DEFINER function `schema_head()` (migration 20261216100100_m13b_schema_head_fn, EXECUTE granted to
// replay_app by packages/db/scripts/roles/replay_app.p13.sql), in the same round trip as the liveness probe, so the
// release smoke can assert `schema.head` = the newest migration folder. A database without the function, or a role
// without the grant, answers the liveness probe alone: `schema` is omitted, logged once per process, never a 503.
import { systemEndpoints } from "@repo/contracts/http/registry";
import type { HealthData } from "@repo/contracts/http/system";
import { ApiError } from "@/lib/api/api-error";
import { appEnvName, getRouteDeps, serverBuildId } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { prisma } from "@/lib/prisma";
import { engineHealth } from "@/lib/coach/engine-client";

export const dynamic = "force-dynamic";

type SchemaHead = NonNullable<HealthData["schema"]>;
type HeadRow = { one: number; head: string | null; applied: number | null };

/**
 * SQLSTATEs that mean "the schema head cannot be read on this database" rather than "the database is down":
 * undefined_function (before m13b), insufficient_privilege (before replay_app.p13.sql), undefined_table.
 */
const HEAD_UNAVAILABLE: ReadonlySet<string> = new Set(["42883", "42501", "42P01"]);

/** The SQLSTATE a raw-query failure carries (Prisma P2010 puts it in meta.code), or null. */
function sqlStateOf(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const e = err as { code?: unknown; meta?: { code?: unknown } };
  for (const v of [e.meta?.code, e.code]) if (typeof v === "string" && /^[0-9A-Z]{5}$/.test(v)) return v;
  return null;
}

let headUnavailableLogged = false;

/** Liveness and the schema head in one round trip; null head when it cannot be read on this database. */
async function probe(): Promise<SchemaHead | null> {
  try {
    const rows = await prisma.$queryRaw<HeadRow[]>`SELECT 1 AS one, s.head, s.applied FROM schema_head() s`;
    const row = rows[0];
    const applied = Number(row?.applied);
    return row && typeof row.head === "string" && Number.isInteger(applied) ? { head: row.head, applied } : null;
  } catch (err) {
    const state = sqlStateOf(err);
    if (state === null || !HEAD_UNAVAILABLE.has(state)) throw err;
    if (!headUnavailableLogged) {
      headUnavailableLogged = true;
      getRouteDeps().log("warn", "health.schema_head_unavailable", { sqlstate: state });
    }
    await prisma.$queryRaw`SELECT 1`;
    return null;
  }
}

export const GET = route(
  { ...systemEndpoints.health, rateLimitWhen: (ctx) => ctx.rawQuery.deep === "1" },
  async (ctx) => {
    const base = {
      ok: true as const,
      buildId: serverBuildId(),
      env: appEnvName(),
      time: ctx.now.toISOString(),
      // P8: this build has the lesson player (J7 `--publish` checks it before publishing a lesson).
      features: { learnPlayer: true },
    };
    if (ctx.query.deep !== "1") return base;

    const started = performance.now();
    let schema: SchemaHead | null;
    try {
      schema = await probe();
    } catch (err) {
      const ms = Math.round((performance.now() - started) * 10) / 10;
      throw new ApiError("unavailable", { retryAfterSec: 2, details: { db: { ok: false, ms } }, cause: err });
    }
    const ms = Math.round((performance.now() - started) * 10) / 10;
    const db = { ok: true as const, ms };
    return schema ? { ...base, db, engine: engineHealth(), schema } : { ...base, db, engine: engineHealth() };
  },
);
