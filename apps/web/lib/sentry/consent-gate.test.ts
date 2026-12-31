// lib/sentry/consent-gate.ts (fix-r4, staging 2026-12-15 finding 14): before consent only error capture leaves the
// browser; sessions, traces, metrics and logs need the analytics choice, replay the replay choice; the choice is read
// at send time.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACCEPT_ALL, NO_CONSENT, type ConsentChoice } from "@/lib/consent/cookie";
import { consentGatedTransport, consentTracesSampler, currentConsent, filterEnvelope, itemAllowed, type EnvelopeLike } from "./consent-gate";

const env = (...types: string[]): EnvelopeLike => [{ sent_at: "x" }, types.map((type) => [{ type }, {}] as [{ type: string }, unknown])];
const typesOf = (e: EnvelopeLike | null): string[] | null => (e ? e[1].map((i) => String(i[0].type)) : null);
const ANALYTICS_ONLY: ConsentChoice = { analytics: true, replay: false, marketing: false };

describe("itemAllowed / filterEnvelope", () => {
  it("no choice or a rejection: errors and feedback only", () => {
    for (const t of ["event", "feedback", "user_report", "attachment"]) assert.equal(itemAllowed(t, NO_CONSENT), true, t);
    for (const t of ["session", "sessions", "transaction", "span", "trace_metric", "statsd", "log", "client_report", "profile", "replay_event", "replay_recording", "something_new"]) {
      assert.equal(itemAllowed(t, NO_CONSENT), false, t);
    }
  });
  it("analytics allows sessions, traces, metrics and logs; replay still needs its own choice", () => {
    for (const t of ["session", "transaction", "trace_metric", "log", "client_report"]) assert.equal(itemAllowed(t, ANALYTICS_ONLY), true, t);
    assert.equal(itemAllowed("replay_recording", ANALYTICS_ONLY), false);
    assert.equal(itemAllowed("replay_recording", ACCEPT_ALL), true);
  });
  it("a session-only envelope is dropped; a mixed one keeps its error; an allowed one is passed as is", () => {
    assert.equal(filterEnvelope(env("session"), NO_CONSENT), null);
    assert.deepEqual(typesOf(filterEnvelope(env("event", "client_report"), NO_CONSENT)), ["event"]);
    const all = env("event", "session");
    assert.equal(filterEnvelope(all, ANALYTICS_ONLY), all);
  });
});

describe("consentGatedTransport", () => {
  it("filters at send time, so a withdrawal applies to the next envelope; nothing is sent for an empty one", async () => {
    let consent: ConsentChoice = ACCEPT_ALL;
    const sent: (string[] | null)[] = [];
    const make = consentGatedTransport(
      () => ({ send: async (e: EnvelopeLike) => (sent.push(typesOf(e)), {}), flush: async (timeout?: number) => timeout !== 0 }),
      () => consent,
    );
    const t = make({});
    await t.send(env("transaction"));
    consent = NO_CONSENT;
    await t.send(env("transaction"));
    await t.send(env("session", "event"));
    assert.deepEqual(sent, [["transaction"], ["event"]]);
    assert.equal(await t.flush(100), true);
  });
});

describe("consentTracesSampler / currentConsent", () => {
  it("samples client traces only with the analytics choice", () => {
    let consent: ConsentChoice = NO_CONSENT;
    const sampler = consentTracesSampler(0.1, () => consent);
    assert.equal(sampler(), 0);
    consent = ANALYTICS_ONLY;
    assert.equal(sampler(), 0.1);
  });
  it("reads the rc_consent cookie; none or garbage is no consent", () => {
    assert.deepEqual(currentConsent(() => null), NO_CONSENT);
    assert.deepEqual(currentConsent(() => "rc_consent=junk"), NO_CONSENT);
    assert.equal(currentConsent(() => "a=1; rc_consent=v1:1:0:0:1765000000:abcdefghijklmnop").analytics, true);
  });
});
