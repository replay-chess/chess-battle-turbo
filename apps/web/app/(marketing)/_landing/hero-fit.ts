// The landing hero while the first-visit cookie card or bar is up (review round 3, brief b; plan
// S1 + S21 "the card never covers a board or the primary actions"; boards V3iPhoneLanding, V3iPhoneCookie).
//
// The card floats at the bottom (consent.css) and the page reserves its height below the content, so anything can be
// scrolled clear of it. What the first screen shows depends on how much room is left above the card, which depends on
// the device, the zoom and the text's wrapping, so it is measured, once before the first paint (an inline script right
// after the hero, HERO_FIT_SCRIPT) and again by the HeroFit island on a client navigation, a resize and whenever the
// card's height or presence changes:
//   fit    the h1, the lead, the actions and a board of at least 200 px fit above the card: the board takes the room
//          that is left (never less than 200 px, never more than the column);
//   below  the text and the actions fit, a 200 px board does not: the board starts at the bottom of the first screen
//          (scrolled into view, it is clear of the card thanks to the page's reserved room);
//   tight  not even the text and the actions fit (a short phone at 150 % zoom): the actions come first, under the
//          navigation, then the text; the board starts below the first screen;
//   none   (iPad portrait, desktop) everything fits.
// From 900 px (desktop, iPad landscape, 125–150 % zoom) the bar is fixed at the bottom and the text column is centred:
// when its bottom would sit under the bar, `tight` puts the actions first in the column, which starts at the top.
// Phones put the actions before the board while the card is up (V3iPhoneLanding's order returns once it is answered).
// Until the decision is made the hero is drawn invisible (hero-fit.css): Chromium records a layout shift against a
// frame it rendered before the script ran, even one it never presented (the reorder counted 0.09–0.34 of CLS); an
// element that was invisible cannot shift. Every path of the script sets the attribute, so the hero always appears.
// The attribute and the custom properties live on <html> (like the consent hint's), so React never sees them. The
// decision is taken once per screen (the inline script, or HeroFit on a client navigation) and again only when the
// width changes or the card comes or goes, never because a font or the bar's measured height arrived (HERO_FIT_SLACK).
export const HERO_FIT_ATTR = "data-rc-hero-fit";
/** The smallest readable hero board (verify-2 UI M2: about 100 px on a 667 px phone was not). */
export const HERO_MIN_BOARD_PX = 200;
/** Below this width the hero is the phone column; up to WIDE_PX the iPad portrait grid. */
export const HERO_PHONE_MAX_PX = 640;
export const HERO_WIDE_PX = 900;
/**
 * Headroom in every "does it fit" test: the decision is taken before the web fonts arrive (the fallback's lines can
 * be shorter) and with the bar's estimated height, and it is never revisited for those (a late flip moved the page:
 * CLS 0.09–0.22 at 150 % zoom). 10 % of the text plus 24 px covers both.
 */
export const HERO_FIT_SLACK = { ratio: 1.1, px: 24 } as const;
const grow = (h: number) => h * HERO_FIT_SLACK.ratio + HERO_FIT_SLACK.px;

export type HeroFitMode = "fit" | "below" | "tight" | "none";

export type HeroFitInput = {
  layout: "phone" | "tablet" | "wide";
  /** Room between the hero content's top and the card's or bar's top. */
  avail: number;
  /** Phone: the text and the action block (+ the gap). Tablet: the text block (its actions inside). Wide: the text column. */
  above: number;
  gap: number;
  /** Phone: the caption under the board. Tablet: the whole figure. Wide: the hero's height (the column is centred). */
  figure: number;
};

/** The pure decision (hero-fit.test.ts). Every input is a height that does not depend on the decision (no loop). */
export function heroFitMode(i: HeroFitInput): HeroFitMode {
  const above = grow(i.above);
  if (i.layout === "phone") {
    if (above + i.gap + HERO_MIN_BOARD_PX + i.figure <= i.avail) return "fit";
    return above <= i.avail ? "below" : "tight";
  }
  if (i.layout === "tablet") {
    if (above + i.gap + i.figure <= i.avail) return "none";
    return above <= i.avail ? "below" : "tight";
  }
  // Wide: the text column is centred in the hero; its bottom must stay above the bar, else the actions go first.
  return (i.figure + above) / 2 <= i.avail ? "none" : "tight";
}

/**
 * The measuring function, as source: the inline script runs it before the first paint; HeroFit evaluates the same
 * text (one implementation). Self-contained ES5; never throws. While the hero is not rendered yet (a streamed page can
 * hold it in a hidden container until its boundary is swapped in), it tries again on the next animation frames, which
 * still run before that frame's paint, instead of deciding on zero heights (that decision was corrected after the
 * paint: CLS 0.09–0.22 at 150 % zoom).
 */
export const HERO_FIT_FN = `function m(n){if(typeof document==="undefined")return;var d=document.documentElement,mode="none";
function done(v){if(d.getAttribute("${HERO_FIT_ATTR}")!==v)d.setAttribute("${HERO_FIT_ATTR}",v)}
try{var s=document.querySelector("[data-rc-hero]");
if(d.getAttribute("data-rc-consent")!=="bar"){if(d.hasAttribute("${HERO_FIT_ATTR}"))d.removeAttribute("${HERO_FIT_ATTR}");return}
if(!s)return done(mode);
if(!s.getClientRects().length){if((n|0)<120){requestAnimationFrame(function(){m((n|0)+1)});return}return done(mode)}
var w=innerWidth,lay=w<${HERO_PHONE_MAX_PX}?"phone":w<${HERO_WIDE_PX}?"tablet":"wide",t=s.querySelector("[data-rc-hero-text]"),c=s.querySelector("[data-rc-hero-cta]"),f=s.querySelector("[data-rc-hero-figure]"),cap=s.querySelector("[data-rc-hero-caption]");
if(!t||!f)return done(mode);
function set(k,v){if(d.style.getPropertyValue(k)!==v)d.style.setProperty(k,v)}
var cs=getComputedStyle(s),gap=parseFloat(cs.rowGap)||0,top=s.getBoundingClientRect().top+(window.scrollY||0)+(lay==="wide"?0:parseFloat(cs.paddingTop)||0);
var ch=parseFloat(getComputedStyle(d).getPropertyValue("--consent-h"))||0,above=t.offsetHeight+(lay==="phone"&&c?gap+c.offsetHeight:0),avail=innerHeight-ch-top,fig=lay==="phone"?(cap?cap.offsetHeight:0):lay==="tablet"?f.offsetHeight:s.offsetHeight;
var g=above*${HERO_FIT_SLACK.ratio}+${HERO_FIT_SLACK.px};
if(lay==="phone"){mode=g+gap+${HERO_MIN_BOARD_PX}+fig<=avail?"fit":g<=avail?"below":"tight"}else if(lay==="tablet"){mode=g+gap+fig<=avail?"none":g<=avail?"below":"tight"}else{mode=(fig+g)/2<=avail?"none":"tight"}
var fb=f.getBoundingClientRect(),push=Math.max(0,Math.ceil(innerHeight-(fb.top+(window.scrollY||0)-(parseFloat(getComputedStyle(f).marginTop)||0))+8));
set("--rc-hero-push",push+"px");set("--rc-hero-top",top+"px");set("--rc-hero-above",above+"px");set("--rc-hero-gap",gap+"px");set("--rc-hero-caption",(lay==="phone"?fig:0)+"px")}catch(e){}
done(mode)}`;

/** The inline script placed right after the hero: decides before the first paint. */
export const HERO_FIT_SCRIPT = `(${HERO_FIT_FN.replace(/\n/g, "")})(0)`;
