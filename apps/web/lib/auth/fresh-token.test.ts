// lib/auth/fresh-token.ts (P8 plan D8-21): members only; a valid cookie needs no work; a running Clerk is used before
// the headless import; the headless import waits for idle; every failure is "unavailable" and never throws.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ensureFreshSessionWith, MIN_TTL_SEC, refreshPlan, type FreshTokenDeps } from "./fresh-token";
import { readClientHint } from "./client-hint";

const NOW = 1_800_000_000;
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const jwt = (payload: object) => `${b64url("{}")}.${b64url(JSON.stringify(payload))}.c2ln`;
const cookieFor = (entitled: boolean, exp: number) =>
  `__client_uat=1700000000; __session=${jwt({ md: { v: 1, entitled, lapsed: !entitled }, exp })}`;

function deps(over: Partial<FreshTokenDeps> & { log?: string[] } = {}): FreshTokenDeps & { log: string[] } {
  const log = over.log ?? [];
  return {
    log,
    cookie: () => cookieFor(true, NOW - 5),
    nowSec: () => NOW,
    runningClerk: () => null,
    idle: async () => {
      log.push("idle");
    },
    loadHeadless: async () => {
      log.push("import");
      return { session: { getToken: async () => "tok" } };
    },
    notify: () => log.push("notify"),
    ...over,
  };
}

describe("refreshPlan", () => {
  it("skips non-members, keeps a token with enough life, refreshes one about to expire", () => {
    assert.equal(refreshPlan(readClientHint("", NOW), NOW), "skip");
    assert.equal(refreshPlan(readClientHint(cookieFor(false, NOW + 600), NOW), NOW), "skip");
    assert.equal(refreshPlan(readClientHint(cookieFor(true, NOW + MIN_TTL_SEC), NOW), NOW), "fresh");
    assert.equal(refreshPlan(readClientHint(cookieFor(true, NOW + MIN_TTL_SEC - 1), NOW), NOW), "refresh");
    assert.equal(refreshPlan(readClientHint("__client_uat=1", NOW), NOW), "skip", "no claim → not a member");
  });
});

describe("ensureFreshSessionWith", () => {
  it("does nothing for a signed-out visitor or a non-member", async () => {
    for (const cookie of ["", cookieFor(false, NOW - 5)]) {
      const d = deps({ cookie: () => cookie });
      assert.equal(await ensureFreshSessionWith(d), "unavailable");
      assert.deepEqual(d.log, [], "no idle wait, no import");
    }
  });

  it("returns fresh without loading anything while the cookie is valid", async () => {
    const d = deps({ cookie: () => cookieFor(true, NOW + 120) });
    assert.equal(await ensureFreshSessionWith(d), "fresh");
    assert.deepEqual(d.log, []);
  });

  it("uses a running Clerk before importing the headless one", async () => {
    const d = deps({ runningClerk: () => ({ session: { getToken: async () => "t" } }) });
    assert.equal(await ensureFreshSessionWith(d), "refreshed");
    assert.deepEqual(d.log, ["notify"]);
  });

  it("imports the headless clerk-js after idle when nothing is running", async () => {
    const d = deps();
    assert.equal(await ensureFreshSessionWith(d), "refreshed");
    assert.deepEqual(d.log, ["idle", "import", "notify"]);
  });

  it("falls back to the headless import when the running Clerk has no session", async () => {
    const d = deps({ runningClerk: () => ({ session: null }) });
    assert.equal(await ensureFreshSessionWith(d), "refreshed");
    assert.deepEqual(d.log, ["idle", "import", "notify"]);
  });

  it("is unavailable (never throws) when there is no key, no session or the import fails", async () => {
    assert.equal(await ensureFreshSessionWith(deps({ loadHeadless: async () => null })), "unavailable");
    assert.equal(await ensureFreshSessionWith(deps({ loadHeadless: async () => ({ session: null }) })), "unavailable");
    assert.equal(await ensureFreshSessionWith(deps({ loadHeadless: async () => ({ session: { getToken: async () => null } }) })), "unavailable");
    assert.equal(
      await ensureFreshSessionWith(
        deps({
          loadHeadless: async () => {
            throw new Error("chunk load failed");
          },
        }),
      ),
      "unavailable",
    );
  });

  it("is unavailable when the running Clerk's getToken throws offline (Clerk Core 3's ClerkOfflineError)", async () => {
    const offline = Object.assign(new Error("Network request failed while offline"), { code: "clerk_offline" });
    const d = deps({
      runningClerk: () => ({
        session: {
          getToken: async () => {
            throw offline;
          },
        },
      }),
    });
    assert.equal(await ensureFreshSessionWith(d), "unavailable");
    assert.deepEqual(d.log, [], "no idle wait, no import, no notify");
  });
});
