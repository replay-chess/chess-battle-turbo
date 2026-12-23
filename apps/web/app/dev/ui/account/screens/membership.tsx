// /dev/ui/account/membership (phase-10 plan §4.15): the real screen on fixture rows (WP4; features/membership/MembershipDemo.tsx).
// `&phase=scheduled` on `paused` shows a pause before it starts; `&details=loading|degraded` the billing card's states.
import type { AccountScreenDemo } from "./index";
import { MembershipDemo } from "@/features/membership/MembershipDemo";

const boards = ["V4Membership", "V4MembershipTrial", "V4MembershipCancelling", "V4MembershipPastDue", "V4MembershipFree"] as const;

export const membership: AccountScreenDemo = {
  key: "membership",
  title: "Membership",
  boards,
  states: ["active", "active_yearly", "trial", "trial_cancelled", "cancelling", "switching", "past_due", "lifetime", "expired", "free", "paused", "loading", "error"],
  owner: "WP4",
  built: true,
  render: (state, options) => <MembershipDemo state={state} params={options.params} />,
};
