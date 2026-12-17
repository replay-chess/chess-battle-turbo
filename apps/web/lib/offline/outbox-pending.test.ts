// fix-r7 (staging run 9: a full load of /train/bank 0.4 s after a grade click painted the old counts for ~1 s): the
// inline script marks the page before the first paint when this member's outbox hint says attempts wait, and the mark
// is cleared once the training reads came back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { OUTBOX_PENDING_ATTR, outboxPendingScript, trainingReadsSettled } from "./outbox-pending";

function run(script: string, stored: Record<string, string>) {
  const attrs = new Map<string, string>();
  const timers: (() => void)[] = [];
  const doc = { documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k) } };
  const ls = { getItem: (k: string) => stored[k] ?? null };
  new Function("document", "localStorage", "setTimeout", script)(doc, ls, (fn: () => void) => timers.push(fn));
  return { attrs, timers };
}

test("the script marks the page only for this member's queued attempts, and unmarks itself later", () => {
  const s = outboxPendingScript("cmember0000000000000000001");
  const queued = run(s, { "rc.outbox.cmember0000000000000000001": "1" });
  assert.equal(queued.attrs.has(OUTBOX_PENDING_ATTR), true);
  queued.timers.forEach((t) => t());
  assert.equal(queued.attrs.has(OUTBOX_PENDING_ATTR), false, "the 8 s fallback");
  assert.equal(run(s, {}).attrs.has(OUTBOX_PENDING_ATTR), false, "nothing queued");
  assert.equal(run(s, { "rc.outbox.cother00000000000000000001": "3" }).attrs.has(OUTBOX_PENDING_ATTR), false, "another member's queue");
  assert.equal(run(s, { "rc.outbox.cmember0000000000000000001.lessonEvents": "2" }).attrs.has(OUTBOX_PENDING_ATTR), false, "another kind");
  assert.doesNotMatch(outboxPendingScript("</script><b>"), /<\/script>/, "a ref can never close the script");
});

test("trainingReadsSettled waits while a training read is fetching", async () => {
  const qc = new QueryClient();
  let release!: () => void;
  void qc.fetchQuery({ queryKey: ["train", "bank", "list"], queryFn: () => new Promise((r) => (release = () => r(1))) });
  let done = false;
  const p = trainingReadsSettled(qc, 2_000, (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))).then(() => (done = true));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(done, false);
  release();
  await p;
  assert.equal(done, true);
});
