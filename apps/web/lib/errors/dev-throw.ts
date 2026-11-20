// The throwing dev page's errors (phase-11 plan §12.0 X12 test hook `/dev/throw`, §12.3 errors.spec; owner WP-D). The
// page (app/dev/throw, devRoutesEnabled() only) throws an error whose message names the boundary it is meant for.
// `where=layout` is the root layout failing: no route can make the root layout throw on demand, so the root error
// boundary (app/error.tsx, v3) rethrows that one error and the global error page (app/global-error.tsx) renders, as it
// does for a real root-layout failure. Never in a production app env.
export const DEV_THROW_WHERE = ["page", "marketing", "auth", "root", "layout"] as const;
export type DevThrowWhere = (typeof DEV_THROW_WHERE)[number];

export const DEV_THROW_PREFIX = "rc-dev-throw:";

/** The /dev/throw pages' error (thrown while rendering). */
export class DevThrowError extends Error {
  constructor(where: DevThrowWhere) {
    super(`${DEV_THROW_PREFIX}${where}`);
    this.name = "DevThrowError";
  }
}

/** True for the dev page's `layout` error, outside production app envs only. */
export function isDevLayoutThrow(error: unknown, appEnv: string | undefined = process.env.NEXT_PUBLIC_APP_ENV): boolean {
  if (appEnv === "production") return false;
  return error instanceof Error && error.message === `${DEV_THROW_PREFIX}layout`;
}

/** `?where=` → a known place, else `page`. */
export function devThrowWhere(raw: string | string[] | undefined): DevThrowWhere {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return (DEV_THROW_WHERE as readonly string[]).includes(v ?? "") ? (v as DevThrowWhere) : "page";
}
