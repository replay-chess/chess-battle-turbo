// `entitlement:changed` on the Membership page (phase-10 plan §5.2 "Realtime", §5.4): P4's handler already merges the
// entitlement into `qk.me()` and refreshes the route when the gate flips (lib/realtime/handlers/entitlement.ts); the
// membership page adds:
//   - `qk.billing.membership()` invalidated (the DB-only BIL-3 read answers 304 when nothing it shows changed);
//   - `qk.billing.details()` stale when `cause` is `payment_failed` / `payment_succeeded` (a new invoice row, the card
//     line's "declined");
//   - after a reconnect that missed user-room events (`hello` with resync), the membership view goes stale once.
// `membershipQueriesToStale` is pure (membership.test.ts); `useMembershipEvents` wires it while the page is mounted.
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { EntitlementChangedEvent } from "@repo/contracts/socket/user";
import { qk } from "@/lib/api/keys";
import { getRealtime } from "../connection";
import { useEntitlementEvents } from "./entitlement";

/** The query keys one `entitlement:changed` makes stale on the membership page. */
export function membershipQueriesToStale(payload: Pick<EntitlementChangedEvent, "cause" | "paymentFailed">): readonly (readonly unknown[])[] {
  const keys: (readonly unknown[])[] = [qk.billing.membership()];
  if (payload.cause === "payment_failed" || payload.cause === "payment_succeeded" || payload.paymentFailed === true) keys.push(qk.billing.details());
  return keys;
}

export function applyMembershipEvent(qc: Pick<QueryClient, "invalidateQueries">, payload: Pick<EntitlementChangedEvent, "cause" | "paymentFailed">): void {
  for (const queryKey of membershipQueriesToStale(payload)) void qc.invalidateQueries({ queryKey });
}

/** Keeps the membership page's queries in step with the member's billing while mounted. */
export function useMembershipEvents(enabled = true): void {
  const qc = useQueryClient();
  useEntitlementEvents({ enabled, onEvent: (payload) => applyMembershipEvent(qc, payload) });
  useEffect(() => {
    if (!enabled) return;
    const rt = getRealtime();
    if (!rt) return;
    return rt.onHello((_hello, resync) => {
      if (resync) void qc.invalidateQueries({ queryKey: qk.billing.membership() });
    });
  }, [qc, enabled]);
}
