// The in-game Board settings sheet is URL-addressable (phase-10 plan §4.0 "Modals", §4.19, D19): `?modal=board-settings`
// pushed with history.pushState, so Back closes it and the game never unmounts. Next keeps useSearchParams in step
// with pushState/replaceState only for entries it does not own: the state passed must be null (an entry carrying
// Next's own `__NA` state is taken as an internal navigation and the router's URL is not updated).
export const BOARD_SETTINGS_MODAL = "board-settings";

/** The URL with `modal` set (or removed with null), keeping the path, the other params and the hash. */
export function withModal(href: string, modal: string | null): string {
  const url = new URL(href, "http://x");
  if (modal) url.searchParams.set("modal", modal);
  else url.searchParams.delete("modal");
  const q = url.searchParams.toString();
  return `${url.pathname}${q ? `?${q}` : ""}${url.hash}`;
}

let pushedHere = false;

/** Whether this tab pushed the entry the sheet is open on (Back closes it then). */
export function boardSettingsPushed(): boolean {
  return pushedHere;
}

export function openBoardSettings(): void {
  if (typeof window === "undefined") return;
  pushedHere = true;
  window.history.pushState(null, "", withModal(window.location.href, BOARD_SETTINGS_MODAL));
}

/** Back when the sheet was pushed in this tab; otherwise drop the param in place. */
export function closeBoardSettings(pushed: boolean = pushedHere): void {
  if (typeof window === "undefined") return;
  pushedHere = false;
  if (pushed) window.history.back();
  else window.history.replaceState(null, "", withModal(window.location.href, null));
}
