/**
 * scripts/ops/dns.ts (phase-13 plan §7.8, §12.1 `dns` row) against a Cloudflare v4 simulator on P13-I's loopback fake
 * (`lib/fake-api.ts`; the routes are added here with `fake.on`, as signatures.md §7 asks). The zone is seeded with the
 * records §7.8 says the real zone holds (Vercel apex/www, the Clerk names, Email Routing MX, `_vercel`, `ws-chess`).
 * Proves: the diff for set (create / update / no-op) and delete; proxied=true refused for Vercel and Clerk names and
 * targets (offline, before any request); dry run is the default and sends reads only; --apply needs OPS_APPLY=1, the token,
 * the allow-listed zone and API host, and the typed confirmation line; every request stays on loopback.
 */
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { confirmationLine, desiredRecord, main, mustStayDnsOnly, planDelete, planSet, type DnsIo, type DnsRecord } from "./dns";
import { guardFetchToLoopback, startFakeApi, type FakeApi, type FetchGuard } from "./lib/fake-api";

const ZONE = "playchess.tech";
const ZONE_ID = "023e105f4ecef8ad9ca31a8372d0c353";
const TOKEN = "cf-test-token-never-printed";

type Rec = { id: string; type: string; name: string; content: string; ttl: number; proxied: boolean; priority?: number };

/** The §7.8 zone as the fake holds it. */
function seed(): Rec[] {
  let n = 0;
  const r = (type: string, name: string, content: string, ttl = 1, proxied = false, priority?: number): Rec => ({ id: `rec${++n}`, type, name, content, ttl, proxied, ...(priority !== undefined ? { priority } : {}) });
  return [
    r("A", ZONE, "216.198.79.1"),
    r("CNAME", `www.${ZONE}`, "c0ffee.vercel-dns-017.com"),
    r("CNAME", `clerk.${ZONE}`, "frontend-api.clerk.services"),
    r("CNAME", `accounts.${ZONE}`, "accounts.clerk.services"),
    r("CNAME", `clkmail.${ZONE}`, "mail.t0wy2xb4vvpw.clerk.services"),
    r("CNAME", `clk._domainkey.${ZONE}`, "dkim1.t0wy2xb4vvpw.clerk.services"),
    r("CNAME", `clk2._domainkey.${ZONE}`, "dkim2.t0wy2xb4vvpw.clerk.services"),
    r("MX", ZONE, "route1.mx.cloudflare.net", 1, false, 10),
    r("MX", ZONE, "route2.mx.cloudflare.net", 1, false, 20),
    r("MX", ZONE, "route3.mx.cloudflare.net", 1, false, 30),
    r("TXT", `_dmarc.${ZONE}`, "v=DMARC1; p=none"),
    r("TXT", `_vercel.${ZONE}`, "vc-domain-verify=www.playchess.tech,abc"),
    r("TXT", `_vercel.${ZONE}`, "vc-domain-verify=playchess.tech,def"),
    r("A", `ws-chess.${ZONE}`, "44.222.7.147", 300),
  ];
}

let fake: FakeApi;
let guard: FetchGuard;
let records: Rec[];

function installCloudflare(f: FakeApi): void {
  const ok = (result: unknown, info?: unknown) => ({ body: { success: true, errors: [], messages: [], result, ...(info ? { result_info: info } : {}) } });
  const authed = (h: Record<string, string>) => h.authorization === `Bearer ${TOKEN}`;
  const denied = { status: 403, body: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } };
  f.on("GET", "/client/v4/zones", (req) => (authed(req.headers) ? ok(req.query.name === ZONE ? [{ id: ZONE_ID, name: ZONE }] : []) : denied));
  f.on("GET", "/client/v4/zones/:zone/dns_records", (req) => {
    if (!authed(req.headers)) return denied;
    if (req.params.zone !== ZONE_ID) return { status: 404, body: { success: false, errors: [{ code: 7003, message: "no route" }] } };
    const per = Number(req.query.per_page ?? 100);
    const page = Number(req.query.page ?? 1);
    // Cloudflare pages at most 5 here so the pagination path is exercised by the full listing.
    const size = Math.min(per, 5);
    const all = records.filter((r) => (!req.query.name || r.name === req.query.name) && (!req.query.type || r.type === req.query.type));
    return ok(all.slice((page - 1) * size, page * size), { page, per_page: size, total_pages: Math.max(1, Math.ceil(all.length / size)), count: all.length });
  });
  f.on("POST", "/client/v4/zones/:zone/dns_records", (req) => {
    if (!authed(req.headers)) return denied;
    const b = req.body as Omit<Rec, "id">;
    const rec: Rec = { ...b, id: `new${records.length + 1}` };
    records.push(rec);
    return ok(rec);
  });
  f.on("PATCH", "/client/v4/zones/:zone/dns_records/:id", (req) => {
    if (!authed(req.headers)) return denied;
    const i = records.findIndex((r) => r.id === req.params.id);
    if (i < 0) return { status: 404, body: { success: false, errors: [{ code: 81044, message: "Record does not exist." }] } };
    records[i] = { ...records[i]!, ...(req.body as Partial<Rec>), id: records[i]!.id };
    return ok(records[i]);
  });
  f.on("DELETE", "/client/v4/zones/:zone/dns_records/:id", (req) => {
    if (!authed(req.headers)) return denied;
    const before = records.length;
    records = records.filter((r) => r.id !== req.params.id);
    return before === records.length ? { status: 404, body: { success: false, errors: [{ code: 81044, message: "Record does not exist." }] } } : ok({ id: req.params.id });
  });
}

function io(answer?: string): DnsIo & { out_: string[]; err_: string[]; asked: string[] } {
  const out_: string[] = [];
  const err_: string[] = [];
  const asked: string[] = [];
  return {
    out_,
    err_,
    asked,
    out: (l) => out_.push(l),
    err: (l) => err_.push(l),
    ...(answer !== undefined
      ? {
          ask: async (p: string) => {
            asked.push(p);
            return answer;
          },
        }
      : {}),
  };
}

const envRead = () => ({ CLOUDFLARE_API_BASE: `${fake.url}/client/v4`, CLOUDFLARE_DNS_TOKEN: TOKEN });
const envApply = () => ({ ...envRead(), OPS_APPLY: "1" });

before(async () => {
  fake = await startFakeApi();
  installCloudflare(fake);
});
after(async () => {
  await fake.close();
});
beforeEach(() => {
  records = seed();
  fake.clearRequests();
  guard = guardFetchToLoopback();
});
afterEach(() => {
  guard.restore();
  assert.deepEqual(guard.refused, [], "a request left loopback");
});

describe("pure planning", () => {
  const cur = (): DnsRecord[] => seed().map((r) => ({ ...r, type: r.type as DnsRecord["type"] }));

  it("set: create when the name has no record of that type", () => {
    const c = planSet(desiredRecord({ name: "ws-next", type: "A", content: "132.226.190.10", ttl: "300", proxied: false }, ZONE), cur());
    assert.deepEqual(c.map((x) => x.op), ["create"]);
  });
  it("set: update names the changed fields (the window step: ws-chess → 132.226.190.10, ttl 60)", () => {
    const c = planSet(desiredRecord({ name: "ws-chess", type: "A", content: "132.226.190.10", ttl: "60", proxied: false }, ZONE), cur());
    assert.equal(c[0]!.op, "update");
    assert.deepEqual(c[0]!.op === "update" ? c[0]!.fields : [], ["content", "ttl"]);
  });
  it("set: no-op when the record is already as wanted (content compared case- and dot-insensitively)", () => {
    const c = planSet(desiredRecord({ name: "www", type: "CNAME", content: "C0FFEE.vercel-dns-017.com.", ttl: "auto", proxied: false }, ZONE), cur());
    assert.deepEqual(c.map((x) => x.op), ["noop"]);
  });
  it("set on a multi-value name adds the value, no-op when present", () => {
    assert.deepEqual(planSet(desiredRecord({ name: "@", type: "MX", content: "route1.mx.cloudflare.net", priority: "10", proxied: false }, ZONE), cur()).map((x) => x.op), ["noop"]);
    assert.deepEqual(planSet(desiredRecord({ name: "send", type: "MX", content: "feedback-smtp.us-east-1.amazonses.com", priority: "10", proxied: false }, ZONE), cur()).map((x) => x.op), ["create"]);
  });
  it("set refuses a CNAME beside other records, and two A records of one name", () => {
    assert.throws(() => planSet(desiredRecord({ name: "@", type: "CNAME", content: "x.example.com", proxied: false }, ZONE), cur()), /delete them first/);
    const two = [...cur(), { id: "x", type: "A" as const, name: `ws-chess.${ZONE}`, content: "1.2.3.4", ttl: 300, proxied: false }];
    assert.throws(() => planSet(desiredRecord({ name: "ws-chess", type: "A", content: "132.226.190.10", proxied: false }, ZONE), two), /2 A records/);
  });
  it("delete: every record of the name and type, or only the one with the given content; none → empty", () => {
    assert.equal(planDelete(`_vercel.${ZONE}`, "TXT", undefined, cur()).length, 2);
    assert.equal(planDelete(`_vercel.${ZONE}`, "TXT", "vc-domain-verify=playchess.tech,def", cur()).length, 1);
    assert.equal(planDelete(`next.${ZONE}`, "CNAME", undefined, cur()).length, 0);
  });
  it("proxied=true is refused for Vercel and Clerk names and targets; allowed elsewhere only when asked", () => {
    for (const [name, type, content] of [
      ["@", "A", "216.198.79.1"],
      ["www", "CNAME", "c0ffee.vercel-dns-017.com"],
      ["next", "CNAME", "cname.vercel-dns.com"],
      ["clerk", "CNAME", "frontend-api.clerk.services"],
      ["accounts", "CNAME", "accounts.clerk.services"],
      ["clkmail", "CNAME", "mail.x.clerk.services"],
      ["clk._domainkey", "CNAME", "dkim1.x.clerk.services"],
      ["clk2._domainkey", "CNAME", "dkim2.x.clerk.services"],
      ["shop", "CNAME", "my-app.vercel.app"],
      ["auth2", "CNAME", "frontend-api.clerk.services"],
    ] as const) {
      assert.throws(() => desiredRecord({ name, type, content, proxied: true }, ZONE), /proxied=true refused/, `${name} ${content}`);
    }
    const media = desiredRecord({ name: "media", type: "CNAME", content: "public.r2.dev", proxied: true }, ZONE);
    assert.equal(media.proxied, true);
    assert.equal(media.ttl, 1);
    assert.equal(desiredRecord({ name: "status", type: "CNAME", content: "stats.uptimerobot.com", proxied: false }, ZONE).proxied, false);
    assert.equal(mustStayDnsOnly({ name: `status.${ZONE}`, content: "stats.uptimerobot.com" }, ZONE), false);
  });
  it("input validation: TTL range, IPv4, line breaks, unknown types", () => {
    assert.throws(() => desiredRecord({ name: "x", type: "A", content: "1.2.3.4", ttl: "30", proxied: false }, ZONE), /--ttl/);
    assert.throws(() => desiredRecord({ name: "x", type: "A", content: "999.1.1.1", proxied: false }, ZONE), /IPv4/);
    assert.throws(() => desiredRecord({ name: "x", type: "TXT", content: "a\nb", proxied: false }, ZONE), /line break/);
    assert.throws(() => desiredRecord({ name: "x", type: "NS", content: "ns.example.com", proxied: false }, ZONE), /not one of/);
  });
});

describe("CLI against the Cloudflare simulator", () => {
  it("dry run (default): shows current and planned, sends reads only, changes nothing — the window step", async (t) => {
    const o = io();
    const code = await main(["set", "ws-chess", "A", "132.226.190.10", "--ttl", "60"], envRead(), o);
    assert.equal(code, 0, o.err_.join("\n"));
    t.diagnostic(`dry-run output:\n${o.out_.join("\n")}`);
    assert.ok(o.out_.includes("  ws-chess A 44.222.7.147 ttl=300s dns-only"));
    assert.ok(o.out_.some((l) => l.includes("~ update  ws-chess A 44.222.7.147 ttl=300s dns-only") && l.includes("→ ws-chess A 132.226.190.10 ttl=60s dns-only") && l.includes("(content, ttl)")));
    assert.match(o.out_.at(-1)!, /dry run: 1 change\(s\) planned/);
    assert.equal(fake.writes().length, 0);
    assert.ok(fake.requests.every((r) => r.method === "GET"));
    assert.equal(records.find((r) => r.name === `ws-chess.${ZONE}`)!.content, "44.222.7.147");
    assert.ok(!o.out_.join("\n").includes(TOKEN));
  });

  it("dry run of the T-10 d records: create for new names, no-op for kept ones", async (t) => {
    const lines: string[] = [];
    for (const argv of [
      ["set", "ws-next", "A", "132.226.190.10", "--ttl", "300"],
      ["set", "status", "CNAME", "stats.uptimerobot.com"],
      ["set", "www", "CNAME", "c0ffee.vercel-dns-017.com"],
      ["delete", "next", "CNAME"],
    ]) {
      const o = io();
      assert.equal(await main(argv, envRead(), o), 0, argv.join(" "));
      lines.push(...o.out_.filter((l) => /^\s+[+~=-] |nothing matches/.test(l)));
    }
    t.diagnostic(lines.join("\n"));
    assert.deepEqual(lines.map((l) => l.trim().split(/\s+/)[0]), ["+", "+", "=", "(nothing"]);
    assert.equal(fake.writes().length, 0);
  });

  it("--apply: refused without OPS_APPLY=1, without the token, on a zone outside the allow-list, on a non-allow-listed API host — nothing sent", async () => {
    const cases: [Record<string, string>, RegExp][] = [
      [envRead(), /OPS_APPLY=1/],
      [{ CLOUDFLARE_API_BASE: `${fake.url}/client/v4`, OPS_APPLY: "1" }, /CLOUDFLARE_DNS_TOKEN/],
      [{ ...envApply(), CLOUDFLARE_ZONE: "example.com" }, /allow-list/],
      [{ ...envApply(), CLOUDFLARE_API_BASE: "https://evil.example.com/client/v4" }, /not allow-listed/],
      [{ ...envApply(), CLOUDFLARE_API_BASE: "http://api.cloudflare.com/client/v4" }, /must be https/],
    ];
    for (const [env, re] of cases) {
      const o = io("apply 1 dns change to playchess.tech");
      assert.equal(await main(["set", "ws-chess", "A", "132.226.190.10", "--ttl", "60", "--apply"], env, o), 2, JSON.stringify(Object.keys(env)));
      assert.match(o.err_.join(), re);
    }
    assert.equal(fake.requests.length, 0);
  });

  it("proxied=true for a Vercel/Clerk name is refused before any request, dry run included", async () => {
    for (const argv of [
      ["set", "www", "CNAME", "c0ffee.vercel-dns-017.com", "--proxied"],
      ["set", "clerk", "CNAME", "frontend-api.clerk.services", "--proxied", "--apply"],
      ["set", "@", "A", "216.198.79.1", "--proxied"],
    ]) {
      const o = io();
      assert.equal(await main(argv, envApply(), o), 2, argv.join(" "));
      assert.match(o.err_.join(), /proxied=true refused/);
    }
    assert.equal(fake.requests.length, 0);
  });

  it("--apply asks for the exact line; a wrong answer changes nothing", async () => {
    const o = io("yes");
    assert.equal(await main(["set", "ws-chess", "A", "132.226.190.10", "--ttl", "60", "--apply"], envApply(), o), 2);
    assert.match(o.asked[0]!, /Type exactly "apply 1 dns change to playchess\.tech"/);
    assert.equal(fake.writes().length, 0);
  });

  it("--apply with the line: one PATCH, then a re-read shows the record as wanted; a second run is a no-op", async () => {
    const o = io("apply 1 dns change to playchess.tech");
    assert.equal(await main(["set", "ws-chess", "A", "132.226.190.10", "--ttl", "60", "--apply"], envApply(), o), 0, o.err_.join("\n"));
    const w = fake.writes();
    assert.equal(w.length, 1);
    assert.equal(w[0]!.method, "PATCH");
    assert.deepEqual(w[0]!.body, { type: "A", name: `ws-chess.${ZONE}`, content: "132.226.190.10", ttl: 60, proxied: false });
    assert.equal(records.find((r) => r.name === `ws-chess.${ZONE}`)!.content, "132.226.190.10");
    fake.clearRequests();
    const again = io();
    assert.equal(await main(["set", "ws-chess", "A", "132.226.190.10", "--ttl", "60", "--apply"], envApply(), again), 0);
    assert.equal(fake.writes().length, 0);
    assert.ok(again.out_.includes("nothing to change"));
  });

  it("create and delete with --apply (POST / DELETE), confirmation typed", async () => {
    const c = io("apply 1 dns change to playchess.tech");
    assert.equal(await main(["set", "ws-next", "A", "132.226.190.10", "--ttl", "300", "--apply"], envApply(), c), 0, c.err_.join("\n"));
    assert.equal(fake.writes()[0]!.method, "POST");
    assert.ok(records.some((r) => r.name === `ws-next.${ZONE}` && !r.proxied));
    fake.clearRequests();
    const d = io("apply 1 dns change to playchess.tech");
    assert.equal(await main(["delete", "ws-next", "A", "--apply"], envApply(), d), 0, d.err_.join("\n"));
    assert.equal(fake.writes()[0]!.method, "DELETE");
    assert.ok(!records.some((r) => r.name === `ws-next.${ZONE}`));
  });

  it("get lists every record (pagination followed) and exits 1 when a Vercel/Clerk record is proxied", async () => {
    const o = io();
    assert.equal(await main(["get"], envRead(), o), 0);
    assert.equal(o.out_[0], `dns ${ZONE}: 14 record(s)`);
    assert.ok(fake.requests.filter((r) => r.path.endsWith("/dns_records")).length >= 3);
    records.find((r) => r.name === `www.${ZONE}`)!.proxied = true;
    const v = io();
    assert.equal(await main(["get", "www"], envRead(), v), 1);
    assert.ok(v.out_.some((l) => l.includes("VIOLATION")));
  });

  it("API errors exit 3 without printing the token", async () => {
    const o = io();
    assert.equal(await main(["get"], { ...envRead(), CLOUDFLARE_DNS_TOKEN: "wrong-token" }, o), 3);
    assert.match(o.err_.join(), /HTTP 403/);
    assert.ok(!o.err_.join().includes("wrong-token"));
  });

  it("confirmationLine pluralises and ignores no-ops", () => {
    const rec: DnsRecord = { type: "A", name: `a.${ZONE}`, content: "1.1.1.1", ttl: 60, proxied: false };
    assert.equal(confirmationLine([{ op: "noop", before: rec }, { op: "create", after: rec }, { op: "delete", before: rec }], ZONE), "apply 2 dns changes to playchess.tech");
  });
});
