/**
 * The coach's Sentry spans and metrics on a real Postgres (phase-07 plan §10.2, §12.8 item 8, owner test T13): one
 * CO-3 answer is a `coach.request` root (with the request id) whose children are `coach.prestream` (`coach.usage`,
 * `coach.context`, `coach.insert`), `coach.prompt`, `llm.stream` (model, attempt, tokens, stop reason, aborted_by),
 * `coach.verify` (sentences, failed rules) and `coach.persist`; a client stop reports `coach.stop_latency_ms`; the root
 * ends with the answer's outcome once the row is persisted.
 *
 * Data: answers produced by CO-3 (mock provider) on the P3 review seed's G-01 game. The Sentry SDK is the only fake
 * (an outside party): a recording stand-in loaded through lib/sentry/lazy.ts's importer seam, with async-context
 * parents. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { after, before, describe, it } from "node:test";
import { loadSentry, resetSentryForTests } from "@/lib/sentry/lazy";
import { askWorld, frameOf, g01Ask } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

type Rec = { name: string; parent: string | null; attributes: Record<string, unknown>; ended: boolean };

/** A recording Sentry stand-in: spans with their async-context parent, metrics, captures; anything else is a no-op. */
function recordingSentry() {
  const spans: Rec[] = [];
  const metrics: { kind: string; name: string; value: number; attributes: Record<string, unknown> }[] = [];
  const captures: { tags: Record<string, string> }[] = [];
  const active = new AsyncLocalStorage<Rec>();
  const open = (o: { name: string; attributes?: Record<string, unknown> }): Rec => {
    const r: Rec = { name: o.name, parent: active.getStore()?.name ?? null, attributes: { ...(o.attributes ?? {}) }, ended: false };
    spans.push(r);
    return r;
  };
  const handle = (r: Rec) => ({ setAttributes: (a: Record<string, unknown>) => Object.assign(r.attributes, a), end: () => void (r.ended = true) });
  const api = {
    startSpan: (o: { name: string; attributes?: Record<string, unknown> }, cb: (span: unknown) => unknown) => {
      const r = open(o);
      return active.run(r, () => {
        const out = cb(handle(r));
        if (out instanceof Promise) return out.finally(() => (r.ended = true));
        r.ended = true;
        return out;
      });
    },
    startSpanManual: (o: { name: string; attributes?: Record<string, unknown> }, cb: (span: unknown) => unknown) => {
      const r = open(o);
      return active.run(r, () => cb(handle(r)));
    },
    startInactiveSpan: (o: { name: string; attributes?: Record<string, unknown> }) => handle(open(o)),
    captureException: (_e: unknown, hint?: { tags?: Record<string, string> }) => void captures.push({ tags: hint?.tags ?? {} }),
    captureMessage: () => undefined,
    metrics: {
      distribution: (name: string, value: number, o?: { attributes?: Record<string, unknown> }) => void metrics.push({ kind: "distribution", name, value, attributes: o?.attributes ?? {} }),
      count: (name: string, value: number, o?: { attributes?: Record<string, unknown> }) => void metrics.push({ kind: "count", name, value, attributes: o?.attributes ?? {} }),
      gauge: () => undefined,
    },
  };
  // Not a thenable (`then` stays undefined), so the lazy loader's promise resolves with it.
  const sdk = new Proxy(api as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : k === "then" || typeof k === "symbol" ? undefined : () => undefined) });
  return { sdk, spans, metrics, captures };
}

describe("coach Sentry spans (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const rec = recordingSentry();
  const savedDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

  before(async () => {

    // Round 9: the model's paths (fallback, regenerate) on a question with a direct answer: the lead waits for the model.

    (await import("@/lib/coach/ask.server")).setAskDepsForTests({ earlyLead: false });
    await w.setup();
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://public@sentry.invalid/1";
    resetSentryForTests();
    assert.ok(await loadSentry(async () => rec.sdk as never));
  });
  after(async () => {
    resetSentryForTests();
    if (savedDsn === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    else process.env.NEXT_PUBLIC_SENTRY_DSN = savedDsn;
    await w.teardown();
  });

  /** Waits for the root of the last answer to end (the stream outlives the response). */
  async function rootEnded(): Promise<Rec> {
    for (let i = 0; i < 100; i++) {
      const root = rec.spans.filter((s) => s.name === "coach.request").at(-1);
      if (root?.ended) return root;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("coach.request never ended");
  }

  it("a verified answer: coach.request → prestream (usage, context, insert), prompt, llm.stream, verify, persist", async () => {
    const m = await w.member("spans-ok");
    const game = (await w.games(m, ["GAME"])).GAME!;
    rec.spans.length = 0;
    const r = await w.ask(m, g01Ask(game));
    assert.equal(r.status, 200, r.text);
    assert.equal(frameOf(r.frames, "done")!.data.verified, true);
    const root = await rootEnded();
    assert.equal(root.parent, null, "the root of the answer");
    assert.match(String(root.attributes.request_id), /\S/);
    assert.equal(root.attributes.status, "complete");
    assert.equal(root.attributes.counted, true);

    const child = (name: string) => rec.spans.filter((s) => s.name === name);
    const parentOf = (name: string) => child(name).map((s) => s.parent);
    assert.deepEqual(parentOf("coach.prestream"), ["coach.request"]);
    assert.deepEqual(parentOf("coach.usage"), ["coach.prestream"]);
    assert.deepEqual(parentOf("coach.context"), ["coach.prestream"]);
    assert.deepEqual(parentOf("coach.insert"), ["coach.prestream"]);
    assert.deepEqual(parentOf("coach.prompt"), ["coach.request"]);
    assert.deepEqual(parentOf("coach.persist"), ["coach.request"]);
    assert.ok(child("llm.stream").length >= 1);
    for (const s of child("llm.stream")) {
      assert.equal(s.parent, "coach.request");
      for (const k of ["model", "attempt", "input_tokens", "cache_read", "output_tokens", "stop_reason", "aborted_by"]) assert.ok(k in s.attributes, `llm.stream.${k}`);
      assert.ok(Number(s.attributes.input_tokens) > 0);
    }
    const verify = child("coach.verify");
    assert.equal(verify.length, 1);
    assert.equal(verify[0]!.parent, "coach.request");
    assert.ok(Number(verify[0]!.attributes.sentences) >= 1);
    assert.equal(verify[0]!.attributes.failed_rules, "");
    assert.equal(child("coach.persist")[0]!.attributes.status, "COMPLETE");
  });

  it("a regenerate: two llm.stream spans (attempt 1 and 2) and the failed rule on the first verify", async () => {
    const m = await w.member("spans-regen");
    const game = (await w.games(m, ["GAME"])).GAME!;
    rec.spans.length = 0;
    const r = await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss? (spans)" }), { fault: "unverified_once" });
    assert.equal(r.status, 200, r.text);
    await rootEnded();
    const streams = rec.spans.filter((s) => s.name === "llm.stream");
    assert.deepEqual([...new Set(streams.map((s) => s.attributes.attempt))], [1, 2]);
    const verify = rec.spans.filter((s) => s.name === "coach.verify");
    assert.equal(verify.length, 2);
    assert.notEqual(verify[0]!.attributes.failed_rules, "", "the rule that failed attempt 1");
  });

  it("a client stop: ABORTED persisted and coach.stop_latency_ms reported (source client)", async () => {
    const m = await w.member("spans-stop");
    const game = (await w.games(m, ["GAME"])).GAME!;
    rec.spans.length = 0;
    rec.metrics.length = 0;
    const ac = new AbortController();
    const r = await w.ask(m, g01Ask(game), { fault: "slow", signal: ac.signal, onFrame: (f) => void (f.event === "sentence" && ac.abort()) });
    const row = await w.coachRow(frameOf(r.frames, "meta")!.data.coachMessageRef);
    assert.equal(row.status, "ABORTED");
    const root = await rootEnded();
    assert.equal(root.attributes.status, "aborted");
    const stop = rec.metrics.filter((x) => x.name === "coach.stop_latency_ms");
    assert.equal(stop.length, 1);
    assert.equal(stop[0]!.attributes.source, "client");
    assert.ok(stop[0]!.value >= 0 && stop[0]!.value < 2_000, `${stop[0]!.value} ms`);
    assert.equal(rec.spans.find((s) => s.name === "llm.stream")?.attributes.aborted_by, "client");
  });
});
