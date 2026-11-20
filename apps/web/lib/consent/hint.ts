// The consent bar's pre-paint room (verify-2 UI M3: the bar mounting after load moved one-viewport pages, the landing at
// 150 % zoom by 0.066 against the plan's ≤ 0.05). An inline <head> script of the root layout, on NEXT_PUBLIC_CONSENT_BAR
// builds only. For a signed-out visitor without a valid rc_consent cookie (the bar will show) it sets
// html[data-rc-consent="bar"] and html[data-rc-consent-est] before the first paint; consent.css gives --consent-h the
// bar's height at that width (measured per width), so the page lays out with the bar's room from the start. The live
// bar then publishes its exact height inline and drops the estimate (components/consent/ConsentBar.tsx); when no bar
// shows after all (a board route on a phone, a choice from another tab), ConsentRoot gives the room back.
// Signed-in visitors are left alone: their stored choice may be adopted, and the app shell reserves its own room
// (components/consent/ConsentAppSeed.tsx).
import { ANON_ID_RE, CONSENT_COOKIE } from "./cookie";

export const CONSENT_EST_ATTR = "data-rc-consent-est";

/** A valid rc_consent value, as parseConsent reads it (v1, three flags, seconds, anonId). */
export const CONSENT_VALUE_RE = new RegExp(`^v1:[01]:[01]:[01]:\\d+:${ANON_ID_RE.source.slice(1, -1)}$`);

export const CONSENT_HINT_SCRIPT =
  '(function(){try{var c=document.cookie.split(";"),i=0,k,v,q,ok=false,signed=false;' +
  'for(;i<c.length;i++){q=c[i].indexOf("=");if(q<1)continue;k=c[i].slice(0,q).trim();v=c[i].slice(q+1).trim();' +
  `if(k=="${CONSENT_COOKIE}"){try{v=decodeURIComponent(v)}catch(e){}if(${CONSENT_VALUE_RE.toString()}.test(v))ok=true}` +
  'else if((k=="__client_uat"||k.indexOf("__client_uat_")==0)&&/^\\d+$/.test(v)&&+v>0)signed=true}' +
  'if(ok||signed)return;var d=document.documentElement;d.setAttribute("data-rc-consent","bar");' +
  `d.setAttribute("${CONSENT_EST_ATTR}","")}catch(e){}})()`;
