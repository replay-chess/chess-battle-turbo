// The P8 Learn paths (FIX-1): each equals its registry entry's path, and none is also in the shared map.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getEndpoint } from "@repo/contracts/http/registry";
import { LEARN_ENDPOINT_IDS, learnPaths } from "./endpoints-learn";
import { endpoints } from "./endpoints";

test("every Learn path equals its registry entry's path", () => {
  for (const [name, id] of Object.entries(LEARN_ENDPOINT_IDS)) {
    assert.equal(learnPaths[name as keyof typeof learnPaths], getEndpoint(id).path, name);
  }
  assert.deepEqual(Object.keys(learnPaths).sort(), Object.keys(LEARN_ENDPOINT_IDS).sort());
});

test("the shared map does not repeat them (it ships with every route)", () => {
  const shared = new Set<string>(Object.values(endpoints).map(String));
  for (const p of Object.values(learnPaths)) assert.equal(shared.has(p), false, p);
});
