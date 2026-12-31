// Who may be paired in an arena (phase-12 plan §7.4 INT-10, §11.5, D-H): P1's membership rule on the rows INT-10 locked,
// never a payment-provider call. The provider-neutral `isEntitled()` (lib/billing/entitlement-rules.ts: active, a
// scheduled cancellation or a grace status before the period end, never inside a P10 pause window), admins always, an
// inactive (suspended) account never, and everyone while the paywall is switched off (P1's `isPaywallEnabled`).
import type { MemberBilling } from "@repo/domain/tournaments/pairing";
import { isPaywallEnabled } from "@/lib/auth/membership";
import { isEntitled } from "@/lib/billing/entitlement-rules";

type Env = Readonly<Record<string, string | undefined>>;

export function isTournamentMember(b: MemberBilling, now: Date, env: Env = process.env): boolean {
  if (!b.isActive) return false;
  if (b.role === "ADMIN") return true;
  if (!isPaywallEnabled(env)) return true;
  return isEntitled(
    {
      subscriptionStatus: b.subscriptionStatus,
      cancelAtPeriodEnd: b.cancelAtPeriodEnd,
      currentPeriodEnd: b.currentPeriodEnd,
      pausedFrom: b.pausedFrom,
      pausedUntil: b.pausedUntil,
    },
    now,
  );
}

/** INT-10's `isMember` dependency. */
export function tournamentMemberRule(env: Env = process.env): (b: MemberBilling, now: Date) => boolean {
  return (b, now) => isTournamentMember(b, now, env);
}
