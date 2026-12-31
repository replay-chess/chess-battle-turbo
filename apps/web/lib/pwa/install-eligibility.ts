// Install eligibility (phase-11 plan §8.7, §4 S22, D14; owner WP-H). Pure: every input is passed in, so the rules are
// unit-tested without a browser (install-eligibility.test.ts). The browser readers at the bottom (`isIOS()`,
// `isStandalone()`, the storage helpers) are thin wrappers; P10's Settings › Notifications `ios_install` state imports
// `isIOS()`/`isStandalone()` from here.
//
//   eligible = !standalone
//           && route is an (app) route that is not a board route      (the overlay store's §8.6 rules also apply)
//           && no other prompt is shown
//           && now >= snoozeUntil                                      (rc:dismissed:v1.pwaInstallSnoozeUntil; 14 days)
//           && (visits >= 2 || firstGameDone)                          (rc:visits:v1, counted once per browser session)
//           && !inAppBrowser
//           && platform !== "unsupported"
//   An explicit open (account menu, Settings, the notification prompt) skips the visits and snooze rules.
//
// Two corrections to the plan's formula, recorded in the WP-H hand-back: iPads that send the mobile UA ("iPad; CPU
// OS …", Playwright's and older iPadOS Safari's) are iOS too (the plan's `/iPhone|iPod/` missed them), and the iPad
// threshold is the device's short side ≥ 700 CSS px (iPad mini is 744; the largest iPhone is 440).
import { isImmersivePath } from "@/lib/overlays/store";

export type InstallPlatform = "chromium" | "android" | "ios" | "ipad" | "unsupported";

/** Telemetry `trigger` of `pwa_prompt_shown` (packages/analytics/src/events/pwa.ts). */
export type InstallTrigger = "visit2" | "first_game" | "menu" | "settings";

/** 14 days, in ms. */
export const INSTALL_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
/** Auto prompts start on the second browser session (or after the first finished game on this device). */
export const MIN_VISITS = 2;
/** iOS Safari on a device whose short side is at least this wide gets the iPad popover, not the phone sheet. */
export const IPAD_MIN_SHORT_SIDE = 700;

/** localStorage: `{ pwaInstallSnoozeUntil?: number, iosStepsDismissedAt?: number }`. */
export const DISMISSED_KEY = "rc:dismissed:v1";
/** localStorage: the number of browser sessions that opened an (app) page. */
export const VISITS_KEY = "rc:visits:v1";
/** sessionStorage: this browser session was counted. */
export const VISIT_MARK_KEY = "rc:visit-counted:v1";

/** In-app browsers (Facebook, Instagram, LINE, the Google app, Gmail, LinkedIn, X/Twitter) cannot install. */
export const IN_APP_BROWSER = /FBAN|FBAV|Instagram|Line\/|GSA\/|Gmail|LinkedInApp|Twitter/i;

export function isInAppBrowser(ua: string): boolean {
  return IN_APP_BROWSER.test(ua);
}

/** An iPhone, iPod or iPad (incl. iPadOS's desktop "Macintosh" UA with touch), in any browser. */
export function isIOSDevice(ua: string, maxTouchPoints: number): boolean {
  return /iPhone|iPod|iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

/** iOS/iPadOS Safari: the only browser whose Share sheet has "Add to Home Screen" with the steps we draw. */
export function isIOSSafari(ua: string, maxTouchPoints: number): boolean {
  return isIOSDevice(ua, maxTouchPoints) && /WebKit/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua) && !isInAppBrowser(ua);
}

export type PlatformInput = {
  /** A `beforeinstallprompt` event was captured on this page. */
  promptCaptured: boolean;
  /** `matchMedia("(pointer: coarse)")`. */
  coarsePointer: boolean;
  ua: string;
  maxTouchPoints: number;
  /** The device's short side in CSS px (`Math.min(screen.width, screen.height)`). */
  shortSide: number;
};

export function resolvePlatform(i: PlatformInput): InstallPlatform {
  if (isInAppBrowser(i.ua)) return "unsupported";
  if (i.promptCaptured) return i.coarsePointer ? "android" : "chromium";
  if (isIOSSafari(i.ua, i.maxTouchPoints)) return i.shortSide >= IPAD_MIN_SHORT_SIDE ? "ipad" : "ios";
  // Firefox desktop, Safari macOS, Chromium before (or without) its install event: nothing to show.
  return "unsupported";
}

export type EligibilityInput = {
  platform: InstallPlatform;
  standalone: boolean;
  ua: string;
  pathname: string;
  /** Another prompt (renew sheet, cookie bar, update card) is shown or waiting for an answer. */
  otherPromptOpen: boolean;
  now: number;
  snoozeUntil: number | null;
  visits: number;
  firstGameDone: boolean;
  /** Opened from the account menu, Settings or the notification prompt: visits and snooze do not apply. */
  explicit: boolean;
};

export type IneligibleReason =
  | "standalone"
  | "in_app_browser"
  | "unsupported"
  | "immersive"
  | "other_prompt"
  | "snoozed"
  | "too_early"
  | "not_home";

export type Eligibility = { eligible: true } | { eligible: false; reason: IneligibleReason };

/** Home, where the automatic prompt is designed to appear. */
export function isHomePath(pathname: string): boolean {
  return pathname === "/home" || pathname === "/home/";
}

export function installEligibility(i: EligibilityInput): Eligibility {
  if (i.standalone) return { eligible: false, reason: "standalone" };
  if (isInAppBrowser(i.ua)) return { eligible: false, reason: "in_app_browser" };
  if (i.platform === "unsupported") return { eligible: false, reason: "unsupported" };
  if (isImmersivePath(i.pathname)) return { eligible: false, reason: "immersive" };
  if (i.otherPromptOpen) return { eligible: false, reason: "other_prompt" };
  if (i.explicit) return { eligible: true };
  // fix-r9 item 6 (staging c2ef30cd: the automatic popover covered the profile's membership card): it is drawn for Home
  // (board V3PwaInstall: beside the navigation, over V3Home), so it asks there only; explicit opens work anywhere.
  if (!isHomePath(i.pathname)) return { eligible: false, reason: "not_home" };
  if (i.snoozeUntil != null && i.now < i.snoozeUntil) return { eligible: false, reason: "snoozed" };
  if (i.visits < MIN_VISITS && !i.firstGameDone) return { eligible: false, reason: "too_early" };
  return { eligible: true };
}

/** The `trigger` of `pwa_prompt_shown` for a request's source. */
export function triggerFor(source: string, visits: number): InstallTrigger {
  if (source === "account_menu") return "menu";
  if (source !== "auto") return "settings"; // Settings › Notifications, its iOS "Show me how", the notification prompt
  return visits >= MIN_VISITS ? "visit2" : "first_game";
}

// ── Stored state (rc:dismissed:v1, rc:visits:v1) ─────────────────────────────────────────────────────────────────────

export type DismissedV1 = { pwaInstallSnoozeUntil?: number; iosStepsDismissedAt?: number };

type KV = Pick<Storage, "getItem" | "setItem">;

export function parseDismissed(raw: string | null): DismissedV1 {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const o = v as Record<string, unknown>;
    const out: DismissedV1 = {};
    if (typeof o.pwaInstallSnoozeUntil === "number" && Number.isFinite(o.pwaInstallSnoozeUntil)) out.pwaInstallSnoozeUntil = o.pwaInstallSnoozeUntil;
    if (typeof o.iosStepsDismissedAt === "number" && Number.isFinite(o.iosStepsDismissedAt)) out.iosStepsDismissedAt = o.iosStepsDismissedAt;
    return out;
  } catch {
    return {};
  }
}

export function readDismissed(store: KV | null): DismissedV1 {
  try {
    return parseDismissed(store?.getItem(DISMISSED_KEY) ?? null);
  } catch {
    return {};
  }
}

/** "Not now", Esc, a dismissed native dialog or the iOS steps closed: no automatic prompt for 14 days. */
export function snoozeInstall(store: KV | null, now: number, { iosSteps = false }: { iosSteps?: boolean } = {}): DismissedV1 {
  const next: DismissedV1 = { ...readDismissed(store), pwaInstallSnoozeUntil: now + INSTALL_SNOOZE_MS };
  if (iosSteps) next.iosStepsDismissedAt = now;
  // Other owners keep their own keys in the same document (P10's notification prompt and time-zone banner,
  // features/notifications/dismissals.ts): merge into the stored object instead of replacing it.
  let doc: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(store?.getItem(DISMISSED_KEY) ?? "{}") as unknown;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) doc = raw as Record<string, unknown>;
  } catch {
    doc = {};
  }
  try {
    store?.setItem(DISMISSED_KEY, JSON.stringify({ ...doc, ...next }));
  } catch {
    // Storage blocked (private mode): the snooze lasts for this page.
  }
  return next;
}

export function readVisits(store: KV | null): number {
  try {
    const n = Number.parseInt(store?.getItem(VISITS_KEY) ?? "0", 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Counts this browser session once (a sessionStorage marker) and returns the visit count. */
export function countVisit(local: KV | null, session: KV | null): number {
  const visits = readVisits(local);
  try {
    if (!session || session.getItem(VISIT_MARK_KEY) === "1") return visits;
    session.setItem(VISIT_MARK_KEY, "1");
    local?.setItem(VISITS_KEY, String(visits + 1));
    return visits + 1;
  } catch {
    return visits;
  }
}

// ── Browser readers ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Running as an installed app (Chromium `display-mode: standalone`, iOS `navigator.standalone`). False on the server. */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true
    );
  } catch {
    return false;
  }
}

/** An iPhone or iPad (iPadOS desktop UA included), any browser. False on the server. */
export function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return isIOSDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0);
}

/** The current page's platform inputs (client only). */
export function readPlatformInput(promptCaptured: boolean): PlatformInput {
  const coarse = (() => {
    try {
      return window.matchMedia("(pointer: coarse)").matches;
    } catch {
      return false;
    }
  })();
  const shortSide = Math.min(window.screen?.width ?? window.innerWidth, window.screen?.height ?? window.innerHeight);
  return {
    promptCaptured,
    coarsePointer: coarse,
    ua: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    shortSide,
  };
}

/** localStorage / sessionStorage, or null where reading them throws (blocked site data). */
export function safeStorage(kind: "local" | "session"): KV | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}
