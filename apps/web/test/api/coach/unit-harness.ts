// The no-database half of the P7-D1 route tests: the branches route() and the handlers decide before any statement
// (auth 401 / 402, validation 400 / 413, the route limiter's 429, the `coach` flag's 404, the CO-6 template wording).
// The database half is the *.int.test.ts files next to this one (real Postgres, coach-world.ts).
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, jsonOf, noParams, request, viewerFixture } from "../../helpers/route-harness";

const FLAG_ENV = ["NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "FLAGS_OVERRIDE"] as const;

export const REF = "cabcdefghijklmnopqrstuvwx";
export const G01_36 = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";

export type UnitInit = {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  viewer?: Viewer | null;
  signedOut?: boolean;
  /** FLAGS_OVERRIDE under the test-hook guard; undefined → hooks off (every flag at its default: `coach` off). */
  flags?: string;
  rateLimit?: { allowed: boolean; retryAfterSec: number; bucket?: string };
};

export async function callRoute(handler: RouteHandler | undefined, method: string, path: string, init: UnitInit = {}) {
  if (!handler) throw new Error(`no ${method} handler for ${path}`);
  const saved = Object.fromEntries(FLAG_ENV.map((k) => [k, process.env[k]]));
  if (init.flags !== undefined) {
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    process.env.ALLOW_TEST_HOOKS = "1";
    process.env.FLAGS_OVERRIDE = init.flags;
  } else {
    delete process.env.ALLOW_TEST_HOOKS;
    delete process.env.FLAGS_OVERRIDE;
  }
  const t = installTestDeps({
    userId: init.signedOut ? null : "user_unit",
    viewer: init.signedOut ? null : init.viewer === undefined ? viewerFixture() : init.viewer,
    env: { ROUTE_VALIDATE_RESPONSES: "1" },
    ...(init.rateLimit ? { rateLimit: init.rateLimit } : {}),
  });
  try {
    const qs = init.query ? `?${new URLSearchParams(init.query).toString()}` : "";
    const body = init.rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
    const res = await handler(request(`${path}${qs}`, { method, headers: { "content-type": "application/json", ...init.headers }, body }), noParams(init.params ?? {}));
    return { res, recorded: t.recorded, json: async () => (res.status === 204 || res.status === 304 ? null : jsonOf(res)) };
  } finally {
    t.restore();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export const NON_MEMBER = () => viewerFixture({ entitlement: { member: false, entitled: false, state: "none", trial: { used: false, eligible: true } } });
export const LAPSED = () => viewerFixture({ entitlement: { member: false, entitled: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: false } });
