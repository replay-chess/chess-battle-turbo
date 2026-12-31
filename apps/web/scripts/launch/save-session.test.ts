// save-session.ts (phase-13 plan §12.3, §10.1): the guards and the PostHog tag. The browser part (a MANUAL sign-in in
// a headed window) is never run here. The --apply path is exercised against a local HTTP server on port 0.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { describe, test } from "node:test";
import { checkBase, checkCaptureHost, checkOut, expandHome, markSynthetic, parseArgs, syntheticPayload, UsageError, writeState } from "./save-session";

const REPO = path.resolve(import.meta.dirname, "../../../..");

describe("save-session guards", () => {
  test("targets: the two launch hosts over https, or loopback", () => {
    assert.equal(checkBase("https://next.playchess.tech/anything").href, "https://next.playchess.tech/");
    assert.equal(checkBase("https://www.playchess.tech").host, "www.playchess.tech");
    assert.equal(checkBase("http://localhost:6920").host, "localhost:6920");
    assert.throws(() => checkBase("http://next.playchess.tech"), UsageError);
    assert.throws(() => checkBase("https://playchess.tech"), UsageError);
    assert.throws(() => checkBase("https://replay-chess-dev-replaychess007-1069.vercel.app"), UsageError);
    assert.throws(() => checkBase("not a url"), UsageError);
  });

  test("the state file lives outside the repository and is .json", () => {
    assert.throws(() => checkOut(path.join(REPO, "apps/web/state.json"), REPO), /outside the repository/);
    assert.throws(() => checkOut(path.join(REPO, "smoke.json"), REPO), /outside the repository/);
    assert.throws(() => checkOut(path.join(REPO, "..smoke-state.json"), REPO), /outside the repository/);
    assert.throws(() => checkOut(path.join(REPO, "apps", "..x.json"), REPO), /outside the repository/);
    assert.equal(checkOut(path.join(REPO, "..", "sibling-state.json"), REPO), path.join(REPO, "..", "sibling-state.json"));
    assert.throws(() => checkOut(path.join(os.tmpdir(), "state.txt"), REPO), /\.json/);
    assert.equal(checkOut(path.join(os.tmpdir(), "s.json"), REPO), path.join(os.tmpdir(), "s.json"));
    assert.equal(expandHome("~/replay-launch/s.json", "/home/x"), "/home/x/replay-launch/s.json");
  });

  test("arguments: --apply only with --mark-synthetic; a bounded wait", () => {
    const out = path.join(os.tmpdir(), "s.json");
    assert.deepEqual(
      { ...parseArgs(["--base", "https://next.playchess.tech", "--out", out]), base: undefined },
      { base: undefined, out, markSynthetic: false, apply: false, timeoutMs: 600_000 },
    );
    assert.throws(() => parseArgs(["--base", "https://next.playchess.tech", "--out", out, "--apply"]), /--mark-synthetic/);
    assert.throws(() => parseArgs(["--base", "https://next.playchess.tech"]), /usage/);
    assert.throws(() => parseArgs(["--base", "https://next.playchess.tech", "--out", out, "--timeout-min", "0"]), /1\.\.60/);
  });

  test("capture hosts: PostHog's ingestion hosts over https, or loopback", () => {
    assert.equal(checkCaptureHost("https://us.i.posthog.com").origin, "https://us.i.posthog.com");
    assert.equal(checkCaptureHost("https://eu.i.posthog.com/x").origin, "https://eu.i.posthog.com");
    assert.equal(checkCaptureHost("http://127.0.0.1:9").origin, "http://127.0.0.1:9");
    assert.throws(() => checkCaptureHost("https://evil.example"), UsageError);
    assert.throws(() => checkCaptureHost("http://us.i.posthog.com"), UsageError);
  });

  test("the state file is written with mode 0600", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "rc-save-session-"));
    const file = path.join(dir, "nested/state.json");
    writeState(file, { cookies: [], origins: [] });
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { cookies: [], origins: [] });
  });
});

describe("the is_synthetic tag", () => {
  test("payload: a $set of is_synthetic only, for the account's ref", () => {
    const p = syntheticPayload("phc_test", "cmabcdefghijk", new Date("2026-12-16T00:00:00Z"));
    assert.deepEqual(p, { api_key: "phc_test", event: "$set", distinct_id: "cmabcdefghijk", properties: { $set: { is_synthetic: true } }, timestamp: "2026-12-16T00:00:00.000Z" });
  });

  test("dry run by default: nothing is sent, the key is never printed", async () => {
    const lines: string[] = [];
    let called = false;
    const r = await markSynthetic({
      distinctId: "cmabcdefghijk",
      apply: false,
      env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_secretish" },
      fetchImpl: (async () => {
        called = true;
        return new Response("{}");
      }) as typeof fetch,
      log: (l) => lines.push(l),
    });
    assert.equal(r.sent, false);
    assert.equal(called, false);
    assert.ok(lines.join("\n").includes("dry run"));
    assert.ok(!lines.join("\n").includes("phc_secretish"));
  });

  test("--apply posts the $set to the capture host (a local server) and refuses without a key", async () => {
    const seen: { path: string; body: unknown }[] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({ path: req.url ?? "", body: JSON.parse(body) });
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"status":1}');
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await assert.rejects(markSynthetic({ distinctId: "cmabcdefghijk", apply: true, env: { POSTHOG_CAPTURE_HOST: host }, log: () => {} }), /NEXT_PUBLIC_POSTHOG_KEY/);
      const r = await markSynthetic({ distinctId: "cmabcdefghijk", apply: true, env: { POSTHOG_CAPTURE_HOST: host, NEXT_PUBLIC_POSTHOG_KEY: "phc_local" }, log: () => {} });
      assert.equal(r.sent, true);
      assert.equal(seen.length, 1);
      assert.equal(seen[0]!.path, "/capture/");
      assert.deepEqual((seen[0]!.body as { properties: unknown }).properties, { $set: { is_synthetic: true } });
      await assert.rejects(markSynthetic({ distinctId: "x y", apply: true, env: { POSTHOG_CAPTURE_HOST: host, NEXT_PUBLIC_POSTHOG_KEY: "phc_local" }, log: () => {} }), /ref/);
      await assert.rejects(markSynthetic({ distinctId: "cmabcdefghijk", apply: true, env: { POSTHOG_CAPTURE_HOST: "https://example.com", NEXT_PUBLIC_POSTHOG_KEY: "k" }, log: () => {} }), UsageError);
    } finally {
      server.close();
    }
  });
});
