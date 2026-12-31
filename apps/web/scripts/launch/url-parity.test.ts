/**
 * url-parity.ts (phase-13 plan §8.7, §12.1 `url-parity` row) against a local fixture server (127.0.0.1, port 0) that
 * plays every class: ok, moved, gated, chain (fail), soft404 (fail, both forms), gone (fail for sitemap URLs, allowed for
 * a documented removal), error; the Launch A rule (a catalogue URL that answers 200 on the same path passes, a 308 too);
 * GET only; 5 requests a second; the live inventory and live checks are refused without the owner's switches. Every
 * fetch is checked to stay on loopback.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { readVariantFile } from "./lib/variant";
import {
  applyRemovals,
  buildInventory,
  canonicalOf,
  hiddenLegendRemovals,
  classify,
  httpGetter,
  isNotFoundTemplate,
  legacyEntries,
  main,
  passes,
  RateLimiter,
  readInventory,
  serialiseInventory,
  sitemapLocs,
  syntheticRef,
  type CheckOptions,
  type InventoryEntry,
  type Io,
} from "./url-parity";

type Hit = { method: string; path: string; at: number };

const page = (title: string, canonical?: string, extra = "") =>
  `<!doctype html><html><head><title>${title}</title>${canonical ? `<link rel="canonical" href="${canonical}"/>` : ""}</head><body>${extra}</body></html>`;

let server: Server;
let origin = "";
const hits: Hit[] = [];

function route(req: IncomingMessage, res: ServerResponse): void {
  const u = new URL(req.url ?? "/", "http://fixture");
  hits.push({ method: req.method ?? "", path: u.pathname, at: Date.now() });
  const html = (status: number, body: string) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
  };
  const redirect = (status: number, location: string) => {
    res.writeHead(status, { location });
    res.end();
  };
  const p = u.pathname;
  switch (p) {
    case "/":
      return html(200, page("Replay Chess", "https://www.playchess.tech/"));
    case "/pricing":
      return html(200, page("Pricing | ReplayChess", "https://www.playchess.tech/pricing"));
    case "/openings/cold":
      return redirect(308, "/openings/sicilian-defence");
    case "/openings/sicilian-defence":
      return html(200, page("Sicilian Defence", "https://www.playchess.tech/openings/sicilian-defence"));
    case "/openings/temp":
      return redirect(307, `${origin.replace("127.0.0.1", "localhost")}/openings/sicilian-defence`);
    case "/openings/bad-canonical":
      return redirect(308, "/openings/french-defence");
    case "/openings/french-defence":
      return html(200, page("French Defence", "https://www.playchess.tech/openings/caro-kann"));
    case "/legends/a":
      return redirect(308, "/legends/b");
    case "/legends/b":
      return redirect(308, "/legends/c");
    case "/legends/c":
      return html(200, page("Legend", "https://www.playchess.tech/legends/c"));
    case "/profile/nobody":
      return html(200, page("Player Not Found | ReplayChess"));
    case "/position/soft":
      return html(200, page("x", undefined, '<div data-testid="nf-frame-marketing"></div>'));
    case "/try/x":
      return redirect(308, "/");
    case "/game/g1":
      return redirect(307, `http://localhost:${new URL(origin).port}/sign-in?redirect_url=${encodeURIComponent(`http://localhost:${new URL(origin).port}/game/g1`)}`);
    case "/game/lost":
      return redirect(307, "/sign-in?redirect_url=%2Fhome");
    case "/join/j1":
      return redirect(308, "/sign-in?redirect_url=%2Fjoin%2Fj1");
    case "/openings/removed":
      res.writeHead(410).end();
      return;
    case "/openings/moved-to-missing":
      return redirect(308, "/openings/nowhere");
    case "/analysis/boom":
      res.writeHead(500).end();
      return;
    case "/analysis/offsite":
      return redirect(308, "https://example.com/analysis/x");
    case "/clerk-dev-page":
      // A Clerk development instance: a cookieless document request goes to the dev-browser handshake.
      if ((req.headers.accept ?? "").startsWith("text/html")) return redirect(307, "https://example-slug.clerk.accounts.dev/v1/client/handshake?redirect_url=x");
      return html(200, page("Home", "https://www.playchess.tech/"));
    case "/sitemap.xml":
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(
        `<?xml version="1.0"?><urlset><url><loc>https://www.playchess.tech/</loc></url><url><loc>https://www.playchess.tech/pricing</loc></url><url><loc>https://www.playchess.tech/blog?a=1&amp;b=2</loc></url></urlset>`,
      );
      return;
    default:
      html(404, page("Page Not Found | ReplayChess", undefined, '<div data-testid="not-found-home"></div>'));
  }
}

const ioSink = () => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l) };
  return { io, out, err };
};

/** Every fetch of this file must stay on loopback. */
/** When the tool SENT each request (performance.now()): arrival at the fixture server also carries scheduling jitter. */
const sentAt: number[] = [];
const loopbackFetch: typeof fetch = async (input, init) => {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(href).hostname;
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(host), `non-loopback fetch attempted: ${host}`);
  sentAt.push(performance.now());
  return fetch(input, init);
};

const OPTS: CheckOptions = { temporaryOk: false, canonicalHosts: ["www.playchess.tech"] };
const EARLY = readVariantFile("early").urlClasses;
const LAUNCH_A = readVariantFile("launch-a").urlClasses;
const FULL = readVariantFile("full").urlClasses;

before(async () => {
  server = createServer(route);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function getter() {
  return httpGetter({ fetchImpl: loopbackFetch, limiter: new RateLimiter(1000) });
}

async function run(entry: InventoryEntry, opts: CheckOptions = OPTS, allowed = EARLY) {
  const o = await classify(entry, new URL(origin), getter(), opts);
  return { ...o, pass: passes(o, allowed, entry) };
}

describe("classes (§8.7 table)", () => {
  it("ok: 200 on the same path passes", async () => {
    const o = await run({ path: "/pricing", group: "sitemap-static" });
    assert.equal(o.cls, "ok");
    assert.equal(o.pass, true);
    assert.deepEqual(o.hops.map((h) => h.status), [200]);
  });

  it("moved: one 308 to a 200 page whose canonical equals the final URL passes", async () => {
    const o = await run({ path: "/openings/cold", group: "sitemap-openings" });
    assert.equal(o.cls, "moved");
    assert.deepEqual(o.problems, []);
    assert.equal(o.pass, true);
    assert.deepEqual(o.hops.map((h) => h.status), [308, 200]);
  });

  it("moved with a canonical that differs from the final URL fails", async () => {
    const o = await run({ path: "/openings/bad-canonical", group: "sitemap-openings" });
    assert.equal(o.cls, "moved");
    assert.equal(o.pass, false);
    assert.match(o.problems.join(), /canonical .*caro-kann/);
  });

  it("moved through a 307 fails, unless --temporary-ok (local non-production build), where it is counted", async () => {
    const strict = await run({ path: "/openings/temp", group: "sitemap-openings" });
    assert.equal(strict.cls, "moved");
    assert.equal(strict.pass, false);
    assert.match(strict.problems.join(), /temporary 307/);
    const local = await run({ path: "/openings/temp", group: "sitemap-openings" }, { ...OPTS, temporaryOk: true });
    assert.equal(local.pass, true);
    assert.equal(local.temporaryAccepted, true);
  });

  it("gated: a 307 to /sign-in that leads back to the same path passes for members-only legacy paths", async () => {
    const o = await run({ path: "/game/g1", group: "legacy-game" });
    assert.equal(o.cls, "gated");
    assert.equal(o.pass, true);
  });

  it("gated that loses the path, or a permanent redirect to sign-in, fails", async () => {
    const lost = await run({ path: "/game/lost", group: "legacy-game" });
    assert.equal(lost.cls, "gated");
    assert.equal(lost.pass, false);
    const permanent = await run({ path: "/join/j1", group: "legacy-join" });
    assert.equal(permanent.cls, "gated");
    assert.equal(permanent.pass, false);
    assert.match(permanent.problems.join(), /permanent 308/);
  });

  it("gated is not allowed for a catalogue URL", async () => {
    const o = await run({ path: "/game/g1", group: "sitemap-openings" });
    assert.equal(o.cls, "gated");
    assert.equal(o.pass, false);
  });

  it("chain: more than one hop always fails, and the second hop is followed to report where it ends", async () => {
    const o = await run({ path: "/legends/a", group: "sitemap-legends" });
    assert.equal(o.cls, "chain");
    assert.equal(o.pass, false);
    assert.deepEqual(o.hops.map((h) => h.status), [308, 308, 200]);
  });

  it("soft404: 200 with the not-found template fails (title and testid forms)", async () => {
    const t = await run({ path: "/profile/nobody", group: "legacy-profile" });
    assert.equal(t.cls, "soft404");
    assert.equal(t.pass, false);
    const d = await run({ path: "/position/soft", group: "legacy-position" });
    assert.equal(d.cls, "soft404");
    assert.equal(d.pass, false);
  });

  it("soft404: a redirect to / fails", async () => {
    const o = await run({ path: "/try/x", group: "legacy-try" });
    assert.equal(o.cls, "soft404");
    assert.equal(o.pass, false);
  });

  it("gone: 404/410 (also after one hop) fails for sitemap URLs, passes only for a documented removal", async () => {
    const missing = await run({ path: "/openings/never-existed", group: "sitemap-openings" });
    assert.equal(missing.cls, "gone");
    assert.equal(missing.pass, false);
    const viaHop = await run({ path: "/openings/moved-to-missing", group: "sitemap-openings" });
    assert.equal(viaHop.cls, "gone");
    assert.equal(viaHop.pass, false);
    const removed = await run({ path: "/openings/removed", group: "sitemap-openings", removal: "opening merged into another (owner, T-10 d)" });
    assert.equal(removed.cls, "gone");
    assert.equal(removed.pass, true);
  });

  it("error: a 5xx fails; a redirect to another host fails without being followed", async () => {
    const boom = await run({ path: "/analysis/boom", group: "legacy-analysis" });
    assert.equal(boom.cls, "error");
    assert.equal(boom.pass, false);
    const off = await run({ path: "/analysis/offsite", group: "legacy-analysis" });
    assert.equal(off.cls, "error");
    assert.match(off.problems.join(), /another host \(example\.com\)/);
    assert.equal(off.hops.length, 1);
  });
});

describe("Clerk development instance (local harness)", () => {
  it("a handshake redirect is reported by name, and not followed", async () => {
    const o = await run({ path: "/clerk-dev-page", group: "sitemap-static" });
    assert.equal(o.cls, "error");
    assert.match(o.problems.join(), /Clerk development-instance handshake/);
    assert.equal(o.hops.length, 1);
  });

  it("--clerk-dev sends a non-document Accept header, so the page answers as it does for a crawler in production", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "p13h-clerk-"));
    try {
      const file = path.join(dir, "inv.json");
      writeFileSync(file, serialiseInventory(buildInventory("local", [{ path: "/clerk-dev-page", group: "sitemap-static" }], "t")));
      const { io, out } = ioSink();
      assert.equal(await main(["check", "--base", origin, "--inventory", file, "--variant", "early", "--rate", "50"], { env: {}, io, fetchImpl: loopbackFetch }), 1);
      assert.equal(await main(["check", "--base", origin, "--inventory", file, "--variant", "early", "--rate", "50", "--clerk-dev"], { env: {}, io, fetchImpl: loopbackFetch }), 0, out.join("\n"));
      const { io: io2, err } = ioSink();
      const live = { LAUNCH_LIVE_READS: "1", LAUNCH_ALLOWED_HOSTS: "next.playchess.tech" };
      assert.equal(await main(["check", "--base", "https://next.playchess.tech", "--clerk-dev"], { env: live, io: io2, fetchImpl: loopbackFetch }), 2);
      assert.match(err.join(), /local harness only/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("variant rules", () => {
  it("Launch A: a catalogue URL that answers 200 on the same path passes, and a 308 is also accepted", async () => {
    const same = await run({ path: "/pricing", group: "sitemap-openings" }, OPTS, LAUNCH_A);
    assert.equal(same.cls, "ok");
    assert.equal(same.pass, true);
    const moved = await run({ path: "/openings/cold", group: "sitemap-openings" }, OPTS, LAUNCH_A);
    assert.equal(moved.cls, "moved");
    assert.equal(moved.pass, true);
    for (const g of ["sitemap-legends", "sitemap-openings"]) assert.deepEqual([...LAUNCH_A[g]!].sort(), ["moved", "ok"]);
  });

  it("Full and Early: a catalogue URL must move (uuid/cuid → slug 308); a 200 on the old path fails (verify-1 re-run N1: a build without LEARN_PUBLIC_V3)", async () => {
    for (const [name, classes] of [["early", EARLY], ["full", FULL]] as const) {
      for (const g of ["sitemap-legends", "sitemap-openings"]) assert.deepEqual([...classes[g]!], ["moved"], `${name} ${g}`);
      const same = await run({ path: "/pricing", group: "sitemap-openings" }, OPTS, classes);
      assert.equal(same.cls, "ok");
      assert.equal(same.pass, false, `${name}: the legacy catalogue page answering on its old path`);
      const moved = await run({ path: "/openings/cold", group: "sitemap-openings" }, OPTS, classes);
      assert.equal(moved.pass, true, name);
    }
  });

  it("chain and soft404 never pass, whatever a variant lists", () => {
    const allowEverything = { "sitemap-static": ["ok", "moved", "gated", "chain", "soft404", "gone"] };
    for (const cls of ["chain", "soft404", "error"] as const) {
      assert.equal(passes({ path: "/", group: "sitemap-static", cls, hops: [], problems: [] }, allowEverything, { path: "/", group: "sitemap-static" }), false);
    }
  });
});

describe("parsing helpers", () => {
  it("sitemap <loc> values are decoded", () => {
    assert.deepEqual(sitemapLocs("<urlset><url><loc> https://x/a?b=1&amp;c=2 </loc></url></urlset>"), ["https://x/a?b=1&c=2"]);
  });
  it("canonical is read whatever the attribute order", () => {
    assert.equal(canonicalOf('<link href="https://w/a" rel="canonical">'), "https://w/a");
    assert.equal(canonicalOf("<link rel='alternate' href='https://w/b'><link rel=canonical href=https://w/c>"), "https://w/c");
    assert.equal(canonicalOf("<link rel=icon href=/f.ico>"), null);
  });
  it("not-found template detection", () => {
    assert.equal(isNotFoundTemplate(page("This Game Doesn’t Exist · ReplayChess")), true);
    assert.equal(isNotFoundTemplate(page("Sicilian Defence")), false);
  });
  it("synthetic refs are cuid-shaped and stable", () => {
    assert.match(syntheticRef("tournament"), /^c[a-z0-9]{24}$/);
    assert.equal(syntheticRef("tournament"), syntheticRef("tournament"));
  });
  it("inventory serialisation round-trips, one URL per line, de-duplicated", () => {
    const inv = buildInventory(
      "local",
      [
        { path: "/a", group: "sitemap-static" },
        { path: "/a", group: "sitemap-openings" },
        ...legacyEntries({ analysis: { ref: "g" }, profile: { ref: "u" }, position: { ref: "p" }, game: { ref: "g" }, join: { ref: "g" }, tournament: { ref: "t", synthetic: true } }),
      ],
      "test",
    );
    const dir = mkdtempSync(path.join(tmpdir(), "p13h-inv-"));
    try {
      const f = path.join(dir, "inv.json");
      writeFileSync(f, serialiseInventory(inv));
      const back = readInventory(f);
      assert.equal(back.urls.length, 8);
      assert.equal(back.counts["sitemap-static"], 1);
      assert.deepEqual(back.urls.find((u) => u.group === "legacy-tournament"), { path: "/tournament/t", group: "legacy-tournament", synthetic: true });
      assert.ok(back.urls.some((u) => u.path === "/try/x"));
      assert.equal(readFileSync(f, "utf8").split("\n").filter((l) => l.startsWith('    {"path"')).length, 8);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rate and method", () => {
  it("RateLimiter spaces calls 200 ms apart at 5 a second (fake clock)", async () => {
    let now = 1_000;
    const waits: number[] = [];
    const rl = new RateLimiter(5, () => now, async (ms) => {
      waits.push(ms);
      now += ms;
    });
    for (let i = 0; i < 6; i++) await rl.take();
    assert.deepEqual(waits, [200, 200, 200, 200, 200]);
  });

  it("RateLimiter counts the next slot from when a call actually goes (late timer) and finishes an early one", async () => {
    let now = 1_000;
    const goes: number[] = [];
    const slips = [30, -5, 0]; // the first wait fires 30 ms late, the second 5 ms early (then waits the rest), the third on time
    const rl = new RateLimiter(5, () => now, async (ms) => {
      now += ms + (slips.length ? slips.shift()! : 0);
    });
    for (let i = 0; i < 4; i++) {
      await rl.take();
      goes.push(now);
    }
    for (let i = 1; i < goes.length; i++) assert.ok(goes[i]! - goes[i - 1]! >= 200, `${goes[i - 1]} → ${goes[i]}`);
    assert.deepEqual(goes, [1_000, 1_230, 1_430, 1_630]);
  });

  it("a check run sends GET only and stays at ≤ 5 requests a second on the wire", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "p13h-chk-"));
    try {
      const inv = buildInventory(
        "local",
        [
          { path: "/pricing", group: "sitemap-static" },
          { path: "/openings/cold", group: "sitemap-openings" },
          { path: "/game/g1", group: "legacy-game" },
          { path: "/", group: "sitemap-static" },
        ],
        "test",
      );
      const file = path.join(dir, "inv.json");
      writeFileSync(file, serialiseInventory(inv));
      const report = path.join(dir, "report.json");
      const start = hits.length;
      const sentStart = sentAt.length;
      const { io, out } = ioSink();
      const code = await main(["check", "--base", origin, "--inventory", file, "--variant", "early", "--report", report], { env: {}, io, fetchImpl: loopbackFetch, clock: () => performance.now() });
      assert.equal(code, 0, out.join("\n"));
      const mine = hits.slice(start);
      assert.equal(mine.length, 5); // 4 URLs + one hop
      assert.ok(mine.every((h) => h.method === "GET"));
      // The limiter never lets two requests go less than 200 ms apart on its own clock (performance.now here); each send
      // gets 10 ms slack for OS preemption between that decision and the call, and the whole run must take (n-1) × 200 ms.
      const sent = sentAt.slice(sentStart);
      assert.equal(sent.length, mine.length);
      for (let i = 1; i < sent.length; i++) assert.ok(sent[i]! - sent[i - 1]! >= 190, `requests ${i - 1}→${i} sent only ${(sent[i]! - sent[i - 1]!).toFixed(1)} ms apart`);
      assert.ok(sent.at(-1)! - sent[0]! >= (sent.length - 1) * 200 - 10, `${sent.length} requests sent in ${(sent.at(-1)! - sent[0]!).toFixed(0)} ms`);
      const r = JSON.parse(readFileSync(report, "utf8")) as { failures: number; total: number; byGroup: Record<string, Record<string, number>> };
      assert.equal(r.failures, 0);
      assert.equal(r.total, 4);
      assert.equal(r.byGroup["sitemap-openings"]?.moved, 1);
      assert.match(out.at(-1)!, /0 failures among 4 URLs/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a failing check exits 1 and names the URL", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "p13h-chk-"));
    try {
      const file = path.join(dir, "inv.json");
      writeFileSync(file, serialiseInventory(buildInventory("local", [{ path: "/legends/a", group: "sitemap-legends" }], "t")));
      const { io, out } = ioSink();
      const code = await main(["check", "--base", origin, "--inventory", file, "--variant", "early", "--rate", "50"], { env: {}, io, fetchImpl: loopbackFetch });
      assert.equal(code, 1);
      assert.ok(out.some((l) => l.startsWith("FAIL /legends/a [sitemap-legends] chain")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("inventory and guards", () => {
  it("inventory --local: the local server's sitemap + the old sitemap forms + the legacy samples", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "p13h-loc-"));
    try {
      const out = path.join(dir, "inv.json");
      const rows: Record<string, { v: string }[]> = {
        legends: [{ v: "clegend0000000000000000001" }],
        openings: [{ v: "copening000000000000000001" }, { v: "copening000000000000000002" }],
        game_analyses: [{ v: "cgame0000000000000000000001" }],
        users: [{ v: "cuser0000000000000000000001" }],
        chess_positions: [{ v: "cpos00000000000000000000001" }],
        tournaments: [],
      };
      const db = {
        $queryRawUnsafe: async <T>(sql: string) => {
          const table = Object.keys(rows).find((t) => sql.includes(` ${t} `) || sql.includes(` ${t}\n`) || sql.endsWith(` ${t}`) || sql.includes(`JOIN ${t}`));
          return (table ? rows[table] : []) as T;
        },
      };
      const { io, out: lines } = ioSink();
      const code = await main(["inventory", "--local", "--base", origin, "--out", out], { env: {}, io, fetchImpl: loopbackFetch, openDb: async () => ({ db, close: async () => {} }) });
      assert.equal(code, 0, lines.join("\n"));
      const inv = readInventory(out);
      assert.equal(inv.source, "local");
      assert.equal(inv.synthetic, true);
      assert.deepEqual(
        inv.urls.filter((u) => u.group === "sitemap-static").map((u) => u.path),
        ["/", "/pricing", "/blog?a=1&b=2"],
      );
      assert.deepEqual(inv.urls.filter((u) => u.group === "sitemap-openings").map((u) => u.path), ["/openings/copening000000000000000001", "/openings/copening000000000000000002"]);
      assert.equal(inv.urls.find((u) => u.group === "legacy-tournament")?.synthetic, true);
      assert.equal(inv.urls.find((u) => u.group === "legacy-game")?.path, "/game/cgame0000000000000000000001");
      assert.ok(lines.some((l) => l.includes("synthetic refs")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("inventory --local refuses a non-loopback --base", async () => {
    const { io, err } = ioSink();
    const code = await main(["inventory", "--local", "--base", "https://www.playchess.tech"], { env: {}, io, fetchImpl: loopbackFetch });
    assert.equal(code, 2);
    assert.match(err.join(), /loopback/);
  });

  it("inventory --live is refused without LAUNCH_LIVE_READS=1 and the listed host; nothing is fetched", async () => {
    let fetched = 0;
    const counting: typeof fetch = async (...a) => {
      fetched++;
      return loopbackFetch(...a);
    };
    for (const env of [{}, { LAUNCH_LIVE_READS: "1" }, { LAUNCH_ALLOWED_HOSTS: "www.playchess.tech" }, { LAUNCH_LIVE_READS: "1", LAUNCH_ALLOWED_HOSTS: "next.playchess.tech" }]) {
      const { io, err } = ioSink();
      const code = await main(["inventory", "--live", "--samples", "/nonexistent.json"], { env, io, fetchImpl: counting });
      assert.equal(code, 2, JSON.stringify(env));
      assert.match(err.join(), /refusing/);
    }
    assert.equal(fetched, 0);
  });

  it("check refuses a live host without the switches, --temporary-ok on a live host, and > 5 req/s on a live host", async () => {
    const live = { LAUNCH_LIVE_READS: "1", LAUNCH_ALLOWED_HOSTS: "next.playchess.tech" };
    const cases: [string[], Record<string, string>, RegExp][] = [
      [["check", "--base", "https://next.playchess.tech"], {}, /LAUNCH_LIVE_READS=1/],
      [["check", "--base", "https://next.playchess.tech", "--temporary-ok"], live, /local harness only/],
      [["check", "--base", "https://next.playchess.tech", "--rate", "6"], live, /above 5/],
      [["check", "--base", "http://127.0.0.1:1/x"], {}, /origin/],
    ];
    for (const [argv, env, re] of cases) {
      const { io, err } = ioSink();
      const code = await main(argv, { env, io, fetchImpl: loopbackFetch });
      assert.equal(code, 2, argv.join(" "));
      assert.match(err.join(), re);
    }
  });
});

describe("documented removals of hidden legends (verify-1 plan-completeness F5)", () => {
  it("hiddenLegendRemovals: under the production minimum and no lesson, inactive, or hidden → a reason; listed legends none", async () => {
    const rows = [
      { ref: "cvisible000000000000000001", positions: 12, lessons: 0, active: true, visible: true },
      { ref: "clessononly000000000000001", positions: 2, lessons: 1, active: true, visible: true },
      { ref: "cthin0000000000000000000001", positions: 3, lessons: 0, active: true, visible: true },
      { ref: "chidden00000000000000000001", positions: 20, lessons: 0, active: true, visible: false },
      { ref: "cinactive000000000000000001", positions: 20, lessons: 0, active: false, visible: true },
    ];
    const db = { $queryRawUnsafe: async () => rows } as never;
    const m = await hiddenLegendRemovals(db, 8);
    assert.deepEqual([...m.keys()].sort(), ["chidden00000000000000000001", "cinactive000000000000000001", "cthin0000000000000000000001"]);
    assert.match(m.get("cthin0000000000000000000001")!, /3 positions < 8 and no lesson/);
    assert.equal((await hiddenLegendRemovals(db, 1)).has("cthin0000000000000000000001"), false, "dev/test minimum 1 lists it");
  });

  it("applyRemovals marks only /legends/<ref> entries, and clears a stale mark; check then passes them as gone", () => {
    const inv = buildInventory("local", [
      { path: "/legends/cthin0000000000000000000001", group: "sitemap-legends" },
      { path: "/legends/cvisible000000000000000001", group: "sitemap-legends" },
      { path: "/openings/cthin0000000000000000000001", group: "sitemap-openings" },
    ], "test");
    inv.urls[1]!.removal = "legend not listed (D8-15): stale";
    const n = applyRemovals(inv, new Map([["cthin0000000000000000000001", "legend not listed (D8-15): 3 positions < 8 and no lesson"]]));
    assert.equal(n, 1);
    assert.equal(inv.urls[0]!.removal, "legend not listed (D8-15): 3 positions < 8 and no lesson");
    assert.equal(inv.urls[1]!.removal, undefined);
    assert.equal(inv.urls[2]!.removal, undefined);
    const gone = { cls: "gone", group: "sitemap-legends", problems: [] } as never;
    assert.equal(passes(gone, {}, inv.urls[0]!), true);
    assert.equal(passes(gone, {}, inv.urls[1]!), false);
  });
});
