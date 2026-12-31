// The install prompts' copy (phase-11 plan §4 S22; boards V3PwaInstall, V3AndroidPwaInstall, V3iPhonePwaInstall,
// V3iPadPPwaInstall). Its own tiny module so InstallPromptRoot (eager, in the (app) layout) can raise the toasts without
// pulling the lazy prompt components in.
export const INSTALL_COPY = {
  title: "Install ReplayChess",
  body: "Opens in its own window. Your Mistake Bank, downloaded lessons and bot games work offline.",
  notNow: "Not now",
  install: "Install",
  installing: "Waiting for your browser…",
  installed: "ReplayChess is installed. Open it from your apps.",
  snoozed: "We’ll ask again in 14 days.",
  iosTitle: "Add ReplayChess to Your Home Screen",
  iosSub: "Three taps in Safari. Needed for reminders on iPhone.",
  gotIt: "Got it",
  iosDismissed: "You can install any time from Settings · Notifications.",
  phoneHint: "Share is in the bar below",
  ipadHint: "Share is at the top right of Safari",
} as const;

/**
 * Cross-phase swap done by P10 (interface check §3, WP3B): Settings › Notifications has its "Install app" row, so the
 * iOS steps sheet's dismissal toast may point at it. The row exists only while `account-v3` is on for the viewer, so
 * the toast is chosen per viewer: `iosDismissedToast(useFlag("account-v3"))`. With the flag off the toast says what
 * is true today (the board's own snooze line).
 */
export const NOTIFICATIONS_SETTINGS_ROW = true;

/** The toast after the iOS steps sheet is dismissed (S22 `dismissed`), for a viewer with or without P10's row. */
export function iosDismissedToast(accountV3: boolean): string {
  return NOTIFICATIONS_SETTINGS_ROW && accountV3 ? INSTALL_COPY.iosDismissed : INSTALL_COPY.snoozed;
}

/** The flag-off toast (callers that cannot read the viewer's flags). */
export const IOS_DISMISSED_TOAST: string = iosDismissedToast(false);
