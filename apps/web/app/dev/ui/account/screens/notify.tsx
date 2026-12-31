// /dev/ui/account/notify (phase-10 plan §4.10): the real Settings › Notifications on fixtures (WP3B;
// features/notifications/NotificationsDemo.tsx). `?tournaments=1` shows P12's two tournament rows.
import { NOTIFY_DEMO_STATES } from "@/features/notifications/demo-states";
import { NotifyDemo } from "@/features/notifications/NotificationsDemo";
import type { AccountScreenDemo } from "./index";

const boards = ["V4SettingsNotifications"] as const;

export const notify: AccountScreenDemo = {
  key: "notify",
  title: "Settings › Notifications",
  boards,
  states: NOTIFY_DEMO_STATES,
  owner: "WP3B",
  built: true,
  render: (state, { params }) => <NotifyDemo state={state} tournaments={params.tournaments === "1"} />,
};
