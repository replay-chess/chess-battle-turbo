/**
 * warm-cache.ts (phase-13 plan §9.1, §7.12) against a local fixture server on 127.0.0.1: GET only, 2 requests a second,
 * the list from the target's sitemaps (opening pages left out), the shell routes touched once, 5xx → exit 1, and the
 * host guard (a live host only with LAUNCH_LIVE_READS=1 and LAUNCH_ALLOWED_HOSTS; nothing is requested otherwise).
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { main, SHELL_PATHS, warmList } from "./warm-cache";
import type { Io } from "./url-parity";

type Hit = { method: string; path: string; at: number };
const hits: Hit[] = [];
let server: Server;
let origin = "";
let failPath: string | null = null;

const sitemap = (paths: string[]) => `<?xml version="1.0"?><urlset>${paths.map((p) => `<url><loc>https://www.playchess.tech${p}</loc></url>`).join("")}</urlset>`;

before(async () => {
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    hits.push({ method: req.method ?? "", path: p, at: Date.now() });
    if (p === "/sitemap.xml") {
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(sitemap(["/", "/pricing", "/about", "/blog/first-post", "/openings/eco/c"]));
      return;
    }
    if (p === "/sitemap-legends.xml") {
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(sitemap(["/legends/magnus-carlsen", "/legends/judit-polgar"]));
      return;
    }
    if (p === failPath) {
      res.writeHead(500).end();
      return;
    }
    if (p === "/home" || p === "/play" || p === "/train" || p === "/games") {
      res.writeHead(307, { location: "/sign-in" }).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html", "x-nextjs-cache": "MISS" });
    res.end("<html></html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const sink = () => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l) };
  return { io, out, err };
};

/** When warm-cache sent each request (performance.now()): the limiter spaces the sends; arrival at the fixture server also carries the machine's scheduling jitter. */
const sentAt: number[] = [];
const loopbackOnly: typeof fetch = async (input, init) => {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(href).hostname), `non-loopback fetch: ${href}`);
  sentAt.push(performance.now());
  return fetch(input, init);
};

describe("warm list", () => {
  it("fixed pages, sitemap pages without single opening pages, then the shell routes; de-duplicated", () => {
    const list = warmList(["/", "/openings/sicilian-defence", "/openings/eco/b", "/legends/magnus-carlsen", "/blog/a"]);
    const paths = list.map((x) => x.path);
    assert.ok(!paths.includes("/openings/sicilian-defence"));
    assert.ok(paths.includes("/openings/eco/b") && paths.includes("/openings"));
    assert.ok(paths.includes("/legends/magnus-carlsen") && paths.includes("/blog/a"));
    assert.equal(new Set(paths).size, paths.length);
    assert.deepEqual(list.filter((x) => x.kind === "shell").map((x) => x.path), [...SHELL_PATHS]);
  });
});

describe("run", () => {
  it("GET only, ≤ 2 requests a second, every sitemap page and shell route once; exit 0", async () => {
    failPath = null;
    const start = hits.length;
    const sentStart = sentAt.length;
    const { io, out } = sink();
    const code = await main(["--base", origin], { env: {}, io, fetchImpl: loopbackOnly, clock: () => performance.now() });
    assert.equal(code, 0, out.join("\n"));
    const mine = hits.slice(start);
    assert.ok(mine.every((h) => h.method === "GET"));
    // The limiter decides on its own clock (performance.now here) and never lets two requests go less than 500 ms apart;
    // what reaches fetch can still be preempted by the OS between that decision and the call, so each gap gets the same
    // 10 ms slack the arrival check had, and the whole run (where such slack cannot add up) must take (n-1) × 500 ms.
    const sent = sentAt.slice(sentStart);
    assert.equal(sent.length, mine.length);
    for (let i = 1; i < sent.length; i++) assert.ok(sent[i]! - sent[i - 1]! >= 490, `requests ${i - 1}→${i} sent ${(sent[i]! - sent[i - 1]!).toFixed(0)} ms apart`);
    assert.ok(sent.at(-1)! - sent[0]! >= (sent.length - 1) * 500 - 10, `${sent.length} requests sent in ${(sent.at(-1)! - sent[0]!).toFixed(0)} ms`);
    const paths = mine.map((h) => h.path);
    for (const p of ["/legends/judit-polgar", "/blog/first-post", "/about", "/home", "/api/health"]) assert.equal(paths.filter((x) => x === p).length, 1, p);
    assert.ok(!paths.some((p) => /^\/openings\/(?!eco)/.test(p)));
    assert.match(out.at(-1)!, /done/);
  });

  it("a 5xx page fails the run (exit 1) and is named", async () => {
    failPath = "/pricing";
    const { io, out } = sink();
    const code = await main(["--base", origin, "--rate", "10"], { env: {}, io, fetchImpl: loopbackOnly });
    failPath = null;
    assert.equal(code, 1);
    assert.ok(out.includes("FAIL /pricing 500"));
  });

  it("--list reads only the two sitemaps", async () => {
    const start = hits.length;
    const { io, out } = sink();
    assert.equal(await main(["--base", origin, "--list", "--rate", "10"], { env: {}, io, fetchImpl: loopbackOnly }), 0);
    assert.deepEqual(hits.slice(start).map((h) => h.path), ["/sitemap.xml", "/sitemap-legends.xml"]);
    assert.ok(out.some((l) => l.startsWith("shell /games")));
  });
});

describe("guards", () => {
  it("a live host is refused without LAUNCH_LIVE_READS=1 and the listed host; above 2 req/s; --clerk-dev; nothing is fetched", async () => {
    let fetched = 0;
    const counting: typeof fetch = async () => {
      fetched++;
      throw new Error("must not fetch");
    };
    const live = { LAUNCH_LIVE_READS: "1", LAUNCH_ALLOWED_HOSTS: "www.playchess.tech" };
    const cases: [string[], Record<string, string>, RegExp][] = [
      [["--base", "https://www.playchess.tech"], {}, /LAUNCH_LIVE_READS=1/],
      [["--base", "https://www.playchess.tech"], { LAUNCH_LIVE_READS: "1" }, /not listed/],
      [["--base", "https://www.playchess.tech", "--rate", "3"], live, /at most 2/],
      [["--base", "https://www.playchess.tech", "--clerk-dev"], live, /local harness only/],
      [["--base", origin, "--method", "POST"], {}, /unknown argument --method/],
      [[], {}, /--base/],
    ];
    for (const [argv, env, re] of cases) {
      const { io, err } = sink();
      assert.equal(await main(argv, { env, io, fetchImpl: counting }), 2, argv.join(" "));
      assert.match(err.join(), re);
    }
    assert.equal(fetched, 0);
  });
});
