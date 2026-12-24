// The worker's product events and consent (docs/native/BACKEND-COMPLIANCE.md C1): what a member did is sent only for a
// member who allows analytics; a delivery count goes out without the member's reference; one lookup per batch.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import type { Statement } from "../db/client";
import { silentLogger } from "./log";
import { createProductEvents, workerConsentLookup } from "./posthog";

const YES = "cmyesaccount0000000000001";
const NO = "cmnoaccount00000000000001";
const STARTED = { wait_ms: 10, attempt: 1, resumed_from_ply: 0, priority: 80, band: "80+" } as const;

describe("PostHog events of the worker", () => {
  let server: Server;
  let host: string;
  let received: { event: string; distinct_id: string; properties: Record<string, unknown> }[] = [];

  before(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks);
        const text = (req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
        if (req.url?.startsWith("/batch")) received.push(...(JSON.parse(text) as { batch: typeof received }).batch);
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());

  it("sends a member's events only with consent, and a delivery count without the member", async () => {
    received = [];
    const statements: Statement[] = [];
    const db = {
      query: async (s: Statement) => {
        statements.push(s);
        return [{ ref: YES }] as never;
      },
    };
    const events = createProductEvents({ key: "phc_test", host }, "test", silentLogger, { allowed: workerConsentLookup(db) });
    for (const ref of [YES, NO]) {
      events.capture("analysis_started", ref, STARTED);
      events.capture("notification_sent", ref, { kind: "MISTAKES_DUE", channel: "push", lagSec: 3 });
    }
    await events.flush();
    await events.shutdown(4_000);
    assert.deepEqual(received.map((e) => [e.event, e.distinct_id]), [
      ["analysis_started", YES],
      ["notification_sent", YES],
      ["notification_sent", "system:service"],
    ]);
    assert.equal(received[2]!.properties.$process_person_profile, false);
    assert.ok(!JSON.stringify(received).includes(NO));
    assert.equal(statements.length, 1);
    assert.deepEqual(statements[0]!.values, [[YES, NO]]);
  });

  it("a refused lookup (the role file is not applied) sends delivery counts only", async () => {
    received = [];
    const events = createProductEvents({ key: "phc_test", host }, "test", silentLogger, { allowed: () => Promise.reject(new Error("permission denied for table user_settings")) });
    events.capture("analysis_started", YES, STARTED);
    events.capture("notification_failed", YES, { kind: "MISTAKES_DUE", channel: "push", code: "gone" } as never);
    await events.shutdown(4_000);
    assert.deepEqual(received.map((e) => [e.event, e.distinct_id]), [["notification_failed", "system:service"]]);
  });
});
