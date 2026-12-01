// worker/user.ts (phase-11 plan §12.1 `worker/user.test.ts`): SET_USER persists the user and deletes every other
// user's page cache; null forgets the user; PURGE_USER drops all; Clerk's __client_uat (where the worker can read it)
// overrides a stale message: signed out → no user, a newer session → no user until the next SET_USER.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isWorkerMessage } from "./sw-types";
import { FakeCaches } from "./testing/fake-caches";
import { wantsPurge } from "./purge";
import { wantsSkipWaiting } from "./update";
import { currentUser, META_CACHE, pagesCacheName, purgeUsers, readUat, readStoredUser, setUser } from "./user";

const ORIGIN = "https://app.example";
const cookies = (pairs: Record<string, string>) => ({
  getAll: async () => Object.entries(pairs).map(([name, value]) => ({ name, value })),
});

async function seedPages(caches: FakeCaches, ...refs: string[]) {
  for (const ref of refs) {
    const c = await caches.open(pagesCacheName(ref));
    await c.put(`${ORIGIN}/train/bank`, new Response(`bank of ${ref}`));
  }
  await (await caches.open("rc-static")).put(`${ORIGIN}/_next/static/chunks/main.js`, new Response("js"));
}

describe("SET_USER", () => {
  it("stores the ref and deletes every other user's pages, keeping its own and the static caches", async () => {
    const caches = new FakeCaches();
    await seedPages(caches, "userA", "userB");
    await setUser(caches, ORIGIN, "userB");
    assert.deepEqual((await caches.keys()).sort(), [META_CACHE, "rc-pages:u:userB", "rc-static"].sort());
    assert.deepEqual(await readStoredUser(caches, ORIGIN), { ref: "userB", uat: null });
    assert.equal(await currentUser(caches, ORIGIN), "userB");
  });

  it("null forgets the user and deletes every user's pages", async () => {
    const caches = new FakeCaches();
    await seedPages(caches, "userA");
    await setUser(caches, ORIGIN, "userA");
    await setUser(caches, ORIGIN, null);
    assert.equal(await currentUser(caches, ORIGIN), null);
    assert.equal((await caches.keys()).some((k) => k.startsWith("rc-pages:u:")), false);
  });

  it("survives the worker being stopped: the user is read back from Cache Storage", async () => {
    const caches = new FakeCaches();
    await setUser(caches, ORIGIN, "userA");
    // A new worker instance: nothing in memory, the same Cache Storage.
    assert.equal(await currentUser(caches, ORIGIN), "userA");
  });

  it("PURGE_USER drops the stored user and every rc-pages:u:* cache", async () => {
    const caches = new FakeCaches();
    await seedPages(caches, "userA", "userB");
    await setUser(caches, ORIGIN, "userA");
    await purgeUsers(caches, ORIGIN);
    assert.equal(await readStoredUser(caches, ORIGIN), null);
    assert.deepEqual((await caches.keys()).filter((k) => k.startsWith("rc-pages")), []);
  });
});

describe("Clerk's __client_uat (Chromium workers have cookieStore)", () => {
  it("reads the newest signed-in stamp of the plain and suffixed cookies; 0 or none = signed out", async () => {
    assert.equal(await readUat(undefined), undefined);
    assert.equal(await readUat(cookies({})), null);
    assert.equal(await readUat(cookies({ __client_uat: "0", __client_uat_AbCd1234: "0" })), null);
    assert.equal(await readUat(cookies({ __client_uat: "1700000000", __client_uat_AbCd1234: "1700000500" })), "1700000500");
    assert.equal(await readUat({ getAll: async () => Promise.reject(new Error("blocked")) }), undefined);
  });

  it("signed out (uat 0) → no user, whatever the last SET_USER said", async () => {
    const caches = new FakeCaches();
    await setUser(caches, ORIGIN, "userA", cookies({ __client_uat: "1700000000" }));
    assert.equal(await currentUser(caches, ORIGIN, cookies({ __client_uat: "1700000000" })), "userA");
    assert.equal(await currentUser(caches, ORIGIN, cookies({ __client_uat: "0" })), null);
  });

  it("a session that started after the last SET_USER is not trusted (another member signed in on this device)", async () => {
    const caches = new FakeCaches();
    await setUser(caches, ORIGIN, "userA", cookies({ __client_uat: "1700000000" }));
    assert.equal(await currentUser(caches, ORIGIN, cookies({ __client_uat: "1700009999" })), null);
    // The (app) boot of the new member says who it is: trusted again.
    await setUser(caches, ORIGIN, "userB", cookies({ __client_uat: "1700009999" }));
    assert.equal(await currentUser(caches, ORIGIN, cookies({ __client_uat: "1700009999" })), "userB");
  });
});

describe("messages", () => {
  it("accepts only the three shapes, with a ref-shaped value", () => {
    assert.equal(isWorkerMessage({ type: "SET_USER", ref: "cm3abcdef0123" }), true);
    assert.equal(isWorkerMessage({ type: "SET_USER", ref: null }), true);
    assert.equal(isWorkerMessage({ type: "SET_USER", ref: "../evil" }), false);
    assert.equal(isWorkerMessage({ type: "SET_USER" }), false);
    assert.equal(isWorkerMessage({ type: "NOPE" }), false);
    assert.equal(isWorkerMessage("SKIP_WAITING"), false);
    assert.equal(wantsPurge({ type: "PURGE_USER" }), true);
    assert.equal(wantsSkipWaiting({ type: "SKIP_WAITING" }), true);
    assert.equal(wantsSkipWaiting({ type: "PURGE_USER" }), false);
  });
});
