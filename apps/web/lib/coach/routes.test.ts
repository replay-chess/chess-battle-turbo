// The coach stays behind a session (phase-07 plan §11.1, §12.1 routes.test; interface-check §1 "middleware.ts public
// allow-list"): `/coach` and `/review/<ref>/coach` are never public (no page of the coach renders for a signed-out
// visitor; the RSC then gates membership), and every `/api/coach/*` route goes through Clerk (class `api`, never
// `api_no_clerk`), its handler answering 401 / 402 itself. The two streaming routes are route() handlers of the
// registry's CO-3 / CO-4 with the `sse` tier.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { coachEndpoints } from "@repo/contracts/http/registry";
import { classify } from "@/lib/auth/route-classes";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REF = "cabcdefghijklmnopqrstuvwx";

describe("coach routes in middleware", () => {
  it("the coach pages need a session (never public or a static public page)", () => {
    for (const p of ["/coach", "/coach/", `/review/${REF}/coach`, `/review/${REF}/coach/`]) {
      const cls = classify(p);
      assert.ok(cls === "signed_in" || cls === "member", `${p} → ${cls}`);
    }
  });

  it("every coach API path goes through Clerk (class api, not api_no_clerk)", () => {
    for (const def of Object.values(coachEndpoints)) {
      const p = def.path.replace("{ref}", REF);
      assert.equal(classify(p), "api", `${def.id} ${p}`);
      assert.notEqual(def.auth, "public");
      assert.notEqual(def.auth, "optional");
    }
  });

  it("CO-3 and CO-4 exist as route files on the `sse` tier and are member routes", () => {
    for (const [def, file] of [
      [coachEndpoints.ask, "app/api/coach/messages/route.ts"],
      [coachEndpoints.retry, "app/api/coach/messages/[ref]/retry/route.ts"],
    ] as const) {
      assert.ok(existsSync(path.join(WEB, file)), file);
      assert.equal(def.cache, "sse");
      assert.equal(def.auth, "member");
      assert.equal(def.method, "POST");
    }
  });
});
