// The minimum-version step of route() (docs/native R10, 01-http-api.md A1): who is checked, who is not, and the 426.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getEndpoint, HTTP_ENDPOINTS } from "@repo/contracts/http/registry";
import type { EndpointDef } from "@repo/contracts/http/endpoint";
import type { ClientVersions } from "@repo/contracts/http/system";
import { VERSION_EXEMPT_IDS, clientVersionGate, isVersionExempt } from "./client-version-gate";

const STORE = "https://apps.apple.com/app/id6480000001";
const versions = (min: string | null): ClientVersions => ({
  ios: { min, latest: "2.0.0", storeUrl: STORE },
  android: { min: null, latest: null, storeUrl: null },
});
const gate = (id: string, header: string | null, min: string | null = "1.4.0") => {
  let reads = 0;
  const run = clientVersionGate(getEndpoint(id as "me.get") as EndpointDef, new Headers(header === null ? {} : { "x-rc-client": header }), async () => {
    reads += 1;
    return versions(min);
  });
  return run.then((error) => ({ error, reads }));
};

describe("clientVersionGate", () => {
  it("below the minimum → client_upgrade_required with the version and the store page", async () => {
    const { error } = await gate("me.get", "ios/1.3.9 (12)");
    assert.equal(error?.code, "client_upgrade_required");
    assert.equal(error?.status, 426);
    assert.deepEqual(error?.details, { minVersion: "1.4.0", storeUrl: STORE });
  });

  it("at or above it, the other platform, or no minimum → nothing", async () => {
    assert.equal((await gate("me.get", "ios/1.4.0 (12)")).error, null);
    assert.equal((await gate("me.get", "android/0.0.1 (1)")).error, null);
    assert.equal((await gate("me.get", "ios/0.0.1 (1)", null)).error, null);
  });

  it("a request without the header (the web) never reads the versions", async () => {
    assert.deepEqual(await gate("me.get", null), { error: null, reads: 0 });
    assert.deepEqual(await gate("me.get", "web/0.0.1"), { error: null, reads: 0 });
  });

  it("the notice, health, support, the tap beacon and the token removal stay open; so do webhooks, cron and internal routes", async () => {
    for (const id of VERSION_EXEMPT_IDS) assert.deepEqual(await gate(id, "ios/0.0.1 (1)"), { error: null, reads: 0 }, id);
    const all = HTTP_ENDPOINTS as readonly EndpointDef[];
    for (const e of all.filter((x) => ["webhook", "cron", "internal"].includes(x.auth))) assert.equal(isVersionExempt(e), true, e.id);
    for (const id of VERSION_EXEMPT_IDS) assert.ok(all.some((e) => e.id === id), `${id} is a registry id`);
  });
});
