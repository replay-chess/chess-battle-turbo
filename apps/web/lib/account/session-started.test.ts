// fix-r28: Clerk `session.created` → `auth_session_started` under the member's ref, after the response; nothing for a
// session whose user has no row yet, or a payload without a user.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isConsentExempt, parseEvent } from "@repo/analytics";
import { handleClerkEvent } from "@/lib/webhooks/clerk-events";
import { onSessionCreated, type SessionStartedDeps } from "./session-started";

function harness(row: { id: bigint; ref: string } | null) {
  const tasks: (() => unknown)[] = [];
  const events: [string, unknown, string][] = [];
  const lookups: string[] = [];
  const deps: SessionStartedDeps = {
    rowByClerkId: async (id) => (lookups.push(id), row),
    after: (task) => void tasks.push(task),
    capture: async (event, props, distinctId) => void events.push([event, props, distinctId]),
  };
  return { deps, tasks, events, lookups };
}

describe("session.created → auth_session_started (fix-r28)", () => {
  const event = { type: "session.created", data: { id: "sess_1", user_id: "user_abc", status: "active" } };

  it("a known user: applied, one event under the ref, sent after the response", async () => {
    const h = harness({ id: 7n, ref: "cref7" });
    const out = await onSessionCreated(event, h.deps);
    assert.deepEqual(out, { status: "applied", changed: false, userId: 7n, userRef: "cref7" });
    assert.deepEqual(h.lookups, ["user_abc"]);
    assert.deepEqual(h.events, [], "nothing is sent inside the request");
    for (const t of h.tasks) await t();
    assert.deepEqual(h.events, [["auth_session_started", {}, "cref7"]]);
    assert.equal(parseEvent("auth_session_started", {}).ok, true);
    assert.ok(isConsentExempt("auth_session_started"));
  });

  it("the outcome names no claims: the route writes nothing to Clerk for it", async () => {
    const out = await onSessionCreated(event, harness({ id: 7n, ref: "cref7" }).deps);
    assert.equal(out.claims, undefined);
  });

  it("a user without a row yet: unmatched, nothing sent", async () => {
    const h = harness(null);
    assert.deepEqual(await onSessionCreated(event, h.deps), { status: "unmatched", changed: false });
    assert.equal(h.tasks.length, 0);
  });

  it("a payload without a user id: ignored, no read", async () => {
    const h = harness({ id: 7n, ref: "cref7" });
    for (const data of [{}, { user_id: "" }, { user_id: 5 }, null]) {
      const out = await onSessionCreated({ type: "session.created", data } as never, h.deps);
      assert.equal(out.status, "ignored");
    }
    assert.deepEqual(h.lookups, []);
    assert.equal(h.tasks.length, 0);
  });

  it("P1's handler still ignores session events (the event is handled before it)", async () => {
    const out = await handleClerkEvent(event as never, {} as never);
    assert.equal(out.status, "ignored");
  });
});
