// /dev/ui/account/training (phase-10 plan §4.18): the real screen on fixtures (WP2; features/settings/SettingsDemo.tsx).
import type { AccountScreenDemo } from "./index";
import { TrainingDemo } from "@/features/settings/SettingsDemo";

const boards = ["V4Settings"] as const;

export const training: AccountScreenDemo = {
  key: "training",
  title: "Settings › Training",
  boards,
  states: ["default", "saving", "saved", "error", "scope_updating", "scope_limited", "invalid", "non_member"],
  owner: "WP2",
  built: true,
  render: (state) => <TrainingDemo state={state} />,
};
