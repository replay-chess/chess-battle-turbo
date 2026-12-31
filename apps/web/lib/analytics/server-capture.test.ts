// fix-r28: the generic server capture. Only consent-exempt (server) events, only with their exact property set;
// person properties ride outside the strict check; nothing throws.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseEvent } from "@repo/analytics";
import { captureServerEvent, personProperties, setServerEventSink } from "./server-capture";

type Sent = { event: string; properties: Record<string, unknown>; distinctId: string };

describe("captureServerEvent (fix-r28)", () => {
  const sent: Sent[] = [];
  let restore: (() => void) | null = null;
  const record = () => {
    sent.length = 0;
    restore = setServerEventSink((event, properties, distinctId) => void sent.push({ event, properties, distinctId }));
  };
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it("sends a registered server event with app_env, keyed by the ref", async () => {
    record();
    assert.equal(await captureServerEvent("home_rendered", {}, "u_ref"), true);
    assert.equal(await captureServerEvent("review_rendered", { analysis_state: "done" }, "u_ref"), true);
    assert.deepEqual(sent.map((e) => [e.event, e.distinctId, e.properties.app_env]), [
      ["home_rendered", "u_ref", "local"],
      ["review_rendered", "u_ref", "local"],
    ]);
    for (const e of sent) assert.deepEqual(parseEvent(e.event, e.properties), { ok: true });
  });

  it("drops a wrong property set, an unregistered event and a client event", async () => {
    record();
    assert.equal(await captureServerEvent("review_rendered", { analysis_state: "done", ref: "abc" }, "u_ref"), false);
    assert.equal(await captureServerEvent("contact_received", { topic: "billing", signed_in: true, delivery: "sent", message: "hello" }, "u_ref"), false);
    assert.equal(await captureServerEvent("made_up", {}, "u_ref"), false);
    assert.equal(await captureServerEvent("home_viewed", { state: "populated", due: 0, has_continue: false }, "u_ref"), false, "client events wait for consent");
    assert.deepEqual(sent, []);
  });

  it("person properties ride as $set / $set_once, outside the strict schema", async () => {
    record();
    await captureServerEvent("entitlement_changed", { member_state: "trial", plan: "monthly", plan_interval: "month" }, "u_ref", {
      set: { member_state: "trial", plan: "monthly", plan_interval: "month" },
      setOnce: { signup_method: "google" },
    });
    assert.deepEqual(sent[0]!.properties.$set, { member_state: "trial", plan: "monthly", plan_interval: "month" });
    assert.deepEqual(sent[0]!.properties.$set_once, { signup_method: "google" });
    assert.deepEqual(parseEvent("entitlement_changed", sent[0]!.properties), { ok: true });
    assert.deepEqual(personProperties({ set: {} }), {});
  });

  it("an anonymous event creates no person profile and carries no person properties", async () => {
    record();
    await captureServerEvent("contact_received", { topic: "bug", signed_in: false, delivery: "failed" }, "anonymous", { anonymous: true, set: { plan: "monthly" } });
    assert.equal(sent[0]!.properties.$process_person_profile, false);
    assert.equal("$set" in sent[0]!.properties, false);
  });

  it("without a sink and without a key it accepts and sends nothing", async () => {
    assert.equal(await captureServerEvent("home_rendered", {}, "u_ref"), true);
  });
});
