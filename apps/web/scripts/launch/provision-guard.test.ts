// provision-test-users.ts refuses production before any call (phase-13 plan §12.1 "provision-test-users"; P13-D1).
// The script itself is never run here (it creates Clerk users): the guard is tested as a function, and its position
// in main() on the source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { assertProvisionTarget } from "../../e2e/scripts/provision-test-users";

const LIVE = "sk_live_0123456789abcdefZQXV9";
const TEST = "sk_test_0123456789abcdefZQXV9";
const DEV = "ep-fancy-dust-b8b3dp81-pooler.c-14.us-east-1.aws.neon.tech";
const PROD = "ep-shiny-shape-b8lvr0f5.c-14.us-east-1.aws.neon.tech";
const OLD = "ep-noisy-cake-a55zbrl9.us-east-2.aws.neon.tech";
const url = (host: string) => `postgresql://owner:pw-ZQXV9@${host}/neondb?sslmode=require`;

function refuses(env: Record<string, string | undefined>, pattern: RegExp): void {
  assert.throws(
    () => assertProvisionTarget(env),
    (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, pattern);
      assert.ok(!e.message.includes("ZQXV9"), "neither the key nor the URL password is printed");
      assert.ok(!e.message.includes("postgresql://"));
      return true;
    },
  );
}

describe("assertProvisionTarget", () => {
  it("refuses a production Clerk key (sk_live_) and any key that is not sk_test_", () => {
    refuses({ CLERK_SECRET_KEY: LIVE }, /production \(sk_live_\) key/);
    refuses({ CLERK_SECRET_KEY: ` ${LIVE}` }, /sk_live_/);
    refuses({ CLERK_SECRET_KEY: "rk_live_ZQXV9" }, /not a development \(sk_test_\) key/);
    refuses({ CLERK_SECRET_KEY: LIVE, DATABASE_URL: url("127.0.0.1:5432") }, /sk_live_/);
  });

  it("refuses a database that is neither the Neon dev endpoint nor a local Postgres", () => {
    for (const host of [PROD, PROD.replace("b8lvr0f5", "b8lvr0f5-pooler"), OLD, "db.playchess.tech", `${DEV}.evil.io`]) {
      refuses({ CLERK_SECRET_KEY: TEST, DATABASE_URL: url(host) }, new RegExp(`host ${host.replace(/\./g, "\\.")} is neither`));
    }
    refuses({ CLERK_SECRET_KEY: TEST, DATABASE_URL: "not a url ZQXV9" }, /does not parse \(value not printed\)/);
  });

  it("allows the development key with the dev endpoint, a local Postgres, or no database", () => {
    assert.deepEqual(assertProvisionTarget({ CLERK_SECRET_KEY: TEST, DATABASE_URL: url(DEV) }), { dbHost: DEV });
    assert.deepEqual(assertProvisionTarget({ CLERK_SECRET_KEY: TEST, DATABASE_URL: url("127.0.0.1:56900") }), { dbHost: "127.0.0.1" });
    assert.deepEqual(assertProvisionTarget({ CLERK_SECRET_KEY: TEST, DATABASE_URL: url("localhost:5432") }), { dbHost: "localhost" });
    assert.deepEqual(assertProvisionTarget({ CLERK_SECRET_KEY: TEST }), { dbHost: null });
    // No key at all is left to the script's own "CLERK_SECRET_KEY must be set" exit.
    assert.deepEqual(assertProvisionTarget({}), { dbHost: null });
  });
});

describe("provision-test-users main()", () => {
  const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../e2e/scripts/provision-test-users.ts"), "utf8");
  const body = src.slice(src.indexOf("async function main()"));

  it("runs the guard first and exits 1 on a refusal, before any Clerk or database call", () => {
    const guard = body.indexOf("assertProvisionTarget();");
    assert.ok(guard > 0, "main() calls the guard");
    for (const call of ["clerkSecret()", "createClerkUser(", "findClerkUserId(", "getDb()", "restoreReadOnlyUsers(", "entitleUser("]) {
      const at = body.indexOf(call);
      assert.ok(at < 0 || at > guard, `${call} comes after the guard`);
    }
    assert.match(body.slice(guard, guard + 200), /catch \(err\) \{\s*console\.error\(err instanceof Error \? err\.message : String\(err\)\);\s*process\.exit\(1\);/);
  });
});
