// The Lichess return page (docs/native R8, 11 §4.3, B1b): what the button carries, what the page never does.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { NATIVE_LICHESS_REDIRECTS } from "@repo/contracts/http/accounts";
import { GET } from "@/app/native/lichess/route";
import { LICHESS_APP_RETURN, lichessAppLink } from "./lichess-return";

const get = (query: string) => GET(new Request(`https://www.example.test/native/lichess${query}`));
const href = (html: string) => /<a class="btn" href="([^"]*)"/.exec(html)?.[1]?.replace(/&amp;/g, "&") ?? null;

describe("the app link", () => {
  it("is the redirect the exchange accepts", () => {
    assert.ok((NATIVE_LICHESS_REDIRECTS as readonly string[]).includes(LICHESS_APP_RETURN));
  });

  it("copies the code and the state, or the error, and nothing else", () => {
    const q = new URLSearchParams("code=liu_AbC-123&state=xyz~1&utm_source=x&next=https://evil.example");
    assert.equal(lichessAppLink(q), "tech.playchess.app:/lichess?code=liu_AbC-123&state=xyz%7E1");
    assert.equal(lichessAppLink(new URLSearchParams("error=access_denied&state=s1")), "tech.playchess.app:/lichess?state=s1&error=access_denied");
  });

  it("drops values an OAuth answer never has; without a code or an error there is no link", () => {
    assert.equal(lichessAppLink(new URLSearchParams()), null);
    assert.equal(lichessAppLink(new URLSearchParams("state=only")), null);
    assert.equal(lichessAppLink(new URLSearchParams({ code: "a b" })), null);
    assert.equal(lichessAppLink(new URLSearchParams({ code: "x".repeat(513) })), null);
    assert.equal(lichessAppLink(new URLSearchParams({ error: "<script>" })), null);
  });
});

describe("GET /native/lichess", () => {
  it("shows the button with the answer, escaped", async () => {
    const res = get(`?code=${encodeURIComponent(`"><script>alert(1)</script>`)}&state=s`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.equal(html.includes("<script"), false);
    assert.match(href(html) ?? "", /^tech\.playchess\.app:\/lichess\?code=%22%3E%3Cscript%3E/);
    assert.match(html, /<h1>Return to the App<\/h1>/);
  });

  it("opened without an answer it says where to start, and has no button", async () => {
    const html = await get("").text();
    assert.equal(href(html), null);
    assert.match(html, /Settings · Connected accounts/);
  });

  it("runs no script, loads nothing, is never stored, framed or named in a Referer", async () => {
    const res = get("?code=abc&state=s");
    assert.equal(res.headers.get("cache-control"), "no-store");
    const csp = res.headers.get("content-security-policy")!;
    const html = await res.text();
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    assert.ok(csp.includes(`style-src 'sha256-${createHash("sha256").update(css).digest("base64")}'`), "the style hash is the page's");
    for (const d of ["default-src 'none'", "form-action 'none'", "frame-ancestors 'none'", "base-uri 'none'"]) assert.ok(csp.includes(d), d);
    assert.match(html, /<meta name="referrer" content="no-referrer">/);
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.equal(/\b(src|srcset)=|<link|@import|url\(/.test(html), false);
  });
});
