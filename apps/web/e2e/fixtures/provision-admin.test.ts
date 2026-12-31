// provision-test-users `--admin` (phase-12 plan §12 "Users", WP-H): the admin login's row is entitled and gets the
// LOCAL role ADMIN; the step refuses a production app env and a missing E2E_ADMIN_EMAIL. A fake `user` delegate records
// the writes (no database, no Clerk call).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertAdminProvisionAllowed, provisionAdmin } from "../scripts/provision-test-users";

type Call = { op: string; args: Record<string, unknown> };

function fakeDb() {
  const calls: Call[] = [];
  const user = {
    upsert: async (args: Record<string, unknown>) => {
      calls.push({ op: "upsert", args });
      return { referenceId: "cadmin000000000000000000" };
    },
    findUnique: async (args: Record<string, unknown>) => {
      calls.push({ op: "findUnique", args });
      return { onboardedAt: new Date("2026-11-01T00:00:00Z") };
    },
    update: async (args: Record<string, unknown>) => {
      calls.push({ op: "update", args });
      return {};
    },
  };
  return { db: { user } as never, calls };
}

describe("provisionAdmin", () => {
  it("entitles the row, then sets the local role ADMIN by email", async () => {
    const { db, calls } = fakeDb();
    const ref = await provisionAdmin(db, "admin+clerk_test@chessbattle.dev", "user_1", new Date("2026-12-04T00:00:00Z"));
    assert.equal(ref, "cadmin000000000000000000");
    const role = calls.filter((c) => c.op === "update").find((c) => (c.args.data as { role?: string }).role === "ADMIN");
    assert.ok(role, "the role write");
    assert.deepEqual(role.args.where, { email: "admin+clerk_test@chessbattle.dev" });
    assert.ok(calls.findIndex((c) => c.op === "upsert") < calls.indexOf(role), "entitled before the role");
  });

  it("refuses an empty email", async () => {
    const { db } = fakeDb();
    await assert.rejects(() => provisionAdmin(db, " ", null), /E2E_ADMIN_EMAIL/);
  });
});

describe("assertAdminProvisionAllowed", () => {
  it("refuses production and a missing admin email; allows dev and test", () => {
    assert.throws(() => assertAdminProvisionAllowed({ APP_ENV: "production", E2E_ADMIN_EMAIL: "a@x.dev" }), /production/);
    assert.throws(() => assertAdminProvisionAllowed({ NEXT_PUBLIC_APP_ENV: "Production", E2E_ADMIN_EMAIL: "a@x.dev" }), /production/);
    assert.throws(() => assertAdminProvisionAllowed({ APP_ENV: "dev" }), /E2E_ADMIN_EMAIL/);
    assert.doesNotThrow(() => assertAdminProvisionAllowed({ APP_ENV: "dev", E2E_ADMIN_EMAIL: "a@x.dev" }));
    assert.doesNotThrow(() => assertAdminProvisionAllowed({ APP_ENV: "test", E2E_ADMIN_EMAIL: "a@x.dev" }));
  });
});
