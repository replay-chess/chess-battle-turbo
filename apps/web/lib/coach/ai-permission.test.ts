// The AI permission before a model call (docs/native R16, 12-toolchain-and-stores.md §8 item 2): asked of the native
// apps only, of everyone with COACH_AI_PERMISSION=everyone. The database half: test/api/coach/{ask,hint}.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isApiError } from "@/lib/api/api-error";

process.env.DATABASE_URL ??= "postgresql://none:none@127.0.0.1:1/none"; // the module imports the client; nothing connects
const { aiPermissionMissing, assertAiPermission, websiteAiPermission } = await import("./ai-permission.server");

const asked = (client?: string) => ({ req: { headers: new Headers(client ? { "x-rc-client": client } : {}) }, viewer: { id: 7n } });
function deps(ai: { permission: string; version: number }, env: Record<string, string> = {}) {
  const reads: bigint[] = [];
  return { reads, env, readAi: async (id: bigint) => (reads.push(id), ai) };
}
const UNSET = { permission: "unset", version: 0 };

describe("the AI permission", () => {
  it("the website is not asked and costs no read", async () => {
    const d = deps(UNSET);
    assert.equal(await aiPermissionMissing(asked(), d), false);
    assert.equal(await aiPermissionMissing(asked("curl/8.0"), d), false);
    assert.deepEqual(d.reads, []);
  });

  it("an app needs an allowed answer to the current text", async () => {
    assert.equal(await aiPermissionMissing(asked("ios/1.0.0 (1)"), deps(UNSET)), true);
    assert.equal(await aiPermissionMissing(asked("android/1.0.0 (1)"), deps({ permission: "declined", version: 1 })), true);
    assert.equal(await aiPermissionMissing(asked("ios/1.0.0 (1)"), deps({ permission: "allowed", version: 0 })), true, "an older text");
    const d = deps({ permission: "allowed", version: 1 });
    assert.equal(await aiPermissionMissing(asked("ios/1.0.0 (1)"), d), false);
    assert.deepEqual(d.reads, [7n]);
  });

  it("COACH_AI_PERMISSION=everyone asks the website too; another value does not", async () => {
    assert.equal(await aiPermissionMissing(asked(), deps(UNSET, { COACH_AI_PERMISSION: "everyone" })), true);
    assert.equal(await aiPermissionMissing(asked(), deps(UNSET, { COACH_AI_PERMISSION: "native" })), false);
  });

  it("Settings on the website: no switch and no read by default; the stored answer with everyone", async () => {
    const off = deps({ permission: "allowed", version: 1 });
    assert.equal(await websiteAiPermission(7n, off), null);
    assert.deepEqual(off.reads, []);
    const env = { COACH_AI_PERMISSION: "everyone" };
    assert.equal(await websiteAiPermission(7n, deps({ permission: "allowed", version: 1 }, env)), true);
    assert.equal(await websiteAiPermission(7n, deps({ permission: "declined", version: 1 }, env)), false);
    assert.equal(await websiteAiPermission(7n, deps(UNSET, env)), false);
  });

  it("the refusal is a 403 with the reason and the version to show", async () => {
    await assert.rejects(assertAiPermission(asked("ios/1.0.0 (1)"), deps(UNSET)), (e: unknown) => {
      assert.ok(isApiError(e));
      assert.deepEqual([e.code, e.status, e.details], ["forbidden", 403, { reason: "ai_permission_required", version: 1 }]);
      return true;
    });
    await assertAiPermission(asked("ios/1.0.0 (1)"), deps({ permission: "allowed", version: 1 }));
  });
});
