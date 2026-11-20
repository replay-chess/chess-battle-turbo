// account_created and the sign-up attribution (plan §7.7, §10.2, S12): method and source from both Clerk payload
// shapes; recordAccountCreated writes the allowlisted source once and captures one event; provisionUser() reports a
// created row only when its own insert made it (a P2002 race → no event).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { authServerEvents } from "@repo/analytics/events/auth";
import type { ClerkUserRow, ClerkUserStore, NewUserInput } from "@/lib/webhooks/clerk-events";
import { accountCreatedProps, recordAccountCreated, signupMethodOf, signupSourceOf, type CreatedAccount } from "./account-created";
import { provisionUser, toClerkPayload } from "./provision-user";

const webhookUser = (extra: Record<string, unknown>) => ({
  id: "user_new",
  email_addresses: [{ id: "em", email_address: "new@example.test", verification: { status: "verified" } }],
  primary_email_address_id: "em",
  first_name: "New",
  last_name: null,
  username: null,
  image_url: null,
  ...extra,
});

describe("accountCreatedProps", () => {
  it("method from external accounts, both shapes", () => {
    assert.equal(signupMethodOf(webhookUser({ external_accounts: [{ provider: "oauth_google" }], password_enabled: false })), "google");
    assert.equal(signupMethodOf({ externalAccounts: [{ provider: "google" }] }), "google");
    assert.equal(signupMethodOf({ externalAccounts: [{ provider: "oauth_apple" }] }), "apple");
    assert.equal(signupMethodOf(webhookUser({ password_enabled: true, external_accounts: [] })), "password");
    assert.equal(signupMethodOf(null), "password");
  });

  it("source from unsafe metadata, allowlisted; props match the registry schema", () => {
    const u = webhookUser({ unsafe_metadata: { signupSource: "position:kasparov-topalov-1999", planIntent: "yearly", v: 1 } });
    assert.equal(signupSourceOf(u), "position:kasparov-topalov-1999");
    assert.equal(signupSourceOf({ unsafeMetadata: { signupSource: "landing_hero" } }), "landing_hero");
    assert.equal(signupSourceOf(webhookUser({ unsafe_metadata: { signupSource: "<img>" } })), null);
    const props = accountCreatedProps(u);
    assert.deepEqual(props, { method: "password", signup_source: "position" });
    assert.equal(authServerEvents.account_created.safeParse(props).success, true);
    assert.deepEqual(accountCreatedProps({}), { method: "password", signup_source: "none" });
  });
});

describe("recordAccountCreated", () => {
  const created = (user: unknown): CreatedAccount => ({ userId: 7n, userRef: "cref7", user });

  it("writes the source and captures one event with distinct_id = ref", async () => {
    const writes: [bigint, string][] = [];
    const events: [string, unknown, string][] = [];
    await recordAccountCreated(created({ unsafeMetadata: { signupSource: "pricing" }, externalAccounts: [{ provider: "oauth_google" }] }), {
      writeSignupSource: async (id, s) => void writes.push([id, s]),
      capture: async (e, p, d) => void events.push([e, p, d]),
    });
    assert.deepEqual(writes, [[7n, "pricing"]]);
    assert.deepEqual(events, [["account_created", { method: "google", signup_source: "pricing" }, "cref7"]]);
  });

  it("no source → no write; failures never throw", async () => {
    const writes: unknown[] = [];
    await recordAccountCreated(created({}), {
      writeSignupSource: async (...a) => void writes.push(a),
      capture: async () => {
        throw new Error("posthog down");
      },
    });
    assert.equal(writes.length, 0);
    await recordAccountCreated(created({ unsafeMetadata: { signupSource: "nav" } }), {
      writeSignupSource: async () => {
        throw new Error("db down");
      },
      capture: async () => undefined,
    });
  });
});

function p2002(target: string): Error {
  return Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta: { target: [target] } });
}

function store(opts: { raceWith?: ClerkUserRow } = {}) {
  const rows: ClerkUserRow[] = [];
  let nextId = 1n;
  const s: ClerkUserStore = {
    findByGoogleId: async (g) => rows.find((r) => r.googleId === g) ?? null,
    findByEmail: async (e) => rows.find((r) => r.email === e) ?? null,
    async create(input: NewUserInput) {
      if (opts.raceWith) {
        rows.push(opts.raceWith);
        throw p2002("googleId");
      }
      const row = { id: nextId++, referenceId: `cref${nextId}`, ...input, isActive: true };
      rows.push(row);
      return row;
    },
    update: async () => undefined,
    deactivate: async () => null,
    warn: () => undefined,
  };
  return s;
}

describe("provisionUser → onCreated (plan §7.7)", () => {
  const clerk = () =>
    toClerkPayload({
      id: "user_new",
      emailAddresses: [{ id: "em", emailAddress: "new@example.test", verification: { status: "verified" } }],
      primaryEmailAddressId: "em",
      firstName: "New",
      lastName: null,
      username: null,
      imageUrl: "",
      unsafeMetadata: { signupSource: "landing_hero", planIntent: "monthly", v: 1 },
      externalAccounts: [],
      passwordEnabled: true,
    });

  it("its own insert → onCreated once, with the Clerk user's metadata", async () => {
    const calls: CreatedAccount[] = [];
    const r = await provisionUser("user_new", {
      findByGoogleId: async () => null,
      loadClerkUser: async () => clerk(),
      store: store(),
      onCreated: (c) => void calls.push(c),
    });
    assert.equal(r.status, "ok");
    assert.equal(calls.length, 1);
    assert.equal(signupSourceOf(calls[0]!.user), "landing_hero");
    assert.deepEqual(accountCreatedProps(calls[0]!.user), { method: "password", signup_source: "landing_hero" });
  });

  it("lost the insert race (P2002 → re-read) → no onCreated", async () => {
    const calls: CreatedAccount[] = [];
    const winner: ClerkUserRow = { id: 9n, referenceId: "cref9", googleId: "user_new", email: "new@example.test", name: "New", profilePictureUrl: null, isActive: true };
    const r = await provisionUser("user_new", {
      findByGoogleId: async () => null,
      loadClerkUser: async () => clerk(),
      store: store({ raceWith: winner }),
      onCreated: (c) => void calls.push(c),
    });
    assert.equal(r.status, "ok");
    assert.equal(r.status === "ok" && r.created, false);
    assert.equal(calls.length, 0);
  });
});
