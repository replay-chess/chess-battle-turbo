// /dev/ui/account/board-sheet (phase-10 plan §4.19): the real screen on fixtures (WP2; features/settings/SettingsDemo.tsx).
import type { AccountScreenDemo } from "./index";
import { BoardSheetDemo } from "@/features/settings/SettingsDemo";

const boards = ["V4SettingsBoard"] as const;

export const boardSheet: AccountScreenDemo = {
  key: "board-sheet",
  title: "Board settings sheet",
  boards,
  states: ["default", "live_game", "after_game"],
  owner: "WP2",
  built: true,
  render: (state) => <BoardSheetDemo state={state} />,
};
