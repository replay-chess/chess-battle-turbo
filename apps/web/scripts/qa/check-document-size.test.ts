// check-document-size.mjs (phase-11 plan §9.1 marketing document ≤ 60 KB compressed): argument parsing, the verdict,
// and one run against a local server that answers gzip, as `next start` does.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { DEFAULT_MAX_KB, parseArgs, verdict } from "./check-document-size.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-document-size.mjs");

describe("check-document-size", () => {
  it("parses the base, the budget and the paths", () => {
    assert.deepEqual(parseArgs(["--base", "http://x:1", "--max-kb", "50", "/", "/pricing"]), { base: "http://x:1", maxKB: 50, json: null, paths: ["/", "/pricing"] });
    assert.equal(parseArgs([]).maxKB, DEFAULT_MAX_KB);
    assert.deepEqual(parseArgs([]).paths, ["/"]);
    assert.throws(() => parseArgs(["--max-kb", "0"]));
  });

  it("fails a non-200, a non-HTML answer and a document over the budget", () => {
    assert.equal(verdict({ path: "/", status: 200, contentType: "text/html; charset=utf-8", bytes: 59_999 }, 60), null);
    assert.match(verdict({ path: "/", status: 200, contentType: "text/html", bytes: 60_001 }, 60)!, /over the 60 kB budget/);
    assert.match(verdict({ path: "/x", status: 404, contentType: "text/html", bytes: 10 }, 60)!, /status 404/);
    assert.match(verdict({ path: "/x", status: 200, contentType: "application/json", bytes: 10 }, 60)!, /expected text\/html/);
  });

  it("counts the compressed bytes on the wire against a gzip server", async () => {
    // ~200 kB of incompressible text for /big, a small page for /small.
    const big = gzipSync(randomBytes(100_000).toString("hex"));
    const small = gzipSync("<!doctype html><title>ok</title>".repeat(20));
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" });
      res.end(req.url === "/big" ? big : small);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      // A child process (a synchronous spawn would block the event loop that serves the requests).
      const exec = (paths: string[]) =>
        new Promise<{ status: number | null; out: string }>((resolve) => {
          const child = spawn(process.execPath, [SCRIPT, "--base", base, ...paths]);
          let out = "";
          child.stdout.on("data", (d) => (out += d));
          child.stderr.on("data", (d) => (out += d));
          child.on("close", (status) => resolve({ status, out }));
        });
      const ok = await exec(["/small"]);
      assert.equal(ok.status, 0, ok.out);
      assert.match(ok.out, /\| \/small \| 200 \| gzip \| [\d.]+ kB \| no \|/);
      const over = await exec(["/small", "/big"]);
      assert.equal(over.status, 1, over.out);
      assert.match(over.out, /\/big: [\d.]+ kB compressed is over the 60 kB budget/);
    } finally {
      server.close();
    }
  });
});
