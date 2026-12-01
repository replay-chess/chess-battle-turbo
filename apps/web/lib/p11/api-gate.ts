// Phase 11 API routes behind their deploy switch (FIX-1, verify-1 security F1; orchestrator rule "everything new sits
// behind the phase's flag(s), off by default"). With the switch off a route answers exactly what an unknown /api path
// answers today: 404 `not_found`, no-store, before route() runs (no body read, no limiter bucket, no database, no
// email). On a build with the switch on the handler is the route() handler itself.
//
// Gated: contact, feedback, search, me/search and return-target (NEXT_PUBLIC_PUBLIC_V3: only the v3 pages call them),
// consent (NEXT_PUBLIC_CONSENT_BAR). Not gated: GET /api/system/notice, which the socket server's boot restore reads on
// every build (apps/web-socket/src/system/notice.ts) and which only reads the ops state.
import type { RouteHandler } from "@/lib/api/route";
import { errorResponse } from "@/lib/api/respond";
import { requestIdFrom } from "@/lib/api/request-id";
import { switchOnNow, type P11Switches } from "./switches";

/** The switch a gated handler sits behind (contract tests); undefined for an ungated handler. */
export function p11SwitchOf(handler: unknown): keyof P11Switches | undefined {
  return (handler as { p11Switch?: keyof P11Switches } | null)?.p11Switch;
}

export function behindSwitch(
  name: keyof P11Switches,
  handler: RouteHandler,
): RouteHandler {
  const gated = async (
    ...args: Parameters<RouteHandler>
  ): Promise<Response> => {
    if (switchOnNow(name)) return handler(...args);
    return errorResponse({
      code: "not_found",
      requestId: requestIdFrom(args[0].headers),
    });
  };
  // `p11Switch` names the gate for the generic contract test (test/api/contract.test.ts "switches off").
  return Object.assign(gated, { spec: handler.spec, p11Switch: name });
}
