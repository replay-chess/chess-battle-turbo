// The pre-permission prompt is URL-addressable (phase-10 plan §4.0 "Modals", §4.11): `?modal=notif-prompt`, pushed
// with history.pushState so Back closes it (the same rule as the Board settings sheet: the state passed is null, so
// Next keeps useSearchParams in step). The entry point travels beside the URL for telemetry (`notif_prompt_shown`).
import type { NotifPromptEntry } from "@repo/contracts/http/notifications.plain";
import { withModal } from "@/features/settings/board-sheet-url";

export const NOTIF_PROMPT_MODAL = "notif-prompt";

let pushedHere = false;
let lastEntry: NotifPromptEntry = "settings";

export function notifPromptEntry(): NotifPromptEntry {
  return lastEntry;
}

export function openNotifPrompt(entry: NotifPromptEntry): void {
  if (typeof window === "undefined") return;
  lastEntry = entry;
  pushedHere = true;
  window.history.pushState(null, "", withModal(window.location.href, NOTIF_PROMPT_MODAL));
}

/** Back when this tab pushed the entry; otherwise (a deep link) drop the param in place. */
export function closeNotifPrompt(): void {
  if (typeof window === "undefined") return;
  const pushed = pushedHere;
  pushedHere = false;
  if (pushed) window.history.back();
  else window.history.replaceState(null, "", withModal(window.location.href, null));
}
