// /dev/ui/account/cancel (phase-10 plan §4.17): the real Cancel membership dialog on fixtures (WP4;
// features/membership/MembershipDemo.tsx).
import type { AccountScreenDemo } from "./index";
import { CancelDemo } from "@/features/membership/MembershipDemo";

const boards = ["V4CancelSub"] as const;

export const cancel: AccountScreenDemo = {
  key: "cancel",
  title: "Cancel membership",
  boards,
  states: ["offer", "trial_offer", "reason", "submitting", "error", "done", "trial_done", "paused"],
  owner: "WP4",
  built: true,
  render: (state) => <CancelDemo state={state} />,
};
