import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { requestNewWorker } from "./legacy-sw";

const container = (registration: { update(): Promise<unknown> } | undefined) => {
  const scopes: (string | URL | undefined)[] = [];
  return {
    scopes,
    getRegistration: (scope?: string | URL) => {
      scopes.push(scope);
      return Promise.resolve(registration as ServiceWorkerRegistration | undefined);
    },
  };
};

describe("requestNewWorker", () => {
  it("asks the root registration for an update, once per call", async () => {
    let updates = 0;
    const c = container({ update: () => Promise.resolve(void updates++) });
    assert.equal(await requestNewWorker(c), true);
    assert.equal(updates, 1);
    assert.deepEqual(c.scopes, ["/"]);
  });

  it("is quiet without service workers, without a registration and when the check fails", async () => {
    assert.equal(await requestNewWorker(undefined), false);
    assert.equal(await requestNewWorker(container(undefined)), false);
    assert.equal(await requestNewWorker(container({ update: () => Promise.reject(new TypeError("offline")) })), false);
    assert.equal(await requestNewWorker({ getRegistration: () => Promise.reject(new DOMException("denied", "SecurityError")) }), false);
  });
});
