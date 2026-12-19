// `autojoin=1` only when this tab's own flow set it (verify-2 security 5; phase-12 plan §5.3 step 4). The gated CTAs
// (Sign In to Join, Renew and Join, Start Free Trial and Join) send the member away with a return URL that carries
// `autojoin=1`; a click on one of them arms a short-lived marker for that tournament in this tab's sessionStorage, and
// the join page joins on its own only when the marker is there (it is consumed). A bare link with `autojoin=1` from
// outside (a forum post, an email, another site) finds no marker: the page shows the normal Join button. sessionStorage
// is per tab and per origin and survives the round trip through sign-in and checkout in the same tab; a flow that
// ends in another tab finds no marker and falls back to the button, never to a join the member did not choose.
import { useEffect } from "react";

const KEY = "rc.tournaments.autojoin";
/** Long enough for a sign-in with email verification or a checkout; short enough that an old click never joins. */
export const AUTOJOIN_TTL_MS = 30 * 60_000;

type Marker = { slug: string; until: number };

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** The tournament slug a return URL with `autojoin=1` leads to (`/t/<slug>/join?…autojoin=1`, also URL-encoded inside a `redirect_url`). */
export function autojoinSlugOf(href: string): string | null {
  let s = href;
  for (let i = 0; i < 3 && /%2F|%3F|%3D|%26/i.test(s); i++) {
    try {
      s = decodeURIComponent(s);
    } catch {
      break;
    }
  }
  const m = /\/t\/([a-z0-9-]{1,100})\/join\?[^#\s]*\bautojoin=1\b/.exec(s);
  return m ? m[1]! : null;
}

/** Arms the marker for `slug` (a gated CTA was clicked in this tab). */
export function armAutojoin(slug: string, now = Date.now()): void {
  try {
    storage()?.setItem(KEY, JSON.stringify({ slug, until: now + AUTOJOIN_TTL_MS } satisfies Marker));
  } catch {
    // Storage blocked: the page shows the Join button instead (never a join without the marker).
  }
}

/** True once when this tab armed `slug` within the TTL; the marker is removed either way. */
export function takeAutojoin(slug: string, now = Date.now()): boolean {
  const s = storage();
  if (!s) return false;
  try {
    const raw = s.getItem(KEY);
    s.removeItem(KEY);
    if (!raw) return false;
    const m = JSON.parse(raw) as Partial<Marker>;
    return m.slug === slug && typeof m.until === "number" && now <= m.until;
  } catch {
    return false;
  }
}

/**
 * Arms the marker when a link to a gated flow with an `autojoin=1` return is clicked anywhere on the screen (capture
 * phase, before Next's Link navigates). Used by every screen that renders a gated CTA.
 */
export function useAutojoinArming(): void {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      const href = a?.getAttribute("href");
      if (!href || !href.includes("autojoin")) return;
      const slug = autojoinSlugOf(href);
      if (slug) armAutojoin(slug);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
}
