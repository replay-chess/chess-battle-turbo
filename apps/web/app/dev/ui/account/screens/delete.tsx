// /dev/ui/account/delete (phase-10 plan §4.12-§4.13): Settings › Account and the Delete account modal on fixtures
// (WP5; features/account/AccountDemo.tsx). Delete states: the modal over the page; `account*`: the page alone.
import type { AccountScreenDemo } from "./index";
import { AccountDemo } from "@/features/account/AccountDemo";

const boards = ["V4DeleteAccount", "V4SettingsAccount"] as const;

export const del: AccountScreenDemo = {
  key: "delete",
  title: "Delete account",
  boards,
  states: ["default", "active_sub", "typed", "deleting", "error", "deleted", "account", "account_verifying_email", "account_exporting", "account_error"],
  owner: "WP5",
  built: true,
  render: (state, options) => <AccountDemo state={state} stress={options.stress} />,
};
