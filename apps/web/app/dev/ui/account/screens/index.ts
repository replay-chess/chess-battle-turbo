// The /dev/ui/account/{screen}?state= demo registry (phase-10 plan §4.0 "Demo routes", §13 WP0 task 0.7; build plan
// WP0-CONTRACTS). One module per screen; WP0 ships each as a "not built yet" placeholder and the package that owns the
// screen replaces its module with the real component on a fixture DTO (profile, edit: WP1; settings, training,
// board-sheet: WP2; notify, notif-prompt: WP3B; membership, plan-switch, cancel: WP4; delete: WP5). This index and the
// page stay WP0's: a new screen is one import and one entry below.
//
// The states are the plan's §4 state enums (they are the `?state=` values the device and visual specs request), so a
// placeholder already answers every URL the specs will use, with "not built yet".
import type { ReactNode } from "react";
import { boardSheet } from "./board-sheet";
import { cancel } from "./cancel";
import { del } from "./delete";
import { membership } from "./membership";
import { notifPrompt } from "./notif-prompt";
import { notify } from "./notify";
import { planSwitch } from "./plan-switch";
import { profile } from "./profile";
import { settings } from "./settings";
import { training } from "./training";

export type AccountDemoOptions = {
  /** `stress=1`: longest copy (24-character display names, five-digit counts) for the 150 % zoom checks. */
  stress: boolean;
  /** Every other query parameter, for screen-specific switches (`tab`, `section`, `send`). */
  params: Readonly<Record<string, string | undefined>>;
};

export type AccountScreenDemo = {
  /** The URL segment: /dev/ui/account/{key}. */
  key: string;
  title: string;
  /** Design boards (build/design-ref/project/v2/<board>.dc.html) the states are compared with. */
  boards: readonly string[];
  /** The plan's state enum for this screen; the first one is the default. */
  states: readonly [string, ...string[]];
  /** The package that builds the screen and replaces this module. */
  owner: "WP1" | "WP2" | "WP3B" | "WP4" | "WP5";
  /** false while the module is WP0's placeholder. */
  built: boolean;
  render: (state: string, options: AccountDemoOptions) => ReactNode;
};

/** Every screen of the account area that has a demo route, in plan order (§4.1 … §4.19). */
export const ACCOUNT_SCREENS = {
  profile,
  settings,
  training,
  membership,
  "plan-switch": planSwitch,
  cancel,
  delete: del,
  "notif-prompt": notifPrompt,
  notify,
  "board-sheet": boardSheet,
} as const satisfies Record<string, AccountScreenDemo>;

export type AccountScreenKey = keyof typeof ACCOUNT_SCREENS;

export const ACCOUNT_SCREEN_KEYS = Object.keys(ACCOUNT_SCREENS) as AccountScreenKey[];

export function accountScreen(key: string): AccountScreenDemo | null {
  return Object.prototype.hasOwnProperty.call(ACCOUNT_SCREENS, key) ? ACCOUNT_SCREENS[key as AccountScreenKey] : null;
}
