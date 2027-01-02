// Global setup creates the missing `users` rows of the pool users a run can lease (e2e/scripts/provision-test-users.ts
// `ensurePoolRows`). regression: pool-rows-fresh-db (CI run 53052466359: on the fresh CI database the first lease of a
// pool user failed with "no users row for e2e-pool05…; provision the pool first").
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ensurePoolRows } from "../scripts/provision-test-users";
import { POOL_SIZE, poolEmail } from "./users";

type Created = { email: string; googleId: string; onboarded: boolean };

function fakeDb(existing: string[]) {
  const created: Created[] = [];
  const db = {
    user: {
      findMany: async ({ where }: { where: { email: { in: string[] } } }) =>
        where.email.in.filter((e) => existing.includes(e)).map((email) => ({ email })),
      upsert: async ({ create, update }: { create: Created; update: object }) => {
        assert.deepEqual(update, {}, "an existing row is never changed");
        created.push(create);
        return create;
      },
    },
  };
  return { db: db as never, created };
}

function clerk(users: Record<string, string>) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    assert.equal(init?.method, undefined, "only reads: no Clerk user is created");
    urls.push(url);
    const asked = new URL(url).searchParams.getAll("email_address");
    return Response.json(asked.filter((e) => users[e]).map((e) => ({ id: users[e], email_addresses: [{ email_address: e }] })));
  }) as typeof fetch;
  return { fetchImpl, urls };
}

describe("ensurePoolRows", () => {
  it("creates only the missing rows, linked to their Clerk users, with one lookup", async () => {
    const { db, created } = fakeDb([poolEmail(2)]);
    const { fetchImpl, urls } = clerk({ [poolEmail(1)]: "user_1", [poolEmail(3)]: "user_3" });
    assert.equal(await ensurePoolRows(db, 4, { key: "sk_test_x", fetchImpl }), 3);
    assert.deepEqual(
      created.map((c) => [c.email, c.googleId, c.onboarded]),
      [
        [poolEmail(1), "user_1", true],
        [poolEmail(3), "user_3", true],
        [poolEmail(4), `e2e_pending_${poolEmail(4)}`, true],
      ],
    );
    assert.equal(urls.length, 1);
  });

  it("asks Clerk nothing when every row exists, and never goes past the pool", async () => {
    const all = Array.from({ length: POOL_SIZE }, (_, i) => poolEmail(i + 1));
    const { db, created } = fakeDb(all);
    const { fetchImpl, urls } = clerk({});
    assert.equal(await ensurePoolRows(db, 1000, { key: "sk_test_x", fetchImpl }), 0);
    assert.deepEqual([created.length, urls.length], [0, 0]);
  });
});
