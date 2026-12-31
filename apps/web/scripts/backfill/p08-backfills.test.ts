// The Phase 8 content scripts' pure parts (phase-08 plan 6.4): the host guard (loopback by default), arguments, the
// INT-R call, the directory object store, B4's canonical JSON and keys, B12's licence rule, plan and renditions, and
// B11's planner over the committed source scores (J8's notes checks: ../openings/enrich.test.ts).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { canonicalJson, explanationKey } from "./explanations-to-r2";
import { licenceAllowed, planPortrait, PortraitsFile, renditions, loadPortraits } from "./legend-portraits";
import { planPracticeRow, PRACTICE_POSITIONS, readSource } from "./legend-practice-seed";
import { assertP8Host, p8AllowedHosts, p8DatabaseUrl, parseP8Args, revalidateEndpoint, revalidateTags } from "./p08-common";
import { assertKey, dirStore, sha256Hex, storeFromOption } from "./r2-store";

describe("p08-common", () => {
  it("BACKFILL_ALLOWED_HOSTS defaults to loopback; a listed host replaces the default", () => {
    assert.deepEqual(p8AllowedHosts(undefined), ["127.0.0.1", "localhost", "::1", "[::1]"]);
    assert.deepEqual(p8AllowedHosts(" ep-dev.neon.tech , "), ["ep-dev.neon.tech"]);
    assert.equal(assertP8Host("postgresql://u:p@127.0.0.1:55800/replay", {}), "127.0.0.1");
    assert.throws(() => assertP8Host("postgresql://u:p@ep-x.us-east-1.aws.neon.tech/db", {}), /not in BACKFILL_ALLOWED_HOSTS/);
    assert.throws(() => assertP8Host("postgresql://u:p@127.0.0.1/db", { BACKFILL_ALLOWED_HOSTS: "ep-x.neon.tech" }));
  });
  it("the URL comes from the shell only", () => {
    assert.throws(() => p8DatabaseUrl({}), /not set in the shell/);
    assert.equal(p8DatabaseUrl({ DATABASE_URL: "postgresql://a@localhost/x", DIRECT_URL: "postgresql://b@localhost/y" }), "postgresql://b@localhost/y");
  });
  it("arguments: dry run by default, --apply, --key=value options, unknown refused", () => {
    assert.equal(parseP8Args([]).apply, false);
    const a = parseP8Args(["--apply", "--store=dir:/tmp/m", "--revalidate-url=http://localhost:3805"], { options: ["store"] });
    assert.deepEqual([a.apply, a.options.get("store"), a.options.get("revalidate-url")], [true, "dir:/tmp/m", "http://localhost:3805"]);
    assert.throws(() => parseP8Args(["--apply", "--dry-run"]));
    assert.throws(() => parseP8Args(["--force"]));
    assert.equal(revalidateEndpoint("http://localhost:3805").pathname, "/api/internal/revalidate");
    assert.equal(revalidateEndpoint("https://replay-chess-dev.example.app").pathname, "/api/internal/revalidate");
  });
  it("INT-R: the token only travels over TLS (plain http to loopback only), never in a URL with credentials", async () => {
    for (const ok of ["http://localhost:3805", "http://127.0.0.1:3805/", "http://[::1]:3805", "https://dev.example.app/api/internal/revalidate"]) {
      assert.doesNotThrow(() => revalidateEndpoint(ok), ok);
    }
    for (const bad of ["http://evil.example.com", "http://10.0.0.5:3000", "ftp://localhost", "https://u:p@dev.example.app"]) {
      assert.throws(() => revalidateEndpoint(bad), bad);
    }
    let sent = 0;
    const fake = (async () => {
      sent++;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const lines = await revalidateTags("http://evil.example.com", ["legends"], { INTERNAL_API_SECRET: "web:AAAA,opswk:BBBB" }, fake);
    assert.equal(sent, 0, "nothing is sent to a plain-http remote host");
    assert.deepEqual(lines, ["no revalidate: --revalidate-url must be https (plain http only to localhost)"]);
  });
  it("INT-R: one POST per 20 tags with the internal token; nothing without a URL or a token", async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response(JSON.stringify({ data: { revalidated: [] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const tags = Array.from({ length: 25 }, (_, i) => `position:p${i}`);
    const lines = await revalidateTags("http://localhost:3805", [...tags, "positions", "positions"], { INTERNAL_API_SECRET: "tok" }, fake);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.headers["x-internal-token"], "tok");
    assert.deepEqual(JSON.parse(calls[1]!.body), { v: 1, tags: ["position:p20", "position:p21", "position:p22", "position:p23", "position:p24", "positions"] });
    assert.match(lines[0]!, /HTTP 200 \(20 tag\(s\)\)/);
    assert.deepEqual(await revalidateTags(undefined, tags, { INTERNAL_API_SECRET: "tok" }, fake), ["no revalidate: --revalidate-url not given"]);
    assert.deepEqual(await revalidateTags("http://x", tags, {}, fake), ["no revalidate: INTERNAL_API_SECRET is not set in the shell"]);
  });
});

describe("r2-store (directory stand-in)", () => {
  it("put / get / head round-trip with a sidecar; bad keys refused; no default store", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "p8-store-"));
    try {
      const s = dirStore(dir, "https://media.example/");
      const body = new TextEncoder().encode('{"a":1}');
      await s.put("explanations/position/cabc.v1.json", body, { contentType: "application/json", cacheControl: "public" });
      assert.equal(sha256Hex((await s.get("explanations/position/cabc.v1.json"))!), sha256Hex(body));
      assert.deepEqual(await s.head("explanations/position/cabc.v1.json"), { size: 7, contentType: "application/json" });
      assert.equal(await s.get("nope.json"), null);
      assert.equal(s.publicUrl("legends/x/p.webp"), "https://media.example/legends/x/p.webp");
      assert.throws(() => assertKey("../etc/passwd"));
      assert.throws(() => assertKey("/abs"));
      await assert.rejects(storeFromOption(undefined, {}), /pass --store=/);
      assert.equal((await storeFromOption(`dir:${dir}`, {})).kind, "dir");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("B4 explanations", () => {
  it("keys and canonical JSON (jsonb text → compact JSON)", () => {
    assert.equal(explanationKey("chess_positions", "cabc"), "explanations/position/cabc.v1.json");
    assert.equal(explanationKey("openings", "cdef"), "explanations/opening/cdef.v1.json");
    assert.equal(canonicalJson('{"a": 1, "b": [1, 2]}'), '{"a":1,"b":[1,2]}');
  });
});

describe("B12 portraits", () => {
  const row = { id: 1n, slug: "paul-morphy", name: "Paul Morphy", profilePhotoUrl: null, portraitSource: null, portraitLicence: null, portraitCredit: null };
  const entry = { slug: "paul-morphy", sourceUrl: "https://commons.wikimedia.org/wiki/File:Paul_Morphy.jpg", fileUrl: "https://upload.wikimedia.org/x.jpg", licence: "PD", credit: "Public domain, via Wikimedia Commons" };
  it("licence allow-list: PD, CC0, CC-BY-*, CC-BY-SA-*", () => {
    assert.deepEqual(["PD", "CC0", "CC-BY-4.0", "CC-BY-SA-3.0", "CC-BY-2.0", "CC-BY-NC-4.0", "All rights reserved"].map(licenceAllowed), [true, true, true, true, true, false, false]);
  });
  it("plan: set with an allowed entry; clear without one; unchanged when already on the media host with the same source", () => {
    assert.equal(planPortrait(row, entry, "https://media.example").kind, "set");
    assert.equal(planPortrait(row, undefined, "https://media.example").kind, "unchanged");
    assert.deepEqual(planPortrait({ ...row, profilePhotoUrl: "https://elsewhere/x.jpg" }, undefined, "https://media.example"), { kind: "clear", reason: "no portrait entry" });
    assert.equal(planPortrait({ ...row, profilePhotoUrl: "https://elsewhere/x.jpg" }, { ...entry, licence: "CC-BY-NC-4.0" }, "https://media.example").kind, "clear");
    const done = { ...row, profilePhotoUrl: "https://media.example/legends/paul-morphy/portrait-abcd1234-256.webp", portraitSource: entry.sourceUrl, portraitLicence: "PD", portraitCredit: entry.credit };
    assert.equal(planPortrait(done, entry, "https://media.example").kind, "unchanged");
    assert.equal(planPortrait(done, { ...entry, credit: "Other" }, "https://media.example").kind, "set");
  });
  it("the committed portraits.json is valid and empty (stage A: initials everywhere); duplicates refused", async () => {
    assert.deepEqual(await loadPortraits(), []);
    assert.equal(PortraitsFile.safeParse([entry, entry]).success, false);
  });
  it("renditions are 96 and 256 px square WebP", async () => {
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { width: 300, height: 400, channels: 3, background: { r: 120, g: 90, b: 60 } } }).png().toBuffer();
    const out = await renditions(new Uint8Array(png));
    for (const size of [96, 256] as const) {
      const meta = await sharp(out[size]).metadata();
      assert.deepEqual([meta.format, meta.width, meta.height], ["webp", size, size]);
    }
  });
});

describe("B11 planner", () => {
  const noBook = () => null;
  const kt = PRACTICE_POSITIONS[0]!;
  it("the seven rows: practice order KT, BF, AK, TS, Opera; two legend-detail rows without a source", () => {
    assert.deepEqual(PRACTICE_POSITIONS.map((p) => [p.slug, p.practiceOrder]), [
      ["kasparov-topalov-1999", 1], ["byrne-fischer-1956", 2], ["anderssen-kieseritzky-1851", 3], ["topalov-shirov-1998", 4],
      ["opera-game", 5], ["morphy-anderssen-1858-game-9", null], ["paulsen-morphy-1857", null],
    ]);
    assert.equal(readSource("morphy-anderssen-1858-game-9"), null);
    assert.equal(readSource("paulsen-morphy-1857"), null);
  });
  it("a new verified row is an insert with the computed columns; no source → inactive, out of the set", () => {
    const p = planPracticeRow(kt, null, null, readSource(kt.slug), noBook);
    assert.deepEqual([p.action, p.ok, p.desired.legendMoveUci, p.desired.practiceOrder, p.desired.isActive, p.desired.startPly], ["insert", true, "d1d4", 1, true, 46]);
    const pm = planPracticeRow(PRACTICE_POSITIONS[6]!, null, null, null, noBook);
    assert.deepEqual([pm.ok, pm.desired.isActive, pm.desired.practiceOrder, pm.desired.legendMoveUci, pm.verifiedAt], [false, false, null, null, null]);
  });
  it("an existing row that already matches is unchanged (verifiedAt kept); an editorial slug held by another row is a conflict", () => {
    const first = planPracticeRow(kt, null, null, readSource(kt.slug), noBook);
    const cols: Record<string, unknown> = { ...first.desired };
    delete cols.verified;
    const current = { id: 5n, fen: kt.fen, verifiedAt: new Date("2026-11-01"), ...cols } as Parameters<typeof planPracticeRow>[1];
    const again = planPracticeRow(kt, current, 5n, readSource(kt.slug), noBook);
    assert.deepEqual([again.action, again.verifiedAt], ["unchanged", "keep"]);
    const clash = planPracticeRow(kt, { ...current!, slug: null }, 9n, readSource(kt.slug), noBook);
    assert.equal(clash.action, "conflict");
  });
});
