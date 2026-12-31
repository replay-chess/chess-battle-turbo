// Old URLs on the new site (phase-13 plan §12.3 `redirects.spec.ts`, §8.7): 12 URLs sampled from the URL inventory
// (3 openings, 3 legends, /analysis/x, /profile/x, /try/x, /position/x, /game/x and the apex) each reach the class
// the launch variant allows for its group, in one hop. The classifier and the pass rule are url-parity.ts's own
// (`classify`, `passes`), so this spec and the full parity run can never disagree.
//
// Inventory: REPO/launch/url-inventory.json (the live one, built by the owner at T-10 d) when present, else the
// SYNTHETIC local one (launch/url-inventory.local.json, from the rc-p13 catalogue). Requests go through Playwright's
// request context (no redirects followed, the Vercel bypass header when set), at most one request per 200 ms.
import { existsSync } from "node:fs";
import path from "node:path";
import {
  classify,
  DEFAULT_CANONICAL_HOST,
  DOCUMENT_ACCEPT,
  LIVE_INVENTORY,
  LOCAL_INVENTORY,
  NON_DOCUMENT_ACCEPT,
  passes,
  RateLimiter,
  readInventory,
  type Getter,
  type InventoryEntry,
} from "../../scripts/launch/url-parity";
import { readVariantFile, REPO_ROOT } from "../../scripts/launch/lib/variant";
import { variantOf } from "./lib/variant-tags";
import { baseUrl, expect, isLoopbackUrl, targetHost, test } from "./lib/target";

const inventoryFile = existsSync(path.join(REPO_ROOT, LIVE_INVENTORY)) ? LIVE_INVENTORY : LOCAL_INVENTORY;
const inventory = readInventory(path.join(REPO_ROOT, inventoryFile));

function spread<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items;
  return Array.from({ length: n }, (_, i) => items[Math.round((i * (items.length - 1)) / (n - 1))]!);
}

/** The plan's 12: 3 openings, 3 legends, one of each legacy page kind, the apex. */
function sample(urls: readonly InventoryEntry[]): InventoryEntry[] {
  const of = (group: string) => urls.filter((u) => u.group === group);
  const one = (group: string) => {
    const hit = of(group)[0];
    if (!hit) throw new Error(`the inventory has no ${group} URL`);
    return hit;
  };
  const apex = urls.find((u) => u.path === "/");
  if (!apex) throw new Error("the inventory has no apex URL");
  return [
    ...spread(of("sitemap-openings"), 3),
    ...spread(of("sitemap-legends"), 3),
    one("legacy-analysis"),
    one("legacy-profile"),
    one("legacy-try"),
    one("legacy-position"),
    one("legacy-game"),
    apex,
  ];
}

const SAMPLE = sample(inventory.urls);
// A loopback target is a local build on the Clerk DEVELOPMENT instance, which answers every cookieless document request
// with its handshake redirect; like url-parity's --clerk-dev, the local run sends the wildcard Accept instead. A live
// target (production Clerk instance) gets the crawler's document Accept.
const ACCEPT = isLoopbackUrl(baseUrl()) ? NON_DOCUMENT_ACCEPT : DOCUMENT_ACCEPT;
const allowed = readVariantFile(variantOf()).urlClasses;

test.describe(`old URLs (${inventoryFile}, ${SAMPLE.length} sampled)`, { tag: ["@prod-smoke", "@smoke-public"] }, () => {
  test("the sample has the plan's 12 URLs", () => {
    expect(SAMPLE).toHaveLength(12);
  });

  for (const entry of SAMPLE) {
    test(`${entry.path} (${entry.group}) → ${allowed[entry.group]?.join(" | ") ?? "nothing allowed"}`, async ({ request }) => {
      const limiter = new RateLimiter(5);
      const get: Getter = async (url) => {
        await limiter.take();
        const res = await request.get(url.href, { maxRedirects: 0, headers: { accept: ACCEPT }, failOnStatusCode: false });
        const type = res.headers()["content-type"] ?? "";
        const html = res.status() === 200 && /html/i.test(type) ? await res.text() : null;
        return { status: res.status(), location: res.headers()["location"] ?? null, html };
      };
      const base = new URL(baseUrl());
      const outcome = await classify(entry, base, get, {
        // A loopback production-mode build answers like production (permanent redirects); only a non-production
        // build may answer 307 where 308 is due, and the smoke never targets one.
        temporaryOk: false,
        canonicalHosts: [DEFAULT_CANONICAL_HOST, targetHost(), ...(isLoopbackUrl(baseUrl()) ? [base.host] : [])],
      });
      const detail = `${outcome.cls}: ${outcome.hops.map((h) => `${h.status} ${h.url}`).join(" → ")}${outcome.problems.length ? ` (${outcome.problems.join("; ")})` : ""}`;
      expect(passes(outcome, allowed, entry), detail).toBe(true);
      expect(outcome.hops.length, `at most one redirect hop: ${detail}`).toBeLessThanOrEqual(2);
    });
  }
});
