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
 * Cross-phase adapter (FIX-1, verify-1 plan m8): the iOS steps sheet's dismissal toast points at P10's Settings ·
 * Notifications row, which is not in this base. Until P10 merges the toast says what is true today (the board's own
 * snooze line). Swap when P10 merges: `true`.
 */
export const NOTIFICATIONS_SETTINGS_ROW = false;

/** The toast after the iOS steps sheet is dismissed (S22 `dismissed`). */
export const IOS_DISMISSED_TOAST: string = NOTIFICATIONS_SETTINGS_ROW ? INSTALL_COPY.iosDismissed : INSTALL_COPY.snoozed;
