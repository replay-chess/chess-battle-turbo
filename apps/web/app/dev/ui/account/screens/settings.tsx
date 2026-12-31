// /dev/ui/account/settings (phase-10 plan §4.5-§4.9): the real screen on fixtures (WP2; features/settings/SettingsDemo.tsx).
import type { AccountScreenDemo } from "./index";
import { SettingsDemo } from "@/features/settings/SettingsDemo";

const boards = ["V4Settings", "V4SettingsBoard", "V4SettingsPieces", "V4SettingsSounds", "V4SettingsAppearance"] as const;

export const settings: AccountScreenDemo = {
  key: "settings",
  title: "Settings",
  boards,
  states: [
    "default",
    "board",
    "pieces",
    "sounds",
    "sounds_autoplay_blocked",
    "sounds_muted",
    "appearance",
    "non_member",
    "saving",
    "saved",
    "sync_failed",
  ],
  owner: "WP2",
  built: true,
  render: (state) => <SettingsDemo state={state} />,
};
