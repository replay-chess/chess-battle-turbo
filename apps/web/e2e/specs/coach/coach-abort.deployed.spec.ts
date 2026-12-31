// Deployed abort acceptance (phase-07 plan §12.3 "Deployed abort acceptance", D19: Vercel `supportsCancellation`).
// @p7 @deployed
//
// Against a deployed site (E2E_BASE_URL, P1's post-deploy-dev.yml after each dev deploy) or a local production build:
// member A asks a general question (CO-3) from the page with `fetch`, reads the SSE stream until the first `sentence`
// frame, then aborts the request (the browser closes the connection, as a member closing the tab does). The answer row
// must be `aborted` within 2 s (read through CO-5, the member's own GET: no database access is needed on a deployment)
// and the day's fair-use meter moves by exactly one (CO-1 `quota.remainingToday`): round 9 counts an answer stopped
// after a chess sentence was shown, once.
// The contract (D19; FIX-C R6-5, CAT-16 for where it does not hold): a disconnect the function sees aborts the answer
// (the CO-9 Stop beacon is the second path, for a platform that never shows the function the disconnect). So the abort
// has to land while the answer is still open. Round 9 clean-up (item 2): under the `slow` fault it did not always:
// with the direct answer held back for the model's first claim, an answer whose model JSON had one usable item (member
// A's data changes run to run) said its first sentence as it ended, and the row was rightly COMPLETE. A test server's
// e2e token now sends the `timeout` fault instead: the server's direct answer comes first, then the model hangs until
// the answer's 45 s deadline, so the abort always lands mid-answer. A deployment's real model is still writing anyway.
import { coachDevice, expect, gotoOk, test } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach abort (deployed)", () => {
  test.use(coachDevice("desktop-1440"));

  test("a stream aborted after its first sentence is ABORTED within 2 s and counted once @p7 @deployed", async ({ page, member }) => {
    test.setTimeout(180_000);
    await member("A");
    await gotoOk(page, "/home");
    const quota = async () => {
      const res = await page.request.get("/api/coach/context?scope=general");
      expect(res.status()).toBe(200);
      return ((await res.json()) as { data: { quota: { remainingToday: number } } }).data.quota.remainingToday;
    };
    const before = await quota();
    const token = process.env.E2E_TEST_TOKEN ?? "";
    const out = await page.evaluate(
      async ({ token, question }) => {
        const ctrl = new AbortController();
        const res = await fetch("/api/coach/messages", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream", ...(token ? { "x-e2e-token": token, "x-rc-fault": "timeout" } : {}) },
          body: JSON.stringify({ clientId: crypto.randomUUID(), scope: "general", kind: "typed", question }),
          signal: ctrl.signal,
        });
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = "";
        let ref = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return { status: res.status, ref, abortedAt: 0, sawSentence: false, events: [...buf.matchAll(/event: (\w+)/g)].map((m) => m[1]).join(","), tail: buf.slice(-600) };
          buf += dec.decode(value, { stream: true });
          const meta = /event: meta\ndata: (\{.*\})/.exec(buf);
          if (meta && !ref) ref = (JSON.parse(meta[1]!) as { coachMessageRef: string }).coachMessageRef;
          if (/event: sentence\n/.test(buf)) {
            ctrl.abort();
            return { status: res.status, ref, abortedAt: Date.now(), sawSentence: true, events: "", tail: "" };
          }
        }
      },
      { token, question: `What should I study this week? ${Math.random().toString(36).slice(2, 6)}` },
    );
    expect(out.status).toBe(200);
    expect(out.sawSentence, `the stream reached a sentence before the abort (events: ${out.events}; tail: ${out.tail})`).toBe(true);
    expect(out.ref).toMatch(/\S+/);
    await expect
      .poll(async () => ((await (await page.request.get(`/api/coach/messages/${out.ref}`)).json()) as { data: { status: string } }).data.status, {
        timeout: 2_000,
        intervals: [100],
      })
      .toBe("aborted");
    // (A sentence the member saw: counted once, never more.)
    await expect.poll(async () => quota(), { timeout: 5_000 }).toBe(before - 1);
  });
});
