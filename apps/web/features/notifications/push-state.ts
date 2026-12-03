// The push state of this browser on Settings › Notifications (phase-10 plan §4.10 "State" table, §5.2 "First paint").
// Pure: the browser facts are read by `readPushEnv()` (client only) and passed in, so the order of the detection rules
// is unit-tested without a browser (push-state.test.ts).
//
//   ios_install   iOS/iPadOS and not standalone, or no PushManager on iOS (Safari only pushes to Home Screen apps)
//   unsupported   no service worker, no PushManager or no Notification API (any other browser)
//   denied        Notification.permission === "denied"
//   asking        between requestPermission() and its answer (this tab)
//   enabled       granted, this browser holds a subscription, and the server knows it (endpoint hash in ME-9a)
//   push_off      otherwise
//   pending       before the client has looked (server render and the first client frame): the push_off banner with
//                 its button disabled, in the same 72 px slot, so nothing moves when the real state arrives

export type PushUiState = "pending" | "push_off" | "enabled" | "denied" | "ios_install" | "unsupported" | "asking";

/** The design board's enum (V4SettingsNotifications) plus `asking` and `unsupported` (§4.10). */
export const PUSH_UI_STATES = ["push_off", "enabled", "denied", "ios_install", "unsupported", "asking"] as const satisfies readonly PushUiState[];

export interface PushEnv {
  ios: boolean;
  standalone: boolean;
  serviceWorker: boolean;
  pushManager: boolean;
  notification: boolean;
  permission: NotificationPermission | null;
}

export interface PushFacts {
  /** This browser's subscription exists (`pushManager.getSubscription()` non-null). */
  subscribed: boolean;
  /** The server lists that subscription (ME-9a endpoint hash), and it is not disabled. */
  known: boolean;
  /** A permission request of this tab is open. */
  asking: boolean;
}

export function pushStateOf(env: PushEnv | null, facts: PushFacts): PushUiState {
  if (!env) return "pending";
  if (env.ios && (!env.standalone || !env.pushManager)) return "ios_install";
  if (!env.serviceWorker || !env.pushManager || !env.notification) return "unsupported";
  if (env.permission === "denied") return "denied";
  if (facts.asking) return "asking";
  if (env.permission === "granted" && facts.subscribed && facts.known) return "enabled";
  return "push_off";
}

/** Push switches are usable only while this device can receive (the board: `pDis: !pushOk`). */
export function pushSwitchesEnabled(state: PushUiState): boolean {
  return state === "enabled";
}

/** Permission granted but this browser has no subscription, or one the server does not know: subscribe again quietly. */
export function needsSilentResubscribe(
  env: PushEnv | null,
  facts: Pick<PushFacts, "subscribed" | "known">,
  listLoaded: boolean,
  /** The member turned push off on this device (dismissals.ts `pushOffHere`): never undo that quietly. */
  pushOffHere = false,
): boolean {
  if (!env || !listLoaded || pushOffHere) return false;
  if (env.ios && !env.standalone) return false;
  if (!env.serviceWorker || !env.pushManager || !env.notification) return false;
  return env.permission === "granted" && (!facts.subscribed || !facts.known);
}

type NavigatorLike = { serviceWorker?: unknown; userAgent: string; maxTouchPoints?: number; standalone?: boolean };
type WindowLike = {
  PushManager?: unknown;
  Notification?: { permission: NotificationPermission };
  matchMedia?: (q: string) => { matches: boolean };
};

/** iPhone, iPod or iPad, including iPadOS Safari's desktop user agent (a Mac with touch points). */
export function isIosUserAgent(ua: string, maxTouchPoints: number): boolean {
  if (/iPhone|iPod|iPad/.test(ua)) return true;
  return /Macintosh/.test(ua) && maxTouchPoints > 1;
}

/** The browser facts (client only; the server has none, so it renders `pending`). */
export function readPushEnv(nav: NavigatorLike, win: WindowLike): PushEnv {
  let standalone = nav.standalone === true;
  try {
    standalone = standalone || Boolean(win.matchMedia?.("(display-mode: standalone)").matches);
  } catch {
    // matchMedia unavailable: keep navigator.standalone.
  }
  const notification = typeof win.Notification === "function" || (typeof win.Notification === "object" && win.Notification !== null);
  return {
    ios: isIosUserAgent(nav.userAgent, nav.maxTouchPoints ?? 0),
    standalone,
    serviceWorker: "serviceWorker" in nav && Boolean(nav.serviceWorker),
    pushManager: "PushManager" in win && Boolean(win.PushManager),
    notification,
    permission: notification ? (win.Notification?.permission ?? null) : null,
  };
}
