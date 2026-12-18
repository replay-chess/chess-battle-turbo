// fix-r9 item 1 (staging c2ef30cd: a legend game resigned and reloaded at once painted the server's in-progress screen
// first, 30 of 30 locally with the game's writes ~1 s late): the server render of a bot game is the server's last
// checkpoint, which can be behind this device (moves since the checkpoint, a resign whose `complete` has not landed).
// The device's journal decides after hydration (useLocalGame resume). Until then the game's screen is hidden when the
// journal is newer than the server render (a pending end, or a higher rev), so the stale position never paints:
//   - an inline script (server render, before the screen's markup) marks <html data-rc-bot-resuming>;
//   - the controller's resume clears it (and the script clears it by itself after RESUME_GUARD_MAX_MS).
import { journalKey } from "@repo/game-core/local/journal";

export const RESUME_GUARD_ATTR = "data-rc-bot-resuming";
/** Never hide the screen longer than this (a resume that never runs). */
export const RESUME_GUARD_MAX_MS = 3_000;

/** The inline script for game `ref` rendered by the server at `rev`. */
export function resumeGuardScript(ref: string, rev: number): string {
  const key = JSON.stringify(journalKey(ref)).replace(/</g, "\\u003c");
  const r = Number.isFinite(rev) ? Math.trunc(rev) : 0;
  return `(function(){try{var j=JSON.parse(localStorage.getItem(${key})||"null");if(j&&(j.pendingComplete||Number(j.rev)>${r})){var d=document.documentElement;d.setAttribute("${RESUME_GUARD_ATTR}","");setTimeout(function(){d.removeAttribute("${RESUME_GUARD_ATTR}")},${RESUME_GUARD_MAX_MS})}}catch(e){}})();`;
}

export function clearResumeGuard(): void {
  if (typeof document !== "undefined") document.documentElement.removeAttribute(RESUME_GUARD_ATTR);
}
