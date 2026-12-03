// Phase 10's Settings pages in Phase 11 copy and links: the cross-phase adapter (P11 FIX-2, verify-2 plan m4 and UI
// m5), swapped by P10-WP5 (interface check §3). The Settings hub `/settings` and `/settings/account` exist exactly when
// `account-v3` is on for the viewer (off: they answer 404, as before P10). So both facts are functions of the flag:
//   - the signed-in /reset-password panel links to Settings · Account (flag on) or says how to reset today (off);
//   - the pricing banner's "Go back" may land on /settings (flag on) or skips it (off; lib/billing/pricing-state.ts).
// The help answers that name Settings · Account (content/help.ts: delete account, change email, sign out) describe
// these screens. The constants keep the flag-off values for callers that cannot read the flag (a pure helper's
// default), so the dev site behaves as today until the flag is turned on.

export type SettingsAccountLink = { available: boolean; href: "/settings/account" };

/** Settings · Account for a viewer: a page with `account-v3` on, none with it off. */
export function settingsAccountFor(accountV3: boolean): SettingsAccountLink {
  return { available: accountV3, href: "/settings/account" };
}

/** The flag-off value (no Settings · Account page). */
export const SETTINGS_ACCOUNT: SettingsAccountLink = settingsAccountFor(false);

const NONE: ReadonlySet<string> = new Set();
const HUB_ONLY: ReadonlySet<string> = new Set(["/settings"]);

/** Settings paths without a page for this viewer: none with `account-v3` on, the hub with it off. */
export function pagelessSettings(accountV3: boolean): ReadonlySet<string> {
  return accountV3 ? NONE : HUB_ONLY;
}

/** The flag-off value. */
export const PAGELESS_SETTINGS: ReadonlySet<string> = pagelessSettings(false);
