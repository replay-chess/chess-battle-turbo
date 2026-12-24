// Route classes of the native apps' public pages (docs/native 10 §11.2 B5, 11 §4.3 B1b, 12 §8 item 4), and the scanner
// rule that used to answer assetlinks.json with 404 before any route ran.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { APP_DIR, knownPagePatterns } from "../../../config/build/known-pages.mjs";
import nextConfig from "../../../next.config.js";
import { SCANNER, classify } from "./index";
import * as p14 from "./p14";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("p14 route classes", () => {
  it("the association files, the Lichess return and the deletion page never meet Clerk", () => {
    for (const p of p14.staticPages) assert.equal(classify(p), "public_static", p);
  });

  it("every listed path is served by the app", () => {
    const known = knownPagePatterns(APP_DIR);
    for (const p of p14.staticPages) assert.ok(known.includes(p), p);
    assert.ok(existsSync(path.join(WEB, "app/.well-known/assetlinks.json/route.ts")));
  });

  it("the scanner opens exactly the two files and security.txt under /.well-known", () => {
    for (const p of ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json", "/.well-known/security.txt"]) {
      assert.equal(SCANNER.test(p), false, p);
    }
    for (const p of [
      "/.well-known/assetlinksXjson",
      "/.well-known/assetlinks.json/x",
      "/.well-known/assetlinks.json.bak",
      "/.well-known/apple-app-site-association.json",
      "/.well-known/openid-configuration",
      "/.well-known/",
    ]) {
      assert.equal(SCANNER.test(p), true, p);
      assert.equal(classify(p), "scanner", p);
    }
  });

  it("nothing else changed class", () => {
    assert.equal(classify("/native"), "signed_in");
    assert.equal(classify("/native/other"), "signed_in");
    assert.equal(classify("/delete-accounts"), "signed_in");
  });
});

describe("the Lichess return page's site headers (next.config.js)", () => {
  it("its URL never leaves in a Referer header and is never indexed", async () => {
    const config = nextConfig as { headers?: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
    // The exported config is wrapped by plugins; the headers() hook is the app's own.
    const rows = (await config.headers!()).filter((r) => r.source === "/native/lichess").flatMap((r) => r.headers);
    assert.deepEqual(rows, [
      { key: "X-Robots-Tag", value: "noindex" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ]);
  });
});
