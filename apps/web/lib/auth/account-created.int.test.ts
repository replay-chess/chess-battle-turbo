// `account_created` exactly once (phase-11 plan §7.7, §12.3 "exactly one account_created", build plan WP-C acceptance)
// on a real Postgres: the users row is created by the product's own provisioning (lib/webhooks/clerk-events.ts with
// its Prisma store, the same code the Clerk webhook and GET /api/me run). Only Clerk is faked (an outside party: the
// Backend API user the request path loads). Cases:
//   - two concurrent provisionUser() calls for one new Clerk user → one row, one `account_created`, signupSource
//     written once from `unsafeMetadata`;
//   - the webhook's `user.created` and the first request racing → one row, one event (whichever insert won);
//   - a second call after the row exists → no event;
//   - the native apps (docs/native 02 §13 item 3): an `ios` / `android` source marks the account (`prefs.ai.app`), and
//     the first onboarding call claims a new account that has no source.
// Each case uses its own Clerk id and email (a run never collides with an earlier one); the rows are deleted after.
//
// Skipped unless TEST_DATABASE_URL is set. Local Postgres only (the host is checked).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { authServerEvents } from "@repo/analytics/events/auth";
import { handleClerkEvent } from "@/lib/webhooks/clerk-events";
import { claimNativeSignupSource, NATIVE_SIGNUP_CLAIM_MS, recordAccountCreated, writeSignupSource, type CreatedAccount } from "./account-created";
import { provisionUser, toClerkPayload, type ClerkUserWithSignup } from "./provision-user";

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
  process.env.DATABASE_URL = url;
}

type Prisma = typeof import("@/lib/prisma").prisma;

function clerkUser(id: string, email: string, signupSource: string): ClerkUserWithSignup {
  return toClerkPayload({
    id,
    emailAddresses: [{ id: `em_${id}`, emailAddress: email, verification: { status: "verified" } }],
    primaryEmailAddressId: `em_${id}`,
    firstName: "Account",
    lastName: "Created",
    username: null,
    imageUrl: "",
    unsafeMetadata: { signupSource, planIntent: "monthly", v: 1 },
    externalAccounts: [],
    passwordEnabled: true,
  });
}

describe("account_created exactly once (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Prisma;
  const created: string[] = [];
  const events: { event: string; props: unknown; distinctId: string }[] = [];
  const pending: Promise<void>[] = [];

  /** What after() runs in production: the real UPDATE of users.signupSource, the event into an in-memory sink. */
  const onCreated = (c: CreatedAccount) => {
    pending.push(
      recordAccountCreated(c, {
        writeSignupSource,
        capture: async (event, props, distinctId) => void events.push({ event, props, distinctId }),
      }),
    );
  };
  const settle = async () => {
    await Promise.all(pending.splice(0));
  };

  before(async () => {
    db = (await import("@/lib/prisma")).prisma;
  });
  after(async () => {
    if (created.length) {
      const ids = (await db.user.findMany({ where: { googleId: { in: created } }, select: { id: true } })).map((u) => u.id);
      await db.userStats.deleteMany({ where: { userId: { in: ids } } }).catch(() => undefined);
      await db.user.deleteMany({ where: { id: { in: ids } } });
    }
    await db.$disconnect();
  });

  it("two concurrent provisionUser() calls → one row, one event, signupSource written once", async () => {
    const id = `user_p11ac_${randomUUID().slice(0, 12)}`;
    const email = `${id}@example.test`;
    created.push(id);
    const user = clerkUser(id, email, "position:kasparov-topalov-1999");
    const deps = { findByGoogleId: (g: string) => db.user.findUnique({ where: { googleId: g }, select: { id: true, referenceId: true } }), loadClerkUser: async () => user, onCreated };
    events.length = 0;
    const [a, b] = await Promise.all([provisionUser(id, deps), provisionUser(id, deps)]);
    await settle();
    assert.equal(a.status, "ok");
    assert.equal(b.status, "ok");
    assert.equal(a.status === "ok" && b.status === "ok" && a.userId === b.userId, true, "both calls see the same row");
    assert.equal([a, b].filter((r) => r.status === "ok" && r.created).length, 1, "exactly one call created the row");
    assert.equal(events.length, 1, "exactly one account_created");
    const [ev] = events;
    assert.equal(ev!.event, "account_created");
    assert.deepEqual(ev!.props, { method: "password", signup_source: "position" });
    assert.equal(authServerEvents.account_created.safeParse(ev!.props).success, true);
    const rows = await db.user.findMany({ where: { googleId: id }, select: { referenceId: true, signupSource: true } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.signupSource, "position:kasparov-topalov-1999");
    assert.equal(ev!.distinctId, rows[0]!.referenceId, "distinct_id is the public ref");
  });

  it("webhook user.created racing the first request → one row, one event", async () => {
    const id = `user_p11ac_${randomUUID().slice(0, 12)}`;
    const email = `${id}@example.test`;
    created.push(id);
    const user = clerkUser(id, email, "landing_hero");
    events.length = 0;
    const deps = { findByGoogleId: (g: string) => db.user.findUnique({ where: { googleId: g }, select: { id: true, referenceId: true } }), loadClerkUser: async () => user, onCreated };
    // The webhook route calls recordAccountCreated() when its outcome is `claims: "new"` (app/api/webhook/clerk/route.ts).
    const webhook = handleClerkEvent({ type: "user.created", data: user }).then((outcome) => {
      if (outcome.claims === "new" && outcome.userId != null && outcome.userRef) onCreated({ userId: outcome.userId, userRef: outcome.userRef, user });
      return outcome;
    });
    const [hook, req] = await Promise.all([webhook, provisionUser(id, deps)]);
    await settle();
    assert.equal(hook.status, "applied");
    assert.equal(req.status, "ok");
    assert.equal(events.length, 1, "exactly one account_created whichever insert won");
    assert.deepEqual(events[0]!.props, { method: "password", signup_source: "landing_hero" });
    assert.equal(await db.user.count({ where: { googleId: id } }), 1);
    assert.equal((await db.user.findUnique({ where: { googleId: id }, select: { signupSource: true } }))?.signupSource, "landing_hero");
  });

  it("an app's sign-up: the source `ios`, and the mark that keeps review text from the AI until the member answers", async () => {
    const id = `user_p11ac_${randomUUID().slice(0, 12)}`;
    created.push(id);
    const user = clerkUser(id, `${id}@example.test`, "ios");
    events.length = 0;
    await provisionUser(id, { findByGoogleId: (g: string) => db.user.findUnique({ where: { googleId: g }, select: { id: true, referenceId: true } }), loadClerkUser: async () => user, onCreated });
    await settle();
    assert.deepEqual(events.map((e) => e.props), [{ method: "password", signup_source: "ios" }]);
    assert.equal(authServerEvents.account_created.safeParse(events[0]!.props).success, true);
    const row = await db.user.findUniqueOrThrow({ where: { googleId: id }, select: { id: true, signupSource: true } });
    assert.equal(row.signupSource, "ios");
    const settings = await db.userSettings.findUniqueOrThrow({ where: { userId: row.id }, select: { prefs: true } });
    assert.deepEqual(settings.prefs, { v: 1, ai: { app: true } });
    const { aiBackgroundAllowed } = await import("@repo/contracts/http/preferences.plain");
    assert.equal(aiBackgroundAllowed((settings.prefs as { ai: unknown }).ai, false), false);
  });

  it("claimNativeSignupSource: a new account without a source only, stored preferences kept", async () => {
    const now = new Date();
    const make = async (data: { signupSource?: string; createdAt?: Date }) => {
      const id = `user_p11ac_${randomUUID().slice(0, 12)}`;
      created.push(id);
      const u = await db.user.create({
        data: { googleId: id, email: `${id}@example.test`, name: "Claim", code: randomUUID().slice(0, 10), ...data },
        select: { id: true },
      });
      await db.userSettings.create({ data: { userId: u.id, prefs: { v: 1, play: { tc: "5+0" } } } });
      await claimNativeSignupSource(u.id, "android", now);
      return db.user.findUniqueOrThrow({ where: { id: u.id }, select: { signupSource: true, settings: { select: { prefs: true } } } });
    };
    const fresh = await make({});
    assert.equal(fresh.signupSource, "android");
    assert.deepEqual(fresh.settings?.prefs, { v: 1, play: { tc: "5+0" }, ai: { app: true } });
    const old = await make({ createdAt: new Date(now.getTime() - NATIVE_SIGNUP_CLAIM_MS - 60_000) });
    assert.deepEqual([old.signupSource, old.settings?.prefs], [null, { v: 1, play: { tc: "5+0" } }]);
    const web = await make({ signupSource: "nav" });
    assert.deepEqual([web.signupSource, web.settings?.prefs], ["nav", { v: 1, play: { tc: "5+0" } }]);
  });

  it("a later call for an existing row sends nothing and never overwrites the source", async () => {
    const id = created[0]!;
    events.length = 0;
    const user = clerkUser(id, `${id}@example.test`, "nav");
    const r = await provisionUser(id, {
      findByGoogleId: (g: string) => db.user.findUnique({ where: { googleId: g }, select: { id: true, referenceId: true } }),
      loadClerkUser: async () => user,
      onCreated,
    });
    await settle();
    assert.equal(r.status === "ok" && r.created, false);
    assert.equal(events.length, 0);
    const row = await db.user.findUnique({ where: { googleId: id }, select: { id: true, signupSource: true } });
    await writeSignupSource(row!.id, "nav");
    assert.equal((await db.user.findUnique({ where: { googleId: id }, select: { signupSource: true } }))?.signupSource, "position:kasparov-topalov-1999");
  });
});
