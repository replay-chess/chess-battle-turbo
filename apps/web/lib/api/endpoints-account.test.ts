// The P10 account paths: each equals its registry entry's path, every P10 registry entry a client calls has one, and
// none is also in the shared map (which ships with every route), except `/api/me` and `/api/billing/refresh`'s
// neighbours that the shared map already holds for P1.
import assert from "node:assert/strict";
import { test } from "node:test";
import { accountEndpoints, getEndpoint } from "@repo/contracts/http/registry";
import { ACCOUNT_ENDPOINT_IDS, accountPaths } from "./endpoints-account";
import { endpoints } from "./endpoints";

test("every account path equals its registry entry's path", () => {
  for (const [name, id] of Object.entries(ACCOUNT_ENDPOINT_IDS)) {
    assert.equal(accountPaths[name as keyof typeof accountPaths], getEndpoint(id).path, name);
  }
  assert.deepEqual(Object.keys(accountPaths).sort(), Object.keys(ACCOUNT_ENDPOINT_IDS).sort());
});

test("every client-callable P10 registry path is covered (internal routes and the one-release aliases are not)", () => {
  const covered = new Set<string>(Object.values(accountPaths));
  const serverOnly = new Set(["internal.accountPurge", "internal.billing.pauseEdge", "internal.billing.customerSync", "customerPortal.get", "profile.alias"]);
  // Only the native apps call these (docs/native): the web renders the overview on the server and subscribes browsers with me.push.create.
  const nativeOnly = new Set(["me.profile.overview", "me.pushDevices.create", "me.pushDevices.delete"]);
  for (const e of Object.values(accountEndpoints)) {
    if (serverOnly.has(e.id) || nativeOnly.has(e.id)) continue;
    assert.ok(covered.has(e.path), `${e.id} ${e.path}`);
  }
});

test("the shared map does not repeat them, except P1's /api/me (DELETE sits next to the GET)", () => {
  const shared = new Set<string>(Object.values(endpoints).map(String));
  for (const [name, p] of Object.entries(accountPaths)) {
    if (name === "meDelete") assert.equal(p, endpoints.me);
    else assert.equal(shared.has(p), false, p);
  }
});
