"use client";

// Keeps the hero's first-visit layout (./hero-fit.ts) after the first paint: decides on a client navigation to `/` (the
// inline script runs only in the server HTML), and again on a width change or when the cookie card comes or goes.
// Renders nothing.
import { useLayoutEffect } from "react";
import { HERO_FIT_ATTR, HERO_FIT_FN } from "./hero-fit";

// One compiled copy of the shared source (the same text the inline script runs).
const measure = new Function(`return (${HERO_FIT_FN})`)() as (attempt?: number) => void;

export function HeroFit() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    // The inline script decided before the first paint: keep it (a font arriving must not move the page).
    if (!root.hasAttribute(HERO_FIT_ATTR)) measure(0);
    let width = window.innerWidth;
    let frame = 0;
    const again = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => measure(0));
    };
    // The card came or went (answered, deferred, another tab): decide again. Not when the attribute is only written
    // again with the same value (the live bar re-announces itself when it mounts).
    let shown = root.getAttribute("data-rc-consent");
    const mo = new MutationObserver(() => {
      const now = root.getAttribute("data-rc-consent");
      if (now === shown) return;
      shown = now;
      again();
    });
    mo.observe(root, { attributes: true, attributeFilter: ["data-rc-consent"] });
    // A rotation or a window resize; not the phone's URL bar showing and hiding (height only).
    const onResize = () => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      again();
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      mo.disconnect();
      window.removeEventListener("resize", onResize);
      root.removeAttribute(HERO_FIT_ATTR);
    };
  }, []);
  return null;
}
