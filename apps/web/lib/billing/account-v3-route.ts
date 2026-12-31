// The billing routes P10 extends in place (phase-10 plan §7.1 "KEEP + envelope": BIL-7…11 and the portal alias): with
// `account-v3` on for the caller they are route() handlers (envelope, the P10 bodies, `membership` in every answer);
// with it off they are today's handlers, byte for byte, so the legacy MembershipSection / MembershipModal keep working
// until the parity deletion. The flag is read for the signed-in viewer through route()'s own seams (the viewer read
// is cached per request in production; tests install it with installTestDeps).
import "server-only";
import type { NextRequest } from "next/server";
import { getRouteDeps } from "@/lib/api/context";
import { REQUEST_ID_HEADER, requestIdFrom } from "@/lib/api/request-id";
import { accountV3For } from "@/lib/services/profile";

type Handler = (req: NextRequest, rc: { params: Promise<unknown> }) => Promise<Response>;

/** `account-v3` for the caller of this request (signed out → the guest evaluation). Never throws. */
export async function accountV3ForRequest(): Promise<boolean> {
  try {
    const deps = getRouteDeps();
    const { userId } = await deps.getAuth();
    const viewer = userId ? await deps.getViewer() : null;
    return await accountV3For(viewer);
  } catch {
    return false;
  }
}

/**
 * The legacy answer with the request's id on it. These paths are registered route() endpoints, and every answer of one
 * carries `x-request-id` (lib/api/README.md step 1; the authz walker checks it over HTTP): with the flag off the legacy
 * handler answered without it, so a support lookup had nothing to go on. Status and body stay the legacy handler's.
 */
function withRequestId(req: NextRequest, res: Response): Response {
  if (res.headers.get(REQUEST_ID_HEADER)) return res;
  const requestId = requestIdFrom(req.headers);
  try {
    res.headers.set(REQUEST_ID_HEADER, requestId);
    return res;
  } catch {
    // Immutable headers (a Response.redirect()): the same answer, rebuilt with the header.
    const headers = new Headers(res.headers);
    headers.set(REQUEST_ID_HEADER, requestId);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

/**
 * One exported method that is the P10 route() handler when the flag is on and the legacy handler when it is off. The
 * P10 handler stays reachable as `.v3`, so the generated contract matrix (test/api/contract.test.ts) runs the flag-on
 * contract of these routes like every other route() handler.
 */
export function withAccountV3<P extends Handler>(p10: P, legacy: Handler): Handler & { v3: P } {
  const handler: Handler = async (req, rc) => ((await accountV3ForRequest()) ? p10(req, rc) : withRequestId(req, await legacy(req, rc)));
  return Object.assign(handler, { v3: p10 });
}
