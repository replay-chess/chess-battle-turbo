// fix-r7 (staging run 9: a FULL load of /train/bank started ~0.4 s after a grade click painted the counts from before
// the grade for ~1 s). A page load can overtake the grade it follows: the attempt is still in the outbox (its POST was
// in flight when the page went away, or is waiting to be sent), so the server render reads the bank without it. The
// (app) layout's inline script marks <html data-outbox-pending> before the first paint when the outbox hint says this
// member has queued attempts; `[data-outbox-sensitive]` elements (the numbers a grade moves) stay hidden while it is
// set. useOutboxSync clears it once the mount flush was answered and the training reads it made stale came back (the
// read-your-writes the page waits for), or when nothing was queued; the script clears it by itself after 8 s.
import type { QueryClient } from "@tanstack/react-query";

export const OUTBOX_PENDING_ATTR = "data-outbox-pending";
/** The script's own fallback: never hide the numbers longer than this. */
export const OUTBOX_PENDING_MAX_MS = 8_000;

/** The inline script for `userRef` (the outbox hint key is `rc.outbox.<userRef>`, lib/offline/outbox.ts hintKey). */
export function outboxPendingScript(userRef: string): string {
  const key = JSON.stringify(`rc.outbox.${userRef}`).replace(/</g, "\\u003c");
  return `(function(){try{if(Number(localStorage.getItem(${key})||"0")>0){var d=document.documentElement;d.setAttribute("${OUTBOX_PENDING_ATTR}","");setTimeout(function(){d.removeAttribute("${OUTBOX_PENDING_ATTR}")},${OUTBOX_PENDING_MAX_MS})}}catch(e){}})();`;
}

let fallback: ReturnType<typeof setTimeout> | null = null;

/**
 * fix-r8 (A4, staging 59201199: a link click to the Weakness Profile right after a grade painted the old puzzle rating
 * for ~330 ms): the same mark from the tab itself, the moment a graded attempt is queued, so a CLIENT navigation that
 * overtakes the grade's answer hides the grade-sensitive numbers too (the inline script covers full loads only).
 * Cleared like the script's mark: once the answer was applied and the training reads settled, or after the cap.
 */
export function markOutboxPending(): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute(OUTBOX_PENDING_ATTR, "");
  if (fallback) clearTimeout(fallback);
  fallback = setTimeout(clearOutboxPendingMark, OUTBOX_PENDING_MAX_MS);
}

export function clearOutboxPendingMark(): void {
  if (fallback) clearTimeout(fallback);
  fallback = null;
  if (typeof document !== "undefined") document.documentElement.removeAttribute(OUTBOX_PENDING_ATTR);
}

export function outboxPendingMarked(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute(OUTBOX_PENDING_ATTR);
}

/** The training reads a grade makes stale (bank, today, home, profile). */
function isTrainingRead(key: readonly unknown[]): boolean {
  return key[0] === "train" || key[0] === "home";
}

/** Resolves once no training read is fetching (checked every 50 ms), or after `maxMs`. */
export async function trainingReadsSettled(qc: QueryClient, maxMs = 5_000, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  const until = Date.now() + maxMs;
  // One tick first: the answer's handler starts its refetches synchronously, a mounted list's may start a tick later.
  await wait(0);
  while (Date.now() < until && qc.isFetching({ predicate: (q) => isTrainingRead(q.queryKey) }) > 0) await wait(50);
}
