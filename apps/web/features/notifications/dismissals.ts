// The Notifications dismissals in `localStorage rc:dismissed:v1` (phase-10 plan §4.10 time-zone banner [Keep],
// §4.11 prompt "Not now"; P11 keeps its install snooze in the same document): 30 days each. The document is read and
// merged, never replaced, so the other keys in it survive this module's writes. Pure over a KV; dismissals.test.ts.

export const DISMISSED_KEY = "rc:dismissed:v1";
export const NOTIF_DISMISS_MS = 30 * 24 * 60 * 60 * 1000;

type KV = Pick<Storage, "getItem" | "setItem">;

export type NotifDismissals = {
  /** The pre-permission prompt's automatic entry points stay closed until then ("Not now"). */
  notifPromptSnoozeUntil?: number;
  /** "Your device is in X. Reminders use Y." stays hidden until then for this pair ([Keep]). */
  tzKeep?: { device: string; stored: string; until: number };
  /**
   * "Turn off on this device": the member switched push off here while the browser permission stays granted, so the
   * silent re-subscribe (plan §5.2) must not undo it. Cleared by the next subscribe (Enable push). No expiry.
   */
  pushOffHere?: boolean;
};

function readDoc(store: KV | null): Record<string, unknown> {
  try {
    const raw = store?.getItem(DISMISSED_KEY);
    if (!raw) return {};
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeDoc(store: KV | null, doc: Record<string, unknown>): void {
  try {
    store?.setItem(DISMISSED_KEY, JSON.stringify(doc));
  } catch {
    // Storage blocked (private mode): the dismissal lasts for this page.
  }
}

export function readNotifDismissals(store: KV | null): NotifDismissals {
  const doc = readDoc(store);
  const out: NotifDismissals = {};
  if (typeof doc.notifPromptSnoozeUntil === "number" && Number.isFinite(doc.notifPromptSnoozeUntil)) out.notifPromptSnoozeUntil = doc.notifPromptSnoozeUntil;
  const tz = doc.tzKeep as { device?: unknown; stored?: unknown; until?: unknown } | undefined;
  if (tz && typeof tz.device === "string" && typeof tz.stored === "string" && typeof tz.until === "number") {
    out.tzKeep = { device: tz.device, stored: tz.stored, until: tz.until };
  }
  if (doc.pushOffHere === true) out.pushOffHere = true;
  return out;
}

/** "Not now" in the prompt: no automatic prompt for 30 days. */
export function snoozeNotifPrompt(store: KV | null, now: number): void {
  writeDoc(store, { ...readDoc(store), notifPromptSnoozeUntil: now + NOTIF_DISMISS_MS });
}

/** Whether an automatic entry point (first review, first bank add) may show the prompt now. */
export function notifPromptAllowed(store: KV | null, now: number): boolean {
  const until = readNotifDismissals(store).notifPromptSnoozeUntil;
  return until === undefined || now >= until;
}

/** Records (true) or clears (false) "Turn off on this device" (see NotifDismissals.pushOffHere). */
export function markPushOffHere(store: KV | null, on: boolean): void {
  const doc = readDoc(store);
  if (on) doc.pushOffHere = true;
  else delete doc.pushOffHere;
  writeDoc(store, doc);
}

/** [Keep] on the time-zone banner: hidden for 30 days for this device/stored pair. */
export function keepTimeZone(store: KV | null, device: string, stored: string, now: number): void {
  writeDoc(store, { ...readDoc(store), tzKeep: { device, stored, until: now + NOTIF_DISMISS_MS } });
}

/** The banner shows when the zones differ, the stored zone is not the silent default `UTC`, and no [Keep] covers it. */
export function showTimeZoneMismatch(opts: { device: string | null; stored: string; dismissals: NotifDismissals; now: number; same: (a: string, b: string) => boolean }): boolean {
  const { device, stored, dismissals, now, same } = opts;
  if (!device || stored === "UTC" || same(device, stored)) return false;
  const keep = dismissals.tzKeep;
  return !(keep && keep.device === device && keep.stored === stored && now < keep.until);
}
