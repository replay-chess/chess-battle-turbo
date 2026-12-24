// The game server's product events and consent (docs/native/BACKEND-COMPLIANCE.md C1): with a real posthog-node client
// against a local sink, only the players who allow analytics are sent, and a failed lookup sends nobody.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createPostHogTelemetry } from "../src/obs/posthog";
import type { Logger } from "../src/ports";

const YES = "cmyesaccount0000000000001";
const NO = "cmnoaccount00000000000001";

describe("PostHog events of the game server", () => {
  let server: Server;
  let host: string;
  let received: { event: string; distinct_id: string; timestamp: string }[] = [];
  const warnings: string[] = [];
  const log = { warn: (m: string) => void warnings.push(m) } as unknown as Logger;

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

  it("sends the players who allow analytics, with one lookup for the pair", async () => {
    received = [];
    let lookups = 0;
    const telemetry = createPostHogTelemetry({ key: "phc_test", host }, log, {
      allowed: async (refs) => (lookups++, new Set(refs.filter((r) => r === YES))),
    });
    telemetry.capture("game_started", YES, { mode: "quick" });
    telemetry.capture("game_started", NO, { mode: "quick" });
    await telemetry.shutdown(4_000);
    assert.deepEqual(received.map((e) => [e.event, e.distinct_id]), [["game_started", YES]]);
    assert.equal(lookups, 1);
  });

  it("sends nothing when the choice cannot be read, and says so in the log", async () => {
    received = [];
    const telemetry = createPostHogTelemetry({ key: "phc_test", host }, log, { allowed: () => Promise.reject(new Error("permission denied")) });
    telemetry.capture("game_ended", YES, { mode: "quick" });
    await telemetry.shutdown(4_000);
    assert.deepEqual(received, []);
    assert.ok(warnings.some((w) => w.includes("consent lookup")));
  });

  it("a lookup that never answers does not hold up the shutdown", async () => {
    const telemetry = createPostHogTelemetry({ key: "phc_test", host }, log, { allowed: () => new Promise(() => undefined) });
    telemetry.capture("game_ended", YES, {});
    const started = Date.now();
    await telemetry.shutdown(200);
    assert.ok(Date.now() - started < 3_000);
  });
});
