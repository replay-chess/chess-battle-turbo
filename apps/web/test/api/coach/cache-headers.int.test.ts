/**
 * Cache headers of every coach route on a real Postgres (phase-07 plan §9.3, §12.3 "Cache headers"; AP-04): no
 * response of CO-1 … CO-9, success or error, carries `max-age > 0` (or an `s-maxage`, or a CDN cache header); the two
 * streams are `no-cache, no-transform` with `X-Accel-Buffering: no`; CO-8 answers a strong ETag and 304 on a match;
 * every other success is `private, no-store`.
 *
 * Data: the P3 review seed's G-01 game; answers written by CO-3 itself. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { askWorld, frameOf, g01Ask } from "./ask-world";
import { coachWorld, type Member } from "./coach-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

function cacheable(res: Response): string | null {
  const cc = res.headers.get("cache-control") ?? "";
  const maxAge = /(?:^|,\s*)(?:s-)?max-age=(\d+)/.exec(cc);
  if (maxAge && Number(maxAge[1]) > 0) return `cache-control: ${cc}`;
  for (const h of ["cdn-cache-control", "vercel-cdn-cache-control"]) if (res.headers.get(h)) return `${h}: ${res.headers.get(h)}`;
  return null;
}

describe("coach cache headers (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const a = askWorld(url ?? "");
  const r = coachWorld(url ?? "");
  let m: Member;
  let game: string;
  let coachRef: string;
  let threadRef: string;

  before(async () => {
    await a.setup();
    await r.setup();
    m = await a.member("cache");
    game = (await a.games(m, ["GAME"])).GAME!;
    const s = await a.ask(m, g01Ask(game));
    coachRef = frameOf(s.frames, "meta")!.data.coachMessageRef;
    threadRef = frameOf(s.frames, "meta")!.data.threadRef;
  });
  after(async () => {
    await a.teardown();
    await r.teardown();
  });

  it("CO-3 / CO-4 streams: no-cache, no-transform; their errors private, no-store; never a max-age", async () => {
    const ok = await a.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss?" }));
    assert.equal(ok.res.headers.get("cache-control"), "no-cache, no-transform");
    assert.equal(ok.res.headers.get("x-accel-buffering"), "no");
    assert.equal(cacheable(ok.res), null);
    const fb = await a.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why, again?" }), { fault: "unverified_twice" });
    const retry = await a.retry(m, frameOf(fb.frames, "meta")!.data.coachMessageRef);
    assert.equal(retry.res.headers.get("cache-control"), "no-cache, no-transform");
    const errors = [
      await a.ask(m, { nope: true }),
      await a.ask(m, g01Ask("cunknown00000000000000000")),
      await a.ask(m, g01Ask(game), { signedOut: true }),
      await a.ask(m, g01Ask(game), { flags: "" }),
      await a.retry(m, coachRef),
      await a.retry(m, "cunknown00000000000000000"),
    ];
    for (const e of errors) {
      assert.ok(e.status >= 400, e.text);
      assert.equal(cacheable(e.res), null, `${e.status} ${e.text}`);
      assert.match(e.res.headers.get("cache-control") ?? "", /no-store/);
    }
  });

  it("CO-1, CO-2, CO-5, CO-6, CO-7, CO-8, CO-9: never a max-age, success or error; CO-8 a strong ETag and 304", async () => {
    const calls = [
      await r.call("context", "GET", "/api/coach/context", m, { query: { scope: "game", gameRef: game } }),
      await r.call("context", "GET", "/api/coach/context", m, { query: { scope: "game", gameRef: "cunknown00000000000000000" } }),
      await r.call("threadMessages", "GET", `/api/coach/threads/${threadRef}/messages`, m, { params: { ref: threadRef } }),
      await r.call("message", "GET", `/api/coach/messages/${coachRef}`, m, { params: { ref: coachRef } }),
      await r.call("message", "GET", "/api/coach/messages/cunknown00000000000000000", m, { params: { ref: "cunknown00000000000000000" } }),
      await r.call("hint", "POST", "/api/coach/hint", m, { body: { fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19", bestUci: "f1f5", level: 1, pv: ["f1f5", "g3h2"] } }),
      await r.call("feedback", "POST", `/api/coach/messages/${coachRef}/feedback`, m, { params: { ref: coachRef }, body: { rating: "up" } }),
      await r.call("stop", "POST", `/api/coach/messages/${coachRef}/stop`, m, { params: { ref: coachRef } }),
      await r.call("suggestions", "GET", "/api/coach/suggestions", m, { query: { scope: "general" } }),
    ];
    for (const c of calls) assert.equal(cacheable(c.res), null, `${c.res.status} ${c.res.url}`);
    const sug = calls.at(-1)!.res;
    const etag = sug.headers.get("etag");
    assert.match(etag ?? "", /^"[^"]+"$/, "a strong ETag");
    assert.equal(sug.headers.get("cache-control"), "private, no-cache");
    const again = await r.call("suggestions", "GET", "/api/coach/suggestions", m, { query: { scope: "general" }, headers: { "if-none-match": etag! } });
    assert.equal(again.res.status, 304);
    assert.equal(cacheable(again.res), null);
  });
});
