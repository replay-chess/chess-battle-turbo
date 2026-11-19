import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CAT_READS, LEARN_PAGES, judge, parseArgs, type Answer } from "./learn-cache";

const page = (cache: string | undefined, extra: Record<string, string> = {}): Answer => ({ status: 200, headers: { "x-vercel-cache": cache, "x-nextjs-cache": cache, ...extra } });
const cat = (extra: Record<string, string> = {}): Answer => ({
  status: 200,
  headers: { "x-vercel-cache": "HIT", "vercel-cache-tag": "legends", "server-timing": 'dbq;desc="0"', "cache-control": "public, s-maxage=31536000", ...extra },
});

describe("learn-cache judge", () => {
  it("passes a MISS then HIT page and a warm CAT-* read", () => {
    assert.deepEqual(judge("/legends", page("MISS"), page("HIT"), { local: false }), []);
    assert.deepEqual(judge("/api/legends", cat({ "x-vercel-cache": "MISS" }), cat(), { local: false }), []);
  });

  it("fails a second MISS, a cookie, Vary: Cookie, a missing tag, a DB read once warm and a private tier", () => {
    assert.match(judge("/legends", page("MISS"), page("MISS"), { local: false }).join("\n"), /expected HIT/);
    assert.match(judge("/legends", page("HIT", { "set-cookie": "__session=x" }), page("HIT"), { local: false }).join("\n"), /sets a cookie/);
    const bad = judge("/api/openings", cat(), cat({ vary: "Cookie", "vercel-cache-tag": "", "server-timing": 'dbq;desc="2"', "cache-control": "private, no-store" }), { local: false }).join("\n");
    for (const m of [/Vary: Cookie/, /no Vercel-Cache-Tag/, /dbq/, /not a public tier/]) assert.match(bad, m);
  });

  it("--local reads x-nextjs-cache on pages and no cache header on CAT-* (route handlers)", () => {
    assert.deepEqual(judge("/openings", page("STALE"), page("HIT"), { local: true }), []);
    assert.deepEqual(judge("/api/legends", cat({ "x-vercel-cache": "" }), cat({ "x-vercel-cache": "" }), { local: true }), []);
  });

  it("covers the 11 public pages and refuses production hosts", () => {
    assert.equal(LEARN_PAGES.length, 11);
    assert.ok(CAT_READS.every((p) => p.startsWith("/api/")));
    assert.throws(() => parseArgs(["--base", "https://www.playchess.tech"]), /never production/);
    assert.deepEqual(parseArgs(["--base", "http://localhost:3805/", "--local"]), { base: "http://localhost:3805", local: true });
  });
});
