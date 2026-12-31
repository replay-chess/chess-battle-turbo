// Touch targets on touch layouts (fix-r4, staging 2026-12-15 m6): every interactive element a member can tap on a
// coarse-pointer screen has a hit area of at least 44 × 44 px (WCAG 2.5.5; the DS README's "hit targets ≥ 44 px"),
// measured as the drawn box grown by a `tap-target`-style ::after, then cut by the scroll regions and clipping boxes
// around it (an overflow: hidden ancestor clips the hit area too). The visual size is free: only the hit area counts.
//
// Allowed, with the reason (TOUCH_ALLOW): inline text links inside running text (WCAG 2.5.8's inline exception: the
// target's size is constrained by the line-height of the sentence). An element scrolled partly out of its region is
// skipped (its hit area is cut by the region, not by its design); off-screen and hidden elements are skipped.
import type { Page } from "@playwright/test";
import { expect } from "../helpers";

/** Interactive elements. */
const SEL =
  'a[href], button, [role="button"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], input:not([type="hidden"]), select, textarea, summary';

/** Reasons an element may be smaller, by selector (matched with Element.matches). */
export const TOUCH_ALLOW: { selector: string; reason: string }[] = [
  { selector: "p a[href], li > p a[href], [data-rc-prose] a[href], .prose a[href]", reason: "inline text link inside a paragraph (WCAG 2.5.8 inline exception)" },
  { selector: "[data-nextjs-toast] *, nextjs-portal *", reason: "Next.js dev overlay, not the app" },
];

export type TouchMiss = { name: string; w: number; h: number };

export async function measureTouchTargets(page: Page, root = "body", min = 44): Promise<TouchMiss[]> {
  return page.evaluate(
    ({ root, min, sel, allow }) => {
      const scope = document.querySelector(root);
      if (!scope) return [{ name: `root ${root} not found`, w: 0, h: 0 }];
      const out: { name: string; w: number; h: number }[] = [];
      const allowed = (el: Element) => allow.some((a) => el.matches(a));
      for (const el of scope.querySelectorAll<HTMLElement>(sel)) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.pointerEvents === "none") continue;
        if (el.closest("[inert], [aria-hidden='true'], .sr-only")) continue;
        if (el.matches("input[type=radio], input[type=checkbox]") && el.closest("label")) continue; // the label is the target
        if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
        // the hit box: the drawn box, grown by an absolutely positioned ::after or ::before (SubNav's ::after is its
        // underline, so its hit area is a ::before)
        let hit = { l: r.left, t: r.top, r: r.right, b: r.bottom };
        for (const pseudo of ["::after", "::before"]) {
          const ps = getComputedStyle(el, pseudo);
          if (ps.content === "none" || ps.position !== "absolute") continue;
          const px = (v: string) => parseFloat(v) || 0;
          hit = { l: Math.min(hit.l, r.left + px(ps.left)), t: Math.min(hit.t, r.top + px(ps.top)), r: Math.max(hit.r, r.right - px(ps.right)), b: Math.max(hit.b, r.bottom - px(ps.bottom)) };
        }
        // cut by every clipping ancestor; an element partly scrolled out of its region is skipped
        let partly = false;
        for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX === "visible" && s.overflowY === "visible") continue;
          const c = a.getBoundingClientRect();
          if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5) partly = true;
          hit = { l: Math.max(hit.l, c.left), t: Math.max(hit.t, c.top), r: Math.min(hit.r, c.right), b: Math.min(hit.b, c.bottom) };
        }
        if (partly) continue;
        const w = hit.r - hit.l;
        const h = hit.b - hit.t;
        if (w >= min - 0.5 && h >= min - 0.5) continue;
        if (allowed(el)) continue;
        const name = (el.getAttribute("aria-label") || el.getAttribute("data-testid") || el.textContent || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
        out.push({ name, w: Math.round(w), h: Math.round(h) });
      }
      return out;
    },
    { root, min, sel: SEL, allow: TOUCH_ALLOW.map((a) => a.selector) },
  );
}

/** Fails with every interactive element whose hit area is under 44 × 44 px on a coarse-pointer screen. */
export async function expectTouchTargets(page: Page, what: string, root = "body"): Promise<void> {
  const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
  expect(coarse, `${what}: a touch layout (coarse pointer)`).toBe(true);
  const miss = await measureTouchTargets(page, root);
  expect(miss.map((m) => `${m.name} ${m.w}×${m.h}`), `${what}: hit areas under 44 × 44 px`).toEqual([]);
}
