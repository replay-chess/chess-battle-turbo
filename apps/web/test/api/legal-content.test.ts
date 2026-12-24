// GET /api/content/legal/{id} through its handler (docs/native R28, docs/native/BACKEND-COMPLIANCE.md C4): public,
// cached by the CDN, the app's text by default, an unknown document or parameter refused. The texts themselves:
// content/legal/api.test.ts.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { LegalContent } from "@repo/contracts/http/legal";
import { installTestDeps, jsonOf, noParams, request } from "../helpers/route-harness";
import { GET } from "@/app/api/content/legal/[id]/route";

let restore: () => void;
beforeEach(() => {
  ({ restore } = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: null }));
});
afterEach(() => restore());

const get = (id: string, query = "") => GET(request(`/api/content/legal/${id}${query}`), noParams({ id }));
const dataOf = async (res: Response) => LegalContent.parse(((await jsonOf(res)) as { data: unknown }).data);

describe("GET /api/content/legal/{id}", () => {
  it("answers signed out, from the CDN's cache, with the app's text by default", async () => {
    const res = await get("terms");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("vercel-cdn-cache-control") ?? res.headers.get("cache-control") ?? "", /s-maxage=3600|max-age=3600/);
    assert.equal(res.headers.get("set-cookie"), null);
    const data = await dataOf(res);
    assert.deepEqual([data.id, data.audience], ["terms", "app"]);
    assert.doesNotMatch(JSON.stringify(data), /guarantee|\$/);
  });

  it("audience=web is the page's text; platform names one store", async () => {
    assert.match(JSON.stringify(await dataOf(await get("terms", "?audience=web"))), /money-back guarantee/);
    assert.doesNotMatch(JSON.stringify(await dataOf(await get("terms", "?audience=app&platform=ios"))), /Google Play/);
  });

  it("refuses an unknown document and an unknown parameter", async () => {
    assert.equal((await get("imprint")).status, 400);
    assert.equal((await get("terms", "?audience=ios")).status, 400);
    assert.equal((await get("terms", "?lang=de")).status, 400);
  });
});
