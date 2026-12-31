// /dev/ui/account/notif-prompt (phase-10 plan §4.11): the real pre-permission prompt over Settings › Notifications on
// fixtures (WP3B; features/notifications/NotificationsDemo.tsx).
import { PROMPT_DEMO_STATES } from "@/features/notifications/demo-states";
import { NotifPromptDemo } from "@/features/notifications/NotificationsDemo";
import type { AccountScreenDemo } from "./index";

const boards = ["V3NotifPrompt"] as const;

export const notifPrompt: AccountScreenDemo = {
  key: "notif-prompt",
  title: "Notification prompt",
  boards,
  states: PROMPT_DEMO_STATES,
  owner: "WP3B",
  built: true,
  render: (state) => <NotifPromptDemo state={state} />,
};
