// Which chrome the static root 404 shows (phase-11 plan §4 S16 "Routes", D3): the page is built once and served from
// the CDN to everyone, so it carries BOTH chromes (the marketing top nav + compact footer, and the static app shell
// frame) and a pre-paint script picks one with an attribute on <html>:
//   data-rc-nf="member"  signed in AND the session's `md.entitled` claim is true → the app shell frame
//   data-rc-nf="in"      signed in, not a member → the marketing chrome with the signed-in header
//   data-rc-nf="out"     signed out → the marketing chrome
// CSS shows the shell frame only for "member", so a member never sees the marketing header flash. Display only: the
// claims are decoded, never verified (lib/auth/auth-hint.ts rules: the suffixed `__client_uat_*` / `__session_*`
// cookies win over the plain ones). The root layout's AUTH_HINT_SCRIPT sets `data-rc-auth` (in/out) the same way; this
// one adds the member distinction the 404 needs, inline in the page, before its chrome in the document.
import { CLIENT_UAT_COOKIE, SESSION_COOKIE, authHintFromCookies, clerkCookieValues, decodeJwtPayload, parseCookies } from "@/lib/auth/auth-hint";

export const NOT_FOUND_CHROME_ATTR = "data-rc-nf";
export type NotFoundChrome = "member" | "in" | "out";

/** The chrome for a `document.cookie` string (the script below computes the same). */
export function notFoundChromeFromCookies(cookieString: string | null | undefined): NotFoundChrome {
  if (!authHintFromCookies(cookieString).signedIn) return "out";
  for (const token of clerkCookieValues(parseCookies(cookieString), SESSION_COOKIE)) {
    const payload = decodeJwtPayload(token);
    if (!payload) continue;
    const md = payload.md as { entitled?: unknown } | null | undefined;
    return md && typeof md === "object" && md.entitled === true ? "member" : "in";
  }
  return "in";
}

/**
 * Inline ES5 (≈ 700 bytes), placed before the 404's chrome in the document so it runs before that chrome paints. Never
 * throws. `not-found-hint.test.ts` runs it against `notFoundChromeFromCookies` on the same cookie strings.
 */
export const NOT_FOUND_HINT_SCRIPT =
  '(function(){try{var c=document.cookie.split(";"),u=[],U=null,s=[],S=null,i=0,k,v,q,o="out",p,j;' +
  'for(;i<c.length;i++){q=c[i].indexOf("=");if(q<1)continue;k=c[i].slice(0,q).trim();v=c[i].slice(q+1).trim();' +
  `if(k=="${CLIENT_UAT_COOKIE}"){if(U===null)U=v}else if(k.indexOf("${CLIENT_UAT_COOKIE}_")==0&&k.length>${CLIENT_UAT_COOKIE.length + 1})u.push(v);` +
  `else if(k=="${SESSION_COOKIE}"){if(S===null)S=v}else if(k.indexOf("${SESSION_COOKIE}_")==0&&k.length>${SESSION_COOKIE.length + 1})s.push(v)}` +
  'if(!u.length&&U!==null)u=[U];if(!s.length&&S!==null)s=[S];' +
  'for(i=0;i<u.length;i++)if(/^\\d+$/.test(u[i])&&+u[i]>0)o="in";' +
  'if(o=="in")for(i=0;i<s.length;i++){try{v=decodeURIComponent(s[i]);}catch(e){}p=v.split(".");if(p.length!=3||!p[1]||!/^[A-Za-z0-9_-]*$/.test(p[1]))continue;' +
  'try{j=JSON.parse(atob(p[1].replace(/-/g,"+").replace(/_/g,"/")+"===".slice((p[1].length+3)%4)));}catch(e){continue}' +
  'if(!j||typeof j!="object"||j instanceof Array)continue;o=j.md&&typeof j.md=="object"&&j.md.entitled===true?"member":"in";break}' +
  `document.documentElement.setAttribute("${NOT_FOUND_CHROME_ATTR}",o)}catch(e){}})()`;
