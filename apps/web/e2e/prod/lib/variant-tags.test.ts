// The prod smoke's variant tags and target guards (phase-13 plan §12.3 "rows skipped by variant tag", §2.4).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import zlib from "node:zlib";
import { readVariantFile, VARIANT_IDS } from "../../../scripts/launch/lib/variant";
import { assertTargetAllowed, baseUrl, decodeIngestBody, findEmails, isLoopbackUrl } from "./target";
import { AREA_TAGS, excludedAreaTags, grepInvertFor } from "./variant-tags";

describe("variant tags", () => {
  test("every variant's smoke tags are known area tags (or the suite tag)", () => {
    for (const id of VARIANT_IDS) assert.doesNotThrow(() => excludedAreaTags(readVariantFile(id).smokeTags), id);
  });

  test("early drops tournaments and legacy rows; full drops only legacy rows; launch-a keeps legacy", () => {
    assert.deepEqual(excludedAreaTags(readVariantFile("early").smokeTags), ["@smoke-tournaments", "@smoke-legacy"]);
    assert.deepEqual(excludedAreaTags(readVariantFile("full").smokeTags), ["@smoke-legacy"]);
    const a = excludedAreaTags(readVariantFile("launch-a").smokeTags);
    assert.ok(!a.includes("@smoke-legacy") && a.includes("@smoke-play") && a.includes("@smoke-tournaments"));
  });

  test("the grepInvert matches whole tags only", () => {
    const re = grepInvertFor(["@smoke-play"])!;
    assert.ok(re.test("live game @rehearsal @smoke-play"));
    assert.ok(!re.test("x @smoke-player-ratings"));
    assert.ok(!re.test("public @prod-smoke @smoke-public"));
    assert.equal(grepInvertFor([]), undefined);
    assert.throws(() => excludedAreaTags(["@prod-smoke", "@smoke-unknown"]), /unknown smoke tag/);
    assert.equal(AREA_TAGS.length, new Set(AREA_TAGS).size);
  });
});

describe("target", () => {
  test("a live host runs only in CI or with PROD_SMOKE_LIVE=1; loopback always", () => {
    assert.throws(() => assertTargetAllowed({}), /refusing/);
    assert.throws(() => assertTargetAllowed({ PROD_SMOKE_BASE_URL: "https://next.playchess.tech" }), /refusing/);
    assert.doesNotThrow(() => assertTargetAllowed({ PROD_SMOKE_BASE_URL: "https://next.playchess.tech", PROD_SMOKE_LIVE: "1" }));
    assert.doesNotThrow(() => assertTargetAllowed({ CI: "true" }));
    assert.doesNotThrow(() => assertTargetAllowed({ PROD_SMOKE_BASE_URL: "http://localhost:6920" }));
    assert.throws(() => assertTargetAllowed({ PROD_SMOKE_BASE_URL: "ftp://x" }), /http/);
    assert.equal(baseUrl({}), "https://www.playchess.tech");
    assert.equal(baseUrl({ PROD_SMOKE_BASE_URL: "http://127.0.0.1:6920/" }), "http://127.0.0.1:6920");
    assert.equal(isLoopbackUrl("http://127.0.0.1:1"), true);
    assert.equal(isLoopbackUrl("https://www.playchess.tech"), false);
  });

  test("ingest bodies: gzip, plain JSON batches and the base64 form decode to events", () => {
    const batch = { api_key: "k", batch: [{ event: "$pageview", properties: { app_env: "production" } }] };
    const plain = Buffer.from(JSON.stringify(batch));
    const req = (url: string, buf: Buffer) => ({ url: () => url, postDataBuffer: () => buf });
    assert.equal((decodeIngestBody(req("http://x/ingest/e/", plain))[0] as { event: string }).event, "$pageview");
    assert.equal(decodeIngestBody(req("http://x/ingest/e/?compression=gzip-js", zlib.gzipSync(plain))).length, 1);
    const form = Buffer.from(`data=${encodeURIComponent(Buffer.from(JSON.stringify([batch.batch[0]])).toString("base64"))}`);
    assert.equal(decodeIngestBody(req("http://x/ingest/e/", form)).length, 1);
  });

  test("the PII guard finds an email at any depth", () => {
    assert.deepEqual(findEmails({ a: 1, b: ["x", { c: "someone@example.com" }] }), ["$.b[1].c"]);
    assert.deepEqual(findEmails({ $current_url: "https://www.playchess.tech/pricing" }), []);
  });
});
