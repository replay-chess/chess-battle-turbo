/**
 * The P10 backfills B8, B12, B13 and B14 (phase-10 plan 6.9) against a real Postgres with every migration: a dry run
 * writes nothing, `--apply` fixes every predicate row and its verification query returns 0, a second `--apply`
 * changes 0 rows, and each applied run leaves one audit_logs row.
 *
 * Data: members as the Clerk webhook writes them; a linked Chess.com account as P4's link writes it; legacy
 * notification preferences as P9's PATCH stored them before the derivation existed (prefs JSON, derived columns
 * NULL); a finished tournament with standings rows as the tournament flow writes them (no name snapshot yet); real
 * CC0 Lichess games written by P3's seed writer with P6's builder. Each run is scoped to this file's members (the
 * int database is shared with other suites); the CLI never scopes. Skipped unless TEST_DATABASE_URL is set.
 * A throwaway Docker Postgres ONLY: never Neon.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { milestonesDedupeKey, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { PrismaClient, Prisma } from "@repo/db";
import { P06_OPPONENT, personaFixture } from "@repo/db/seed/p06-personas";
import { personaSourceGames } from "@repo/db/seed/p06-persona-states";
import { ensureSeedUser, writeFixtures } from "@repo/db/seed/writer";
import { NotificationPrefs } from "@repo/contracts/http/preferences";
import { deriveNotificationColumns } from "../../lib/prefs/derived";
import { usernameCandidates } from "../../lib/profile/username";
import { backfillConsentChoice } from "./consent-choice";
import { backfillMilestonesInitial } from "./milestones-initial";
import { backfillParticipantNames } from "./participant-names";
import { backfillPrefsDerived, derivedFor } from "./prefs-derived";
import { backfillUsernames } from "./usernames";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-02T09:00:00.000Z");

describe("P10 backfills B8 / B12 / B13 / B14 / B15 (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const users: Record<string, { id: bigint; ref: string; code: string }> = {};
  let scope: bigint[] = [];

  async function makeUser(label: string, name: string, extra: { googleId?: string; timeZone?: string } = {}) {
    const ref = `cp10b${run}${label}`.slice(0, 25).padEnd(25, "0");
    // Random characters first: the generator's 4-character suffix comes from the code, so every run gets its own
    // candidates (a timestamp prefix would repeat across runs).
    const code = `${randomBytes(6).toString("hex")}${label}`.toUpperCase().slice(0, 20);
    const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "isActive", onboarded, "createdAt", "updatedAt")
      VALUES (${ref}, ${code}, ${extra.googleId ?? `user_p10b_${run}_${label}`},
              ${`p10b-${label}-${run}@test.invalid`}, ${name}, ${extra.timeZone ?? "UTC"}, true, true, now(), now())
      RETURNING id`);
    users[label] = { id: rows[0]!.id, ref, code };
    return users[label]!;
  }

  const audits = async (action: string) =>
    (await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = ${action}`))[0]!.n;

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    // B8 population: a linked Chess.com handle, an accented name, a name whose slug is already taken, a system user.
    const linked = await makeUser("linked", "Arjun Mehta");
    await db.$executeRaw(Prisma.sql`
      INSERT INTO linked_accounts ("userId", provider, "externalId", username, "usernameLower", status, "importState", "linkedAt", "updatedAt")
      VALUES (${linked.id}, 'CHESSCOM', ${`p10b:${run}`}, ${`Knight_${run}`.slice(0, 20)}, ${`knight_${run}`.slice(0, 20)}, 'ACTIVE', 'IDLE', now(), now())`);
    await makeUser("accent", "José Álvarez-Núñez");
    const taker = await makeUser("taker", "Taker");
    await makeUser("system", "System Bot", { googleId: `system:p10b-${run}` });
    // Another member already holds the generator's first choice for `clash`: the backfill must take `_2`.
    const clash = await makeUser("clash", "Mira Sol");
    const [firstChoice] = usernameCandidates({ handles: [], name: "Mira Sol", code: clash.code });
    await db.$executeRaw(Prisma.sql`UPDATE users SET username = ${firstChoice!}, "usernameKey" = ${firstChoice!.toLowerCase()} WHERE id = ${taker.id}`);

    // B12 population: legacy notification prefs in three zones (derived columns NULL), and reminders off.
    for (const [label, tz, channels] of [
      ["kolkata", "Asia/Kolkata", { mistakes_due: { push: true, email: false }, weekly_progress: { push: false, email: true } }],
      ["newyork", "America/New_York", { mistakes_due: { push: false, email: true } }],
      ["kathmandu", "Asia/Kathmandu", { mistakes_due: { push: true, email: true }, challenge: { push: true, email: false } }],
      ["off", "Europe/Berlin", { mistakes_due: { push: false, email: false } }],
    ] as const) {
      const u = await makeUser(label, `Prefs ${label}`, { timeZone: tz });
      await db.$executeRaw(Prisma.sql`
        INSERT INTO user_settings ("userId", prefs, "prefsVersion", "updatedAt")
        VALUES (${u.id}, ${JSON.stringify({ notifications: { channels, reminderTime: "19:00" } })}::jsonb, 2, now())`);
    }

    // B13 population: a finished tournament whose standings rows have no name snapshot yet.
    const host = await makeUser("host", "Host Person");
    const [t] = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO tournaments ("referenceId", name, mode, status, "initialTimeSeconds", "incrementSeconds", "durationMinutes",
                               "createdByUserId", "startedAt", "completedAt", "updatedAt")
      VALUES (${`ctp10b${run}`.slice(0, 25)}, 'P10 backfill arena', 'FREE', 'COMPLETED', 180, 0, 30, ${host.id}, now() - interval '2 hours',
              now() - interval '1 hour', now())
      RETURNING id`);
    await db.$executeRaw(Prisma.sql`UPDATE users SET "displayName" = 'Hosty' WHERE id = ${host.id}`);
    for (const label of ["host", "linked"]) {
      await db.$executeRaw(Prisma.sql`
        INSERT INTO tournament_participants ("referenceId", "tournamentId", "userId", points, wins, "gamesPlayed", "updatedAt")
        VALUES (${`ctpp${run}${label}`.slice(0, 25)}, ${t!.id}, ${users[label]!.id}, 2, 2, 3, now())`);
    }

    // B14 population: two members with real games (CC0, P3's writer), one without.
    const opponent = (await ensureSeedUser(db, { ...P06_OPPONENT }, true)).member!;
    const source = personaSourceGames()["1500:BLITZ"];
    for (const [i, label] of ["accent", "kolkata"].entries()) {
      const u = users[label]!;
      const f = personaFixture({ id: u.id, ref: u.ref, name: label, rating: null }, opponent, {
        key: `p10b:${run}:${label}`,
        source: source[i]!,
        endedAt: new Date(NOW.getTime() - (i + 1) * 3_600_000),
        analyse: false,
      }, { noClocks: false });
      await writeFixtures(db, [f]);
    }
    scope = Object.values(users).map((u) => u.id);
  });

  after(async () => {
    if (db) {
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "userId" = ANY(${scope}::bigint[])`);
      await db.$disconnect();
    }
  });

  it("B8 usernames: dry run writes nothing; --apply names every member by §8.6; a second --apply changes 0", async () => {
    const dry = await backfillUsernames(db, { apply: false, now: NOW, scope });
    assert.equal(dry.candidates, 8, "ten members: the system user is excluded, the taker already has a username");
    assert.equal(dry.changed, 0);
    assert.ok(dry.verifyFailures > 0, "a dry run leaves the members unnamed");
    const auditsBefore = await audits("backfill.usernames");

    const applied = await backfillUsernames(db, { apply: true, now: NOW, scope, batchSize: 3 });
    assert.equal(applied.changed, applied.candidates);
    assert.equal(applied.verifyFailures, 0);
    assert.equal(applied.batches, 3, "batches of 3 by id: 3 + 3 + 2");
    assert.equal(await audits("backfill.usernames"), auditsBefore + 1);

    const rows = await db.$queryRaw<{ label: string; username: string | null; key: string | null; display: string | null; changed: Date | null }[]>(Prisma.sql`
      SELECT split_part(email, '-', 2) AS label, username, "usernameKey" AS key, "displayName" AS display, "usernameChangedAt" AS changed
        FROM users WHERE id = ANY(${scope}::bigint[])`);
    const by = Object.fromEntries(rows.map((r) => [r.label, r]));
    assert.equal(by.linked!.username, `Knight_${run}`.slice(0, 20), "the linked Chess.com handle, display casing kept");
    assert.equal(by.linked!.key, by.linked!.username!.toLowerCase());
    const accentFirst = usernameCandidates({ handles: [], name: "José Álvarez-Núñez", code: users.accent!.code })[0]!;
    assert.equal(by.accent!.key, accentFirst.toLowerCase(), "slug(name)_xxxx");
    assert.match(by.accent!.key!, /^jose_alvarez_n[a-z_]*_[a-z2-7]{4}$/, "accents folded");
    const clashForms = usernameCandidates({ handles: [], name: "Mira Sol", code: users.clash!.code });
    assert.equal(by.clash!.key, clashForms[1]!.toLowerCase(), "the first choice was taken: the next form");
    assert.match(by.clash!.key!, /_2$/);
    assert.equal(by.system!.key, null, "system users are not named");
    for (const r of rows.filter((x) => x.label !== "system")) {
      assert.match(r.key!, /^[a-z0-9][a-z0-9_]{2,19}$/);
      assert.equal(r.changed, null, "usernameChangedAt stays NULL (no cooldown on the first change)");
    }
    assert.equal(by.accent!.display, "José Álvarez-Núñez", "displayName = left(name, 24) when it was null");

    const again = await backfillUsernames(db, { apply: true, now: NOW, scope });
    assert.deepEqual([again.candidates, again.changed, again.verifyFailures], [0, 0, 0]);
  });

  it("B12 prefs-derived: recomputes the derived columns in three zones; reminders off stay NULL; idempotent", async () => {
    const dry = await backfillPrefsDerived(db, { apply: false, now: NOW, scope });
    assert.equal(dry.candidates, 4);
    assert.ok(dry.verifyFailures >= 3, "three rows are stale before the apply");
    const applied = await backfillPrefsDerived(db, { apply: true, now: NOW, scope });
    assert.equal(applied.changed, 4, "the reminders-off row still gets its quiet hours and opt-ins");
    assert.equal(applied.verifyFailures, 0);
    const rows = await db.$queryRaw<{ id: bigint; rem: number | null; qs: number | null; qe: number | null; push: string[]; email: string[] }[]>(Prisma.sql`
      SELECT "userId" AS id, "reminderUtcMinute" AS rem, "quietStartUtcMinute" AS qs, "quietEndUtcMinute" AS qe, "pushOptIns" AS push, "emailOptIns" AS email
        FROM user_settings WHERE "userId" = ANY(${scope}::bigint[])`);
    const of = (label: string) => rows.find((r) => r.id === users[label]!.id)!;
    // Plan §8.10 fixtures: Kolkata (+330) 19:00 → 810; Kathmandu (+345) → 795; New York 19:00 → 0 in winter (−300).
    assert.equal(of("kolkata").rem, 810);
    assert.equal(of("kathmandu").rem, 795);
    assert.equal(of("newyork").rem, 0);
    assert.equal(of("off").rem, null);
    assert.deepEqual([of("kolkata").qs, of("kolkata").qe], [(22 * 60 - 330 + 1440) % 1440, (8 * 60 - 330 + 1440) % 1440]);
    assert.ok(of("kolkata").push.includes("MISTAKES_DUE") && of("kolkata").email.includes("WEEKLY_PROGRESS"));
    assert.ok(of("kathmandu").push.includes("CHALLENGE"));
    // The stored section is read with its defaults (an absent channel is the channel's default, not "off").
    assert.deepEqual(derivedFor({}, "Asia/Kolkata", NOW), deriveNotificationColumns(NotificationPrefs.parse({}), "Asia/Kolkata", NOW));
    const again = await backfillPrefsDerived(db, { apply: true, now: NOW, scope });
    assert.deepEqual([again.candidates, again.changed, again.verifyFailures], [1, 0, 0], "only the reminders-off row matches, unchanged");
  });

  it("B13 participant-names: snapshots displayName ?? name; idempotent", async () => {
    const dry = await backfillParticipantNames(db, { apply: false, now: NOW, scope });
    assert.deepEqual([dry.candidates, dry.changed, dry.verifyFailures], [2, 0, 2]);
    const applied = await backfillParticipantNames(db, { apply: true, now: NOW, scope });
    assert.deepEqual([applied.changed, applied.verifyFailures], [2, 0]);
    const names = await db.$queryRaw<{ name: string }[]>(Prisma.sql`
      SELECT "displayName" AS name FROM tournament_participants WHERE "userId" = ANY(${scope}::bigint[]) ORDER BY "displayName"`);
    assert.deepEqual(names.map((n) => n.name), ["Arjun Mehta", "Hosty"]);
    const again = await backfillParticipantNames(db, { apply: true, now: NOW, scope });
    assert.deepEqual([again.candidates, again.changed], [0, 0]);
  });

  it("B14 milestones-initial: one silent MILESTONES_EVALUATE per member with a game; job count = members", async () => {
    const dry = await backfillMilestonesInitial(db, { apply: false, now: NOW, scope });
    assert.deepEqual([dry.candidates, dry.changed], [2, 0]);
    const applied = await backfillMilestonesInitial(db, { apply: true, now: NOW, scope });
    assert.deepEqual([applied.changed, applied.verifyFailures], [2, 0]);
    const jobs = await db.$queryRaw<{ userId: bigint; dedupeKey: string; priority: number; payload: { silent?: boolean; trigger?: string }; status: string }[]>(Prisma.sql`
      SELECT "userId", "dedupeKey", priority, payload, status::text AS status FROM jobs
       WHERE kind = 'MILESTONES_EVALUATE' AND "userId" = ANY(${scope}::bigint[]) ORDER BY "userId"`);
    assert.equal(jobs.length, 2);
    for (const j of jobs) {
      assert.equal(j.dedupeKey, milestonesDedupeKey(j.userId));
      assert.equal(j.priority, JOB_PRIORITY.MILESTONES);
      assert.deepEqual([j.payload.silent, j.payload.trigger, j.status], [true, "backfill", "QUEUED"]);
    }
    const again = await backfillMilestonesInitial(db, { apply: true, now: NOW, scope });
    assert.deepEqual([again.candidates, again.changed, again.verifyFailures], [0, 0, 0]);
  });

  // FIX-2 (verify-2 C7): P11's stand-in kept the choice in consent_records; since P10 the stored choice is
  // user_settings.consent. The newest usable record moves over; a stored choice is never overwritten.
  it("B15 consent-choice: the newest current-version record becomes user_settings.consent; stored choices kept; idempotent", async () => {
    const a = await makeUser("cna", "Consent A");
    const b = await makeUser("cnb", "Consent B");
    const c = await makeUser("cnc", "Consent C");
    const d = await makeUser("cnd", "Consent D");
    const own = [a.id, b.id, c.id, d.id];
    const record = (u: { id: bigint }, version: string, analytics: boolean, source: string, at: string) =>
      db.$executeRaw(Prisma.sql`INSERT INTO consent_records ("userId", version, analytics, replay, marketing, method, source, "createdAt")
        VALUES (${u.id}, ${version}, ${analytics}, false, false, 'save', ${source}, ${at}::timestamp)`);
    await record(a, "v1", false, "banner", "2026-11-20T10:00:00.000");
    await record(a, "v1", true, "settings", "2026-11-25T10:00:00.000");
    await record(b, "v1", true, "banner", "2026-11-20T10:00:00.000");
    await db.$executeRaw(Prisma.sql`INSERT INTO user_settings ("userId", consent, "updatedAt")
      VALUES (${b.id}, ${JSON.stringify({ v: 1, analytics: false, replay: false, marketing: false, at: "2026-11-30T10:00:00.000Z", source: "settings" })}::jsonb, now())`);
    await record(c, "v0", true, "banner", "2026-11-20T10:00:00.000");
    await record(d, "v1", false, "banner", "2026-11-21T08:30:00.000");
    await db.$executeRaw(Prisma.sql`INSERT INTO user_settings ("userId", prefs, "prefsVersion", "updatedAt") VALUES (${d.id}, '{"appearance":{"theme":"dark"}}', 3, now())`);

    const dry = await backfillConsentChoice(db, { apply: false, now: NOW, scope: own });
    assert.deepEqual([dry.candidates, dry.changed, dry.verifyFailures], [2, 0, 2]);
    const applied = await backfillConsentChoice(db, { apply: true, now: NOW, scope: own });
    assert.deepEqual([applied.changed, applied.verifyFailures], [2, 0]);
    const rows = await db.$queryRaw<{ userId: bigint; consent: Record<string, unknown> | null; prefs: unknown; prefsVersion: number }[]>(
      Prisma.sql`SELECT "userId", consent, prefs, "prefsVersion" FROM user_settings WHERE "userId" = ANY(${own}::bigint[]) ORDER BY "userId"`,
    );
    const of = (u: { id: bigint }) => rows.find((r) => r.userId === u.id);
    assert.deepEqual(of(a)?.consent, { v: 1, analytics: true, replay: false, marketing: false, at: "2026-11-25T10:00:00.000Z", source: "settings" });
    assert.equal(of(b)?.consent?.at, "2026-11-30T10:00:00.000Z", "a stored choice is never overwritten");
    assert.equal(of(c), undefined, "another policy version is not a choice: asked again");
    assert.deepEqual([of(d)?.consent?.source, of(d)?.prefs, of(d)?.prefsVersion], ["banner", { appearance: { theme: "dark" } }, 3]);
    const { parseConsent } = await import("@repo/db/json");
    assert.ok(parseConsent(of(a)?.consent), "the reader accepts the document");
    const again = await backfillConsentChoice(db, { apply: true, now: NOW, scope: own });
    assert.deepEqual([again.candidates, again.changed, again.verifyFailures], [0, 0, 0]);
  });
});
