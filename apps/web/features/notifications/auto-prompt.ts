// The pre-permission prompt's automatic entry points (phase-10 plan §4.11; verify-1 M6): after the member's first
// review completes (`review_complete`), after their first Mistake Bank add (`bank_add`) and from P9's challenge
// "Tell me when they join" (`challenge`). Each asks `maybeOpenNotifPrompt(entry)`; the prompt opens (the same
// `?modal=notif-prompt` URL Settings uses, hosted app-wide by <NotifPromptHost/>) only when all hold:
//   - a host is mounted (it is only while `account-v3` is on: flag off → never);
//   - this browser can ask (Notification API, permission still "default"; an iPhone outside the Home Screen app gets
//     the prompt's install-first state, which is what it needs);
//   - for the two automatic moments only (`review_complete`, `bank_add`; plan: "once after the first review completes
//     or the first bank add"): no "Not now" in the last 30 days (dismissals.ts `notifPromptAllowed`), and neither
//     moment has opened it on this device before (`rc:notif-auto:v1`). The challenge entry is the member's own click
//     ("Tell me when they join"), so it opens whenever the browser can still ask;
//   - for the same two moments: no in-app navigation is on its way. The prompt's pushState reaches Next's patch, and the
//     router then drops the pending navigation (lib/navigation/replace-url.ts, fix-r30): "Start drill" did nothing when
//     the frame of a bank add arrived between the click and the runner's page (CI run 53246538382, weakness/drill.spec).
//     Nothing is marked as shown, so the next such moment asks.
// Pure over injected browser facts; auto-prompt.test.ts pins every rule.
import type { NotifPromptEntry } from "@repo/contracts/http/notifications.plain";
import { navWatch } from "@/lib/shell/nav-watch";
import { notifPromptAllowed } from "./dismissals";
import { openNotifPrompt } from "./prompt-url";

export const AUTO_PROMPT_KEY = "rc:notif-auto:v1";
export type AutoEntry = Exclude<NotifPromptEntry, "settings">;

type KV = Pick<Storage, "getItem" | "setItem">;

let hosts = 0;
const hostListeners = new Set<() => void>();
/** <NotifPromptHost/> registers itself while mounted (returns the unregister function). */
export function registerNotifPromptHost(): () => void {
  hosts += 1;
  for (const fn of hostListeners) fn();
  return () => {
    hosts = Math.max(0, hosts - 1);
    for (const fn of hostListeners) fn();
  };
}

/**
 * Calls `fn` whenever a prompt host mounts or unmounts. The app-wide host loads after hydration (a lazy island), so a
 * page that asks `canOfferNotifPrompt()` in its first effect sees no host yet (verify-2 TQ7: the challenge page's "Tell
 * me when they join" never appeared); it asks again here.
 */
export function onNotifPromptHostChange(fn: () => void): () => void {
  hostListeners.add(fn);
  return () => {
    hostListeners.delete(fn);
  };
}

export interface AutoPromptEnv {
  hostMounted: boolean;
  /** `Notification.permission`, or null without the API. */
  permission: NotificationPermission | null;
  /** iPhone/iPad Safari outside the Home Screen app (no Notification API there): the install-first state applies. */
  iosBrowser: boolean;
  /** An in-app navigation has started and not yet landed. */
  navigating: boolean;
  store: KV | null;
  now: number;
}

function shownEntries(store: KV | null): Record<string, number> {
  try {
    const raw = store?.getItem(AUTO_PROMPT_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** Whether `entry` may open the prompt now (see the header). */
export function autoPromptAllowed(entry: AutoEntry, env: AutoPromptEnv): boolean {
  if (!env.hostMounted) return false;
  if (env.permission === null ? !env.iosBrowser : env.permission !== "default") return false;
  if (entry === "challenge") return true;
  if (env.navigating) return false;
  if (!notifPromptAllowed(env.store, env.now)) return false;
  return typeof shownEntries(env.store).auto !== "number";
}

/** Whether the challenge page may offer "Tell me when they join" (this browser can still be asked). */
export function canOfferNotifPrompt(): boolean {
  return typeof window !== "undefined" && autoPromptAllowed("challenge", browserEnv(Date.now()));
}

export function markAutoPromptShown(entry: AutoEntry, store: KV | null, now: number): void {
  if (entry === "challenge") return;
  try {
    store?.setItem(AUTO_PROMPT_KEY, JSON.stringify({ ...shownEntries(store), auto: now, [entry]: now }));
  } catch {
    // Storage blocked: the prompt may be asked again on this device.
  }
}

function browserEnv(now: number): AutoPromptEnv {
  let store: KV | null = null;
  try {
    store = window.localStorage;
  } catch {
    store = null;
  }
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches === true;
  const permission = typeof Notification === "undefined" ? null : Notification.permission;
  return { hostMounted: hosts > 0, permission, iosBrowser: ios && !standalone, navigating: navWatch()?.pending() != null, store, now };
}

/** Opens the prompt for an automatic entry point when the rules allow it; returns whether it opened. */
export function maybeOpenNotifPrompt(entry: AutoEntry): boolean {
  if (typeof window === "undefined") return false;
  const now = Date.now();
  const env = browserEnv(now);
  if (!autoPromptAllowed(entry, env)) return false;
  markAutoPromptShown(entry, env.store, now);
  openNotifPrompt(entry);
  return true;
}
