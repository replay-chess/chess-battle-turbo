// Text fit checks for the device suites (fix-r4, staging 2026-12-15: Home at 768 × 723 had "CONTINUE · TODAY" over the
// greeting, "Review 7 · About 5 min" and "Quick Match · 5+3" spilling out of their buttons, and tile labels overlapping
// each other). Pure page-side measuring: every line box of visible text under a root, clipped by the scroll regions and
// clipping boxes it sits in.
//   textOverlaps   two lines of different text nodes drawn over each other
//   textOutsideBox a line drawn outside its control (button, link styled as a button, [role=button]) or outside the
//                  nearest bordered box (cards, tiles, chips) it belongs to
import type { Page } from "@playwright/test";
import { expect } from "../helpers";

export type TextFitReport = { overlaps: string[]; outside: string[] };

/** Measures the text under `root` (default the app's main region). */
export async function measureTextFit(page: Page, root = "[data-rc-main]"): Promise<TextFitReport> {
  return page.evaluate((rootSel) => {
    const rootEl = document.querySelector(rootSel);
    if (!rootEl) return { overlaps: [`root ${rootSel} not found`], outside: [] };
    type R = { l: number; t: number; r: number; b: number };
    const clipOf = (el: Element): R | null => {
      let c: R = { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity };
      for (let a: Element | null = el; a && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== "visible" || cs.overflowY !== "visible" || cs.contain.includes("paint")) {
          const p = a.getBoundingClientRect();
          c = { l: Math.max(c.l, p.left), t: Math.max(c.t, p.top), r: Math.min(c.r, p.right), b: Math.min(c.b, p.bottom) };
        }
      }
      return c.r > c.l && c.b > c.t ? c : null;
    };
    const cut = (a: R, c: R): R | null => {
      const r = { l: Math.max(a.l, c.l), t: Math.max(a.t, c.t), r: Math.min(a.r, c.r), b: Math.min(a.b, c.b) };
      return r.r - r.l > 1 && r.b - r.t > 1 ? r : null;
    };
    const shown = (el: Element) => {
      if (el.closest("[inert], [aria-hidden='true'], .sr-only, [data-rc-allow-overflow], [data-nextjs-toast], [role=dialog]")) return false;
      for (let a: Element | null = el; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
      }
      return true;
    };
    const label = (s: string) => s.trim().replace(/\s+/g, " ").slice(0, 40);
    const lines: { node: Text; el: Element; text: string; rect: R; raw: R }[] = [];
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      if (!n.data.trim() || !n.parentElement || !shown(n.parentElement)) continue;
      const clip = clipOf(n.parentElement);
      if (!clip) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const q of range.getClientRects()) {
        if (q.width < 2 || q.height < 2) continue;
        const raw = { l: q.left, t: q.top, r: q.right, b: q.bottom };
        const rect = cut(raw, clip);
        if (rect) lines.push({ node: n, el: n.parentElement, text: label(n.data), rect, raw });
      }
    }
    const overlaps: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const a = lines[i]!;
        const b = lines[j]!;
        if (a.node === b.node) continue;
        const x = cut(a.rect, b.rect);
        // Line boxes of neighbouring lines may touch by a pixel or two (tight line-heights): a real overlap is more.
        if (x && x.r - x.l > 2 && x.b - x.t > 3) overlaps.push(`"${a.text}" over "${b.text}"`);
      }
    }
    const outside: string[] = [];
    const boxed = (el: Element): Element | null => {
      for (let a: Element | null = el; a && a !== rootEl.parentElement; a = a.parentElement) {
        if (a.matches("button, [role=button], a[class*='btn'], a[data-slot=button], .hm-card, .hm-tile, .hm-stat")) return a;
        const cs = getComputedStyle(a);
        if (["Top", "Right", "Bottom", "Left"].every((s) => parseFloat(cs.getPropertyValue(`border-${s.toLowerCase()}-width`)) > 0)) return a;
      }
      return null;
    };
    for (const ln of lines) {
      const box = boxed(ln.el);
      if (!box) continue;
      const p = box.getBoundingClientRect();
      // the line as the scroll regions around it show it, the box itself aside (a list row scrolled past its card's
      // edge inside the card's own list is not out of the card; text the box itself clips still counts)
      let r: R | null = ln.raw;
      for (let a: Element | null = ln.el; a && r && a !== document.documentElement; a = a.parentElement) {
        if (a === box) continue;
        const cs = getComputedStyle(a);
        if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
        const c = a.getBoundingClientRect();
        r = cut(r, { l: c.left, t: c.top, r: c.right, b: c.bottom });
      }
      if (!r) continue;
      // ellipsized text is clipped on purpose inside its own box
      if (r.l < p.left - 1 || r.r > p.right + 1 || r.t < p.top - 1 || r.b > p.bottom + 1) {
        if (getComputedStyle(ln.el).textOverflow === "ellipsis") continue;
        outside.push(`"${ln.text}" outside ${box.tagName.toLowerCase()}${box.getAttribute("data-testid") ? `[${box.getAttribute("data-testid")}]` : ""} (${Math.round(r.l)},${Math.round(r.t)}–${Math.round(r.r)},${Math.round(r.b)} vs ${Math.round(p.left)},${Math.round(p.top)}–${Math.round(p.right)},${Math.round(p.bottom)})`);
      }
    }
    return { overlaps: [...new Set(overlaps)].slice(0, 20), outside: [...new Set(outside)].slice(0, 20) };
  }, root);
}

/** Fails with the overlapping lines and the lines drawn outside their box. */
export async function expectTextFits(page: Page, what: string, root?: string): Promise<void> {
  const r = await measureTextFit(page, root);
  expect(r.overlaps, `${what}: text lines drawn over each other`).toEqual([]);
  expect(r.outside, `${what}: text outside its button or card`).toEqual([]);
}
