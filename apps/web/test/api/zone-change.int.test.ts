/**
 * A time-zone write re-derives the P10 notification minutes (phase-10 plan §8.10; verify-2 C2) on a real Postgres
 * member: the reminder (19:00) and quiet-hour minutes saved through the real preferences writer (`patchPreferences` +
 * `deriveNotificationColumns`), then the zone changed by
 *   - ACC-5, the auto-import switch (`setAutoImport` with the browser's zone), and
 *   - ME-4, onboarding (`PATCH /api/me/onboarding {timeZone}`; the re-derive runs in its after()),
 * must end on the new zone's minutes, never the old zone's (which sent the reminder early or late until the member saved
 * notifications again). A member without notification prefs (account-v3 never wrote them) gets no user_settings write.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { NotificationPrefs } from "@repo/contracts/http/preferences";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { cleanPlayers, makePlayer, runId, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("zone writes re-derive the notification minutes (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let a!: Player;
  let b!: Player;
  let plain!: Player;

  before(async () => {
    db = new PrismaClient();
    a = await makePlayer(db, "za", run);
    b = await makePlayer(db, "zb", run);
    plain = await makePlayer(db, "zp", run);
    for (const p of [a, b, plain]) await db.$executeRaw(Prisma.sql`UPDATE users SET "timeZone" = 'Europe/London' WHERE id = ${p.id}`);
    for (const p of [a, plain]) {
      await db.$executeRaw(Prisma.sql`INSERT INTO linked_accounts ("userId", provider, "externalId", username, "usernameLower", "updatedAt")
        VALUES (${p.id}, 'CHESSCOM', ${`ext_${p.username}`}, ${p.username}, ${p.username}, now())`);
    }
  });
  after(async () => {
    for (const p of [a, b, plain]) await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "userId" = ${p.id}`);
    await cleanPlayers(db, [a, b, plain]);
    await db.$disconnect();
  });

  async function save19(p: Player, now: Date) {
    const { patchPreferences } = await import("@repo/domain/prefs/patchPreferences");
    const { deriveNotificationColumns } = await import("@/lib/prefs/derived");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    await patchPreferences(rawDb(db as never), p.id, { notifications: { reminderTime: "19:00", quietHours: { enabled: true } } } as never, {
      derive: deriveNotificationColumns,
      now,
    });
  }
  const columns = async (p: Player) =>
    (
      await db.$queryRaw<{ r: number | null; qs: number | null; qe: number | null }[]>(
        Prisma.sql`SELECT "reminderUtcMinute" AS r, "quietStartUtcMinute" AS qs, "quietEndUtcMinute" AS qe FROM user_settings WHERE "userId" = ${p.id}`,
      )
    )[0];
  async function expectedFor(zone: string, now: Date) {
    const { deriveNotificationColumns } = await import("@/lib/prefs/derived");
    const d = deriveNotificationColumns(NotificationPrefs.parse({ reminderTime: "19:00", quietHours: { enabled: true } }), zone, now);
    return { r: d.reminderUtcMinute, qs: d.quietStartUtcMinute, qe: d.quietEndUtcMinute };
  }

  it("ACC-5: the auto-import switch with a new zone re-derives the minutes and reports the moved reminder", async () => {
    const now = new Date();
    await save19(a, now);
    const london = await columns(a);
    assert.deepEqual(london, await expectedFor("Europe/London", now));
    const { setAutoImport } = await import("@/lib/accounts/link-service");
    const effects = { reminder: null as { previous: number | null; next: number | null } | null };
    await setAutoImport({ viewer: { id: a.id }, provider: "chesscom", autoImport: true, timeZone: "Asia/Kolkata", now, effects });
    const kolkata = await expectedFor("Asia/Kolkata", now);
    assert.deepEqual(await columns(a), kolkata);
    assert.notEqual(kolkata.r, london!.r);
    assert.deepEqual(effects.reminder, { previous: london!.r, next: kolkata.r });
    // The same zone again: nothing re-derived, no effect.
    const again = { reminder: null as { previous: number | null; next: number | null } | null };
    await setAutoImport({ viewer: { id: a.id }, provider: "chesscom", autoImport: true, timeZone: "Asia/Kolkata", now, effects: again });
    assert.equal(again.reminder, null);
  });

  it("ACC-5 for a member without notification prefs (account-v3 off): the zone moves, user_settings is not written", async () => {
    const { setAutoImport } = await import("@/lib/accounts/link-service");
    const effects = { reminder: null as { previous: number | null; next: number | null } | null };
    await setAutoImport({ viewer: { id: plain.id }, provider: "chesscom", autoImport: true, timeZone: "America/New_York", now: new Date(), effects });
    assert.equal(effects.reminder, null);
    assert.equal(await columns(plain), undefined);
  });

  it("ME-4: an onboarding zone write re-derives the minutes in after()", async () => {
    const now = new Date();
    await save19(b, now);
    const handler = (await import("@/app/api/me/onboarding/route")).PATCH as RouteHandler;
    const viewer = viewerFixture({ id: b.id, ref: b.ref });
    const t = installTestDeps({ userId: "user_zb", viewer, clock: now.getTime() });
    try {
      const res = await handler(
        request("/api/me/onboarding", { method: "PATCH", body: JSON.stringify({ timeZone: "America/Los_Angeles" }), headers: { "content-type": "application/json" } }),
        noParams(),
      );
      assert.equal(res.status, 200, await res.text());
      for (const task of t.recorded.afterTasks) await task();
    } finally {
      t.restore();
    }
    assert.deepEqual(await columns(b), await expectedFor("America/Los_Angeles", now));
  });
});
