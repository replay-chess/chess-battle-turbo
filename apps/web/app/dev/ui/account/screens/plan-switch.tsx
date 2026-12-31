// /dev/ui/account/plan-switch (phase-10 plan §4.16): the real Switch plan dialog on fixtures (WP4;
// features/membership/MembershipDemo.tsx).
import type { AccountScreenDemo } from "./index";
import { PlanSwitchDemo } from "@/features/membership/MembershipDemo";

const boards = ["V4PlanSwitch"] as const;

export const planSwitch: AccountScreenDemo = {
  key: "plan-switch",
  title: "Switch plan",
  boards,
  states: ["loading_preview", "preview", "trial", "downgrade", "preview_unavailable", "same_plan", "confirming", "error", "done"],
  owner: "WP4",
  built: true,
  render: (state) => <PlanSwitchDemo state={state} />,
};
