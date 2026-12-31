// fix-r28: the worker's batch event for imported games, `member_state` on `review_text_generated`, and no GeoIP
// lookup on what the worker sends (posthog-node marks every event `$geoip_disable`).
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { after, before, describe, it } from "node:test";
import { silentLogger } from "./log";
import { RecordingProductEvents, createProductEvents } from "./posthog";

describe("fix-r28 worker events", () => {
  it("analysis_batch_queued: one event per batch with its count; an empty batch is refused", () => {
    const events = new RecordingProductEvents();
    events.capture("analysis_batch_queued", "u_ref", { source: "lichess", count: 37, reason: "import" });
    events.capture("analysis_batch_queued", "u_ref", { source: "chesscom", count: 412, reason: "backlog_release" });
    events.capture("analysis_batch_queued", "u_ref", { source: "chesscom", count: 0, reason: "import" });
    assert.deepEqual(
      events.named("analysis_batch_queued").map((e) => [e.props.source, e.props.count, e.props.reason, e.props.app_env]),
      [["lichess", 37, "import", "test"], ["chesscom", 412, "backlog_release", "test"]],
    );
    assert.equal(events.refused.length, 1);
  });

  it("review_text_generated carries member_state (free | trial | member)", () => {
    const events = new RecordingProductEvents();
    const base = { status: "ready", ms: 2_100, costMicroUsd: 310, failedFields: 0, regenerated: false, promptVersion: 3 } as const;
    events.capture("review_text_generated", "u_ref", { ...base, member_state: "trial" });
    events.capture("review_text_generated", "u_ref", { ...base, member_state: "paid" as never });
    assert.deepEqual(events.named("review_text_generated").map((e) => e.props.member_state), ["trial"]);
    assert.equal(events.refused.length, 1);
  });
});

describe("fix-r28 worker PostHog client", () => {
  let server: Server;
  const batch: { event: string; properties: Record<string, unknown> }[] = [];

  before(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks);
        const text = (req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
        if (req.url?.startsWith("/batch")) batch.push(...(JSON.parse(text) as { batch: typeof batch }).batch);
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  after(() => {
    server?.close();
  });

  it("sends with GeoIP disabled", async () => {
    const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const events = createProductEvents({ key: "phc_test", host }, "test", silentLogger, { flushAt: 1 });
    events.capture("analysis_batch_queued", "u_ref", { source: "lichess", count: 3, reason: "import" });
    await events.shutdown();
    const sent = batch.find((e) => e.event === "analysis_batch_queued");
    assert.ok(sent, "the event reached the sink");
    assert.equal(sent.properties.$geoip_disable, true);
    assert.equal(sent.properties.app_env, "test");
  });
});
