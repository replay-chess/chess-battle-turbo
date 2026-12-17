// Deployed abort acceptance (phase-07 plan §12.3 "Deployed abort acceptance", D19: Vercel `supportsCancellation`).
// @p7 @deployed
//
// Against a deployed site (E2E_BASE_URL, P1's post-deploy-dev.yml after each dev deploy) or a local production build:
// member A asks a general question (CO-3) from the page with `fetch`, reads the SSE stream until the first `sentence`
// frame, then aborts the request (the browser closes the connection, as a member closing the tab does). The answer row
// must be `aborted` within 2 s (read through CO-5, the member's own GET: no database access is needed on a deployment)
// and the day's fair-use meter moves by exactly one (CO-1 `quota.remainingToday`): round 9 counts an answer stopped
// after a chess sentence was shown, once. The question has no direct answer, so its first sentence is the model's
// (paced by `slow`) and the abort lands mid-answer. The `slow` fault (a test server's e2e token)
// paces the mock provider so the abort lands mid-answer; a deployment whose provider is a real model streams slower than
// that anyway.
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
          headers: { "content-type": "application/json", accept: "text/event-stream", ...(token ? { "x-e2e-token": token, "x-rc-fault": "slow" } : {}) },
          body: JSON.stringify({ clientId: crypto.randomUUID(), scope: "general", kind: "typed", question }),
          signal: ctrl.signal,
        });
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = "";
        let ref = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return { status: res.status, ref, abortedAt: 0, sawSentence: false };
          buf += dec.decode(value, { stream: true });
          const meta = /event: meta\ndata: (\{.*\})/.exec(buf);
          if (meta && !ref) ref = (JSON.parse(meta[1]!) as { coachMessageRef: string }).coachMessageRef;
          if (/event: sentence\n/.test(buf)) {
            ctrl.abort();
            return { status: res.status, ref, abortedAt: Date.now(), sawSentence: true };
          }
        }
      },
      { token, question: `Tell me something about my games ${Math.random().toString(36).slice(2, 6)}` },
    );
    expect(out.status).toBe(200);
    expect(out.sawSentence, "the stream reached a sentence before the abort").toBe(true);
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
