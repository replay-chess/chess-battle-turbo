// `openInstallPrompt({ source })` (phase-11 plan §4 S22, D14, §2.4; owner WP-H, created by WP0-SHELL): the explicit
// install entry points (the account menu's "Install App", P10's Settings › Notifications row and its `ios_install`
// "Show me how", `V3NotifPrompt` `ios_install_first` "Show me how") ask the overlay store for the `pwa_install` overlay;
// InstallPromptRoot (the `(app)` layout, with NEXT_PUBLIC_PWA_V3 on) shows the platform's prompt for it: Chromium's
// install popover or card, or the iOS "Add to Home Screen" steps. An explicit open skips the visit and snooze rules
// (§8.7). A light module, so a caller never pulls the prompt UI in.
import { overlays } from "@/lib/overlays/store";

/**
 * Where an install request came from (telemetry `trigger`: `account_menu` → `menu`, every other explicit source →
 * `settings`). `auto` is InstallPromptRoot's own request (second visit or first finished game). The
 * `settings_notifications`, `notifications_ios` and `notif_prompt` values are the ones P10's plan passes.
 */
export type InstallPromptSource =
  | "account_menu"
  | "settings"
  | "settings_notifications"
  | "notifications"
  | "notifications_ios"
  | "notif_prompt"
  | "auto";

export function openInstallPrompt({ source }: { source: InstallPromptSource }): void {
  overlays.request("pwa_install", { source, explicit: source !== "auto" });
}
