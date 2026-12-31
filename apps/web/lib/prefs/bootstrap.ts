// The pre-paint preferences bootstrap (phase-10 plan §5.2 "Store seeding", §13 WP2.3 "no theme/board flash"). The
// (app) layout renders <PrefsBootstrap/> (./PrefsBootstrap.tsx) for a signed-in member with `account-v3` on; its inline
// <script> runs while the HTML streams, before the board or any themed surface paints:
//
//   1. When the browser's cookie `rc_pv` (`<userRef>.<version>`) differs from the server's `prefsVersion`, the script
//      carries the server's document (≤ 4 KB) and writes it into `localStorage['rc:prefs:v1']` (keeping this tab's
//      unsent leaves); otherwise it carries only the member's ref (~60 bytes) and trusts localStorage.
//   2. It applies the board, pieces, motion and dim attributes on `<html>` from the same table as ./apply-css.ts, and
//      the theme class (`dark`/`light`, `color-scheme`), writing next-themes' key so React agrees after hydration.
//
// Everything is wrapped in try/catch: blocked storage or an old browser leaves the CSS defaults, never an error.
// Pure (string building), so it is unit-tested by evaluating the script against a fake document.
import { PREFS_VERSION_COOKIE } from "@repo/contracts/http/preferences.plain";
import type { PlayPrefs } from "@repo/contracts/http/preferences";
import { PREF_ATTRS, THEME_STORAGE_KEY } from "./apply-css";
import { PREFS_STORAGE_KEY } from "./storage-key";
import type { SectionPrefs } from "./store";

/** The cookie value the client writes after it adopts a server version (WEB/lib/prefs/PrefsRoot.tsx). */
export function prefsCookieValue(userRef: string, version: number): string {
  return `${userRef}.${version}`;
}

/** Whether the server must inline its document (the browser's copy is missing, older, or another member's). */
export function needsInlineDoc(cookie: string | undefined | null, userRef: string, version: number): boolean {
  return cookie !== prefsCookieValue(userRef, version);
}

/** `Set-Cookie`-free client write: one year, whole site, Lax (it only tells the server which version is cached). */
export function prefsCookieString(userRef: string, version: number): string {
  return `${PREFS_VERSION_COOKIE}=${encodeURIComponent(prefsCookieValue(userRef, version))}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** The document the script may carry. */
export interface InlinePrefs {
  version: number;
  updatedAt: string | null;
  sections: SectionPrefs;
  play: PlayPrefs;
}

/** JSON safe inside a <script> element (no `</script>`, no line separators). */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(new RegExp(String.fromCharCode(0x2028), "g"), "\\u2028")
    .replace(new RegExp(String.fromCharCode(0x2029), "g"), "\\u2029");
}

/** The inline script's source. */
export function bootstrapScript(userRef: string, inline: InlinePrefs | null): string {
  const doc = inline
    ? {
        v: inline.version,
        t: inline.updatedAt,
        s: inline.sections,
        p: inline.play,
      }
    : null;
  return (
    `(function(){try{` +
    `var K=${scriptJson(PREFS_STORAGE_KEY)},U=${scriptJson(userRef)},D=${scriptJson(doc)},A=${scriptJson(PREF_ATTRS)},T=${scriptJson(THEME_STORAGE_KEY)};` +
    `var ls=null;try{ls=window.localStorage}catch(x){}` +
    `var e=null;try{e=ls?JSON.parse(ls.getItem(K)||"null"):null}catch(x){}` +
    `if(!e||typeof e!=="object"||e.u!==U)e=null;` +
    `if(D&&(!e||!(e.version>=D.v))){` +
    `e={u:U,base:D.p||{},pending:(e&&e.pending)||{},version:D.v,updatedAt:D.t,sections:D.s,sectionsPending:(e&&e.sectionsPending)||{}};` +
    `try{ls&&ls.setItem(K,JSON.stringify(e))}catch(x){}}` +
    `if(!e||!e.sections)return;` +
    `var s=e.sections,p=e.sectionsPending||{},de=document.documentElement;` +
    `var get=function(sec,leaf){var q=p[sec];if(q&&q[leaf]!==undefined)return q[leaf];return s[sec]?s[sec][leaf]:undefined};` +
    `for(var i=0;i<A.length;i++){var v=get(A[i][1],A[i][2]);` +
    `if(typeof v==="boolean")v=v?"on":"off";` +
    `if(typeof v==="string"&&/^[a-z0-9-]{1,24}$/.test(v))de.setAttribute(A[i][0],v)}` +
    `var th=get("appearance","theme");` +
    `if(th==="light"||th==="dark"||th==="system"){` +
    `var dk=th==="dark"||(th==="system"&&!!(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches));` +
    `de.classList.remove("light","dark");de.classList.add(dk?"dark":"light");de.style.colorScheme=dk?"dark":"light";` +
    `try{ls&&ls.setItem(T,th)}catch(x){}}` +
    `}catch(x){}})();`
  );
}
