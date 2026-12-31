// The (app) layout's consent seed (lib/consent/seed.server.ts; verify-2 UI M3).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StoredConsent } from "./client";
import { consentSeedFor } from "./seed.server";

const STORED: StoredConsent = { v: 1, analytics: true, replay: false, marketing: false, at: "2026-11-19T18:47:32.804Z", source: "banner" };

function deps(cookie: string | undefined, stored: StoredConsent | null) {
  const reads: bigint[] = [];
  return {
    reads,
    d: {
      cookieValue: async () => cookie,
      stored: async (id: bigint) => {
        reads.push(id);
        return stored;
      },
    },
  };
}

describe("consentSeedFor", () => {
  it("a valid cookie: nothing to do, no database read", async () => {
    const { d, reads } = deps("v1:1:0:0:1795000000:anonAnonAnonAn01", STORED);
    assert.deepEqual(await consentSeedFor(8n, d), { kind: "cookie" });
    assert.deepEqual(reads, []);
  });

  it("no cookie (or a broken one) and a stored choice: adopt it", async () => {
    for (const cookie of [undefined, "garbage"]) {
      const { d, reads } = deps(cookie, STORED);
      assert.deepEqual(await consentSeedFor(8n, d), { kind: "stored", stored: STORED });
      assert.deepEqual(reads, [8n]);
    }
  });

  it("no cookie and no stored choice: the bar will ask (the shell reserves its room)", async () => {
    const { d } = deps(undefined, null);
    assert.deepEqual(await consentSeedFor(8n, d), { kind: "ask" });
  });
});
