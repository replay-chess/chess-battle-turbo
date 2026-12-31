// `openCookieSettings()` (phase-11 plan §4.0, §2.4; owner WP-G, created by WP0-SHELL): opens the cookie preferences
// from anywhere (the marketing footer, P10's Settings › Privacy row, the account menu, the help page). It only asks the
// overlay store for the `cookie_consent` overlay in its preferences view; ConsentRoot (mounted by the root layout when
// NEXT_PUBLIC_CONSENT_BAR is on) renders it. A light module, so a caller never pulls the consent UI into its chunk.
// `from` feeds `consent_settings_opened` (sent only when the visitor already allowed analytics).
import { overlays } from "@/lib/overlays/store";

export type CookieSettingsFrom = "footer" | "settings" | "menu";

export function openCookieSettings(from: CookieSettingsFrom = "footer"): void {
  overlays.request("cookie_consent", { view: "preferences", from });
}
