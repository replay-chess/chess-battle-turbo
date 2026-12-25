// The Settings list's row summaries and the section catalogue (phase-10 plan §4.5 "Row summaries", D14, §4.18).
// Pure and zod-free: the server computes the first paint with them (lib/data/settings.ts) and the client recomputes
// the prefs-driven ones live from `usePrefs`.

export type SettingsSectionKey = "board" | "pieces" | "sounds" | "training" | "appearance" | "notifications" | "account" | "connected" | "membership";

export interface SectionDef {
  key: SettingsSectionKey;
  label: string;
  group: "Play" | "App" | "Account";
  href: string;
  /** Non-members may open it (D14). */
  open: boolean;
}

/** Every section in list order (Play, App, Account). Training sits after Sounds (§4.18). */
export const SETTINGS_SECTIONS: readonly SectionDef[] = [
  {
    key: "board",
    label: "Board",
    group: "Play",
    href: "/settings/board",
    open: false,
  },
  {
    key: "pieces",
    label: "Pieces",
    group: "Play",
    href: "/settings/pieces",
    open: false,
  },
  {
    key: "sounds",
    label: "Sounds and voice",
    group: "Play",
    href: "/settings/sounds",
    open: false,
  },
  {
    key: "training",
    label: "Training",
    group: "Play",
    href: "/settings/training",
    open: false,
  },
  {
    key: "appearance",
    label: "Appearance",
    group: "App",
    href: "/settings/appearance",
    open: false,
  },
  {
    key: "notifications",
    label: "Notifications",
    group: "App",
    href: "/settings/notifications",
    open: false,
  },
  {
    key: "account",
    label: "Account",
    group: "Account",
    href: "/settings/account",
    open: true,
  },
  {
    key: "connected",
    label: "Connected accounts",
    group: "Account",
    href: "/settings/connected",
    open: true,
  },
  {
    key: "membership",
    label: "Membership",
    group: "Account",
    href: "/settings/membership",
    open: true,
  },
] as const;

/** The sections a viewer sees: members all (Training only while P5's `train` flag is on); non-members the Account group. */
export function visibleSections(opts: { member: boolean; training: boolean }): SectionDef[] {
  return SETTINGS_SECTIONS.filter((s) => (opts.member || s.open) && (s.key !== "training" || opts.training));
}

/** The section a pathname shows (`/settings` → null). */
export function sectionOfPath(pathname: string): SettingsSectionKey | null {
  const m = /^\/settings\/([a-z]+)\/?$/.exec(pathname);
  if (!m) return null;
  return SETTINGS_SECTIONS.find((s) => s.key === m[1])?.key ?? null;
}

export const BOARD_THEME_NAMES: Readonly<Record<string, string>> = {
  graphite: "Graphite",
  walnut: "Walnut",
  sage: "Sage",
  contrast: "High contrast",
};

/** "Walnut · coordinates inside". */
export function boardSummary(board: { theme: string; coords: string }): string {
  return `${BOARD_THEME_NAMES[board.theme] ?? "Graphite"} · coordinates ${board.coords}`;
}

/** "ReplayChess · classic". */
export function piecesSummary(pieces: { shadow: string }): string {
  return `ReplayChess · ${pieces.shadow === "flat" ? "flat" : "classic"}`;
}

/** "Volume 60%" or "Muted". */
export function soundsSummary(sound: { volume: number }): string {
  return sound.volume <= 0 ? "Muted" : `Volume ${Math.round(sound.volume)}%`;
}

/** "Match system" / "Light" / "Dark". */
export function appearanceSummary(appearance: { theme: string }): string {
  return appearance.theme === "light" ? "Light" : appearance.theme === "dark" ? "Dark" : "Match system";
}

/** "Push and email" / "Push only" / "Email only" / "Off" (inv-acct Q17). */
export function notificationsSummary(n: { channels: Record<string, { push: boolean; email: boolean }> }): string {
  const rows = Object.values(n.channels);
  const push = rows.some((c) => c.push);
  const email = rows.some((c) => c.email);
  if (push && email) return "Push and email";
  if (push) return "Push only";
  if (email) return "Email only";
  return "Off";
}

/** "10 a day · 5 new · 08:00". */
export function trainingSummary(t: { bankDailyCap: number; newPerDay: number; releaseHour: number }): string {
  return `${t.bankDailyCap} a day · ${t.newPerDay} new · ${String(t.releaseHour).padStart(2, "0")}:00`;
}

/** "r••••@gmail.com" (the first character of the local part, then four bullets). */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "••••";
  return `${email[0]}••••${email.slice(at)}`;
}

/** "Chess.com linked" / "Lichess linked" / "Both linked" / "Nothing linked" (every listed account is linked). */
export function connectedSummary(accounts: readonly { provider: string }[]): string {
  const cc = accounts.some((a) => a.provider === "chesscom");
  const li = accounts.some((a) => a.provider === "lichess");
  if (cc && li) return "Both linked";
  if (cc) return "Chess.com linked";
  if (li) return "Lichess linked";
  return "Nothing linked";
}

/**
 * "Coaching · monthly" / "Coaching · yearly" / "Coaching · trial" / "Coaching · paused" / "No membership" ("Free for now"
 * while the paywall is off, fix-r23 B).
 */
export function membershipRowSummary(e: { state: string; interval: "month" | "year" | null; planKey: string | null; paywall?: boolean }): string {
  switch (e.state) {
    case "trial":
      return "Coaching · trial";
    case "paused":
      return "Coaching · paused";
    case "member":
    case "grace":
    case "cancelling":
      if (e.planKey === "lifetime") return "Coaching · lifetime";
      return `Coaching · ${e.interval === "year" ? "yearly" : "monthly"}`;
    default:
      return e.paywall === false ? "Free for now" : "No membership";
  }
}
