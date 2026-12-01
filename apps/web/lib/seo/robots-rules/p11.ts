// Phase 11 robots.txt rules (phase-11 plan §3 `app/robots.ts` row, §11 "Test hooks"; owner WP-B). Pure data.
//
// The auth, system and offline pages are never worth a crawl (they are per-visitor or ops screens); the marketing
// pages, the blog and /licenses stay open. Applied only on NEXT_PUBLIC_PUBLIC_V3 builds: with the switch off the
// robots.txt is byte-for-byte today's (interface check R0.1). A non-production v3 build disallows everything in
// app/robots.ts (dev and preview sites are never indexed).
import { PUBLIC_V3 } from "@/lib/p11/switches";
import type { RobotsRuleSet } from "./index";

export const P11_DISALLOW: readonly string[] = [
  "/sign-in",
  "/sign-up",
  "/reset-password",
  "/sso-callback",
  "/offline",
  "/maintenance",
  "/too-many-requests",
];

export const rules: RobotsRuleSet = PUBLIC_V3 ? { disallow: P11_DISALLOW } : {};
