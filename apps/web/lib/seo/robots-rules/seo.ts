// seo-r1 (2026-12-24, public-site SEO audit): the signed-in app pages no list named. Middleware sends a signed-out
// crawler from each of them to /sign-in (route classes `signed_in` / `member`), so a crawl only spends budget on
// redirects; the public pages (legends, openings, blog, /tournaments, /t/, /s/, /p/, /profile/<ref>) stay crawlable. On the v3 site
// only (NEXT_PUBLIC_PUBLIC_V3), as P11's list, so a switch-off robots.txt stays exactly as it was.
import { PUBLIC_V3 } from "@/lib/p11/switches";
import type { RobotsRuleSet } from "./index";

export const SEO_DISALLOW: readonly string[] = [
  "/home",
  "/coach",
  "/membership",
  // Exactly /profile (the signed-in profile): /profile/<ref> is a public profile page.
  "/profile$",
  "/settings",
  "/train",
  "/challenge",
  "/onboarding",
  "/checkout",
  "/u/",
  // The one-time unsubscribe links (a token in the URL; the page is noindex already).
  "/email/",
];

export const rules: RobotsRuleSet = PUBLIC_V3 ? { disallow: SEO_DISALLOW } : {};
