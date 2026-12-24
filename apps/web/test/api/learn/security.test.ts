/**
 * Phase-08 plan §11 (security, privacy, paywall and authorisation) as static rules over the P8 endpoint registry and
 * the P8 source tree. The behaviour behind each rule is proven on Postgres by authz.contract.int.test.ts and the
 * route contract suites (catalog, legend-games, lessons, drill); this file keeps a new route or a new component from
 * breaking a rule silently.
 *
 *   public vs member   every CAT-* read is `auth: public`, GET, a `public-*` cache tier, a strict query; every LRN-*
 *                      route is `auth: member` + `no-store`; ADM-* `admin`; INT-R `internal` and listed in
 *                      INTERNAL_ROUTE_IDS
 *   ownership          no P8 route takes a user id (path or query)
 *   abuse              every member/admin/internal write has `maxBodyBytes`; the member writes share P5's
 *                      `train-write` bucket; no P8 limiter window is longer than 60 s (AP-11)
 *   content integrity  no `dangerouslySetInnerHTML` in the P8 source except JSON-LD through `safeJsonLd`
 *   spoilers           no client file of P8 imports the server-only play DTO (`getPositionForPlay`)
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { rateLimitsOf, type EndpointDef } from "@repo/contracts/http/endpoint";
import { catalogEndpoints, learnEndpoints } from "@repo/contracts/http/registry";
import { INTERNAL_ROUTE_IDS } from "@/lib/auth/internal";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const catalog = Object.values(catalogEndpoints) as EndpointDef[];
const learn = Object.values(learnEndpoints) as EndpointDef[];
const all = [...catalog, ...learn];

/** Keys of a zod object schema (zod 4 `shape`), or []. */
function keysOf(schema: unknown): string[] {
  const shape = (schema as { shape?: Record<string, unknown> } | undefined)?.shape;
  return shape ? Object.keys(shape) : [];
}

/** True for a zod 4 strict object (unknown keys rejected). */
function isStrict(schema: unknown): boolean {
  const r = (schema as { safeParse?: (v: unknown) => { success: boolean } } | undefined)?.safeParse?.({ __unknown_key__: "1" });
  return r !== undefined && r.success === false;
}

function walk(dir: string, out: string[] = []): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

/** The P8 source (OWNERS.yml p08 web globs that hold UI and route code). */
const P8_DIRS = [
  // Since the merge with Phase 11 the rest of app/(marketing) and components/marketing are Phase 11's (its own
  // rules: test/security/p11-*.test.ts); Phase 8's public pages are the (learn) group, its chrome components/learn.
  "app/(marketing)/(learn)",
  "app/(app)/learn",
  "app/(app)/play/legend",
  "app/api/learn",
  "app/api/catalog",
  "app/api/positions",
  "app/api/legends",
  "app/api/openings",
  "app/dev/ui/learn",
  "components/learn",
  "features/learn",
  "features/legend-practice",
  "lib/learn",
  "lib/catalog",
].map((d) => path.join(WEB, d));
const files = P8_DIRS.flatMap((d) => walk(d));

describe("P8 security rules (plan §11)", () => {
  it("found the P8 endpoints and source", () => {
    assert.ok(catalog.length >= 8, `catalog endpoints: ${catalog.length}`);
    assert.equal(learn.length, 4, "LRN-1…3 and the native lesson read");
    assert.ok(files.length >= 60, `P8 source files: ${files.length}`);
  });

  it("CAT-* reads are public GETs with a public cache tier and a strict query", () => {
    for (const e of catalog.filter((x) => x.auth === "public")) {
      assert.equal(e.method, "GET", e.id);
      assert.match(String(e.cache), /^public-/, `${e.id}: ${String(e.cache)}`);
      if (e.query) assert.ok(isStrict(e.query), `${e.id}: the query rejects unknown keys`);
      assert.equal(rateLimitsOf(e).length, 0, `${e.id}: public reads are limited at the edge only (§11 Abuse)`);
    }
  });

  it("member routes are member + no-store; admin routes admin; INT-R internal and allow-listed", () => {
    for (const e of learn) {
      assert.equal(e.auth, "member", e.id);
      assert.equal(e.cache, "no-store", e.id);
    }
    const admin = catalog.filter((e) => e.path.startsWith("/api/admin/"));
    assert.ok(admin.length >= 2);
    for (const e of admin) {
      assert.equal(e.auth, "admin", e.id);
      assert.equal(e.cache, "no-store", e.id);
    }
    const internal = catalog.filter((e) => e.auth === "internal");
    assert.deepEqual(internal.map((e) => e.id), ["learn.revalidate"]);
    for (const e of internal) assert.ok(INTERNAL_ROUTE_IDS.has(e.id), `${e.id} in INTERNAL_ROUTE_IDS`);
    for (const e of all) assert.ok(["public", "member", "admin", "internal"].includes(String(e.auth)), `${e.id}: ${String(e.auth)}`);
    for (const e of all.filter((x) => x.auth !== "public")) assert.doesNotMatch(String(e.cache), /^public-/, `${e.id}: no CDN tier off a public route`);
  });

  it("no P8 route takes a user id (ownership comes from the session)", () => {
    for (const e of all) {
      const keys = [...keysOf(e.params), ...keysOf(e.query), ...(e.path.match(/\{(\w+)\}/g) ?? [])].map((k) => k.replace(/[{}]/g, "").toLowerCase());
      for (const k of keys) assert.doesNotMatch(k, /^(user|userid|userref|member|memberid|uid)$/, `${e.id}: ${k}`);
    }
  });

  it("writes carry maxBodyBytes; member writes use train-write; no limiter window above 60 s (AP-11)", () => {
    for (const e of all.filter((x) => x.method !== "GET")) {
      assert.ok(typeof e.maxBodyBytes === "number" && e.maxBodyBytes > 0 && e.maxBodyBytes <= 65_536, `${e.id}: maxBodyBytes ${e.maxBodyBytes}`);
    }
    for (const e of learn.filter((x) => x.method === "POST")) {
      assert.deepEqual(rateLimitsOf(e).map((r) => r.bucket), ["train-write"], e.id);
    }
    for (const e of all) for (const r of rateLimitsOf(e)) assert.ok(r.windowSec <= 60, `${e.id} ${r.bucket}: ${r.windowSec} s`);
  });

  it("no dangerouslySetInnerHTML in the P8 source except JSON-LD through safeJsonLd", () => {
    const bad: string[] = [];
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (line.includes("dangerouslySetInnerHTML") && !/dangerouslySetInnerHTML=\{\{\s*__html:\s*safeJsonLd\(/.test(line)) bad.push(`${path.relative(WEB, f)}:${i + 1}`);
      });
    }
    assert.deepEqual(bad, []);
  });

  it("no client module of P8 imports the server-only play DTO (the legend move never reaches a bundle)", () => {
    const bad = files.filter((f) => {
      const src = readFileSync(f, "utf8");
      return /^\s*["']use client["']/m.test(src) && /positions-play|getPositionForPlay/.test(src);
    });
    assert.deepEqual(bad.map((f) => path.relative(WEB, f)), []);
  });
});
