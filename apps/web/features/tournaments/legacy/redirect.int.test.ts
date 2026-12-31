/**
 * The pre-P12 URLs with `tournaments-v3` on (phase-12 plan §4.0 redirects table; interface check D-A): where
 * `/tournament/<ref>` and `/join-tournament/<code>` send a visitor. Data: tournaments created through ADM-8b (the
 * product's create path, test/api/tournaments-world.ts) and one legacy row written the way `POST /api/tournament/create`
 * writes it (no slug, no invite code: a row B7 has not backfilled). Throwaway Docker Postgres only (TEST_DATABASE_URL).
 */
import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";
import { TEST_URL, tournamentsWorld, type TournamentsWorld, type U } from "@/test/api/tournaments-world";

describe("legacy tournament URLs → the v3 pages (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: TournamentsWorld;
  let admin!: U;
  let pub!: { slug: string; ref: string; code: string };
  let invite!: { slug: string; ref: string; code: string };
  let legacyRef!: string;
  let mod!: typeof import("./redirect.server");
  let make!: (visibility: "public" | "invite") => Promise<{ slug: string; ref: string; code: string }>;

  before(async () => {
    w = await tournamentsWorld();
    admin = await w.user("admin");
    make = async (visibility: "public" | "invite") => {
      const slug = String((await w.createTournament(admin, { visibility })).slug);
      const row = await w.tRow(slug);
      return { slug, ref: String(row.referenceId), code: String(row.inviteCode) };
    };
    pub = await make("public");
    invite = await make("invite");
    // `POST /api/tournament/create` (legacy): no slug, no invite code.
    const legacy = await w.db.tournament.create({
      data: {
        name: `Legacy Cup ${w.run}`,
        description: "A legacy arena.",
        mode: "FREE",
        status: "LOBBY",
        durationMinutes: 60,
        initialTimeSeconds: 300,
        incrementSeconds: 3,
        maxParticipants: null,
        createdByUserId: admin.id,
        scheduledStartAt: new Date(Date.now() + 3_600_000),
      },
    });
    legacyRef = legacy.referenceId;
    mod = await import("./redirect.server");
  });
  after(async () => {
    if (legacyRef) await w?.db.tournament.deleteMany({ where: { referenceId: legacyRef } });
    await w?.teardown();
  });

  it("/tournament/<ref> → /t/<slug>; unknown or malformed → /tournaments; no slug yet → the legacy page", async () => {
    assert.ok(pub.slug && pub.code.length === 8, "ADM-8b gave the tournament a slug and an invite code");
    assert.deepEqual(await mod.legacyRoomTarget(pub.ref), { kind: "redirect", to: `/t/${pub.slug}` });
    assert.deepEqual(await mod.legacyRoomTarget(invite.ref), { kind: "redirect", to: `/t/${invite.slug}` });
    assert.deepEqual(await mod.legacyRoomTarget(`cnotarealref${w.run}`), { kind: "redirect", to: "/tournaments" });
    assert.deepEqual(await mod.legacyRoomTarget("a b/c"), { kind: "redirect", to: "/tournaments" });
    assert.deepEqual(await mod.legacyRoomTarget(legacyRef), { kind: "legacy" });
  });

  it("/tournament/<ref> of a settled arena goes there in ONE hop (the room's status router applied; P13 merge URL parity)", async () => {
    const gone = await make("public");
    const r = await w.call(w.routes.adminCancel, "POST", `/api/admin/tournaments/${gone.slug}/cancel`, admin, { body: { reason: "x" }, params: { slug: gone.slug } });
    assert.equal(r.res.status, 200, "ADM-8e cancelled the arena");
    assert.deepEqual(await mod.legacyRoomTarget(gone.ref), { kind: "redirect", to: `/tournaments?cancelled=${encodeURIComponent(gone.slug)}` });
  });

  it("/join-tournament/<code> → /t/<slug>/join?c=<code>&i=<tag> (the code as typed: lower case, dashes)", async () => {
    assert.deepEqual(await mod.legacyJoinTarget(invite.code, "tag123"), { kind: "redirect", to: `/t/${invite.slug}/join?c=${invite.code}&i=tag123` });
    const typed = `${invite.code.slice(0, 4).toLowerCase()}-${invite.code.slice(4).toLowerCase()}`;
    assert.deepEqual(await mod.legacyJoinTarget(typed, null), { kind: "redirect", to: `/t/${invite.slug}/join?c=${invite.code}` });
  });

  it("/join-tournament/<referenceId> (old TournamentShareModal links) → the join page with the row's own code", async () => {
    assert.deepEqual(await mod.legacyJoinTarget(pub.ref, null), { kind: "redirect", to: `/t/${pub.slug}/join?c=${pub.code}` });
    assert.deepEqual(await mod.legacyJoinTarget(legacyRef, null), { kind: "legacy" });
  });

  it("an unknown or malformed code is the invite card's not_found, in place (regression: bad-invite-not-found)", async () => {
    assert.deepEqual(await mod.legacyJoinTarget(`cnotarealref${w.run}`, null), { kind: "not_found" });
    assert.deepEqual(await mod.legacyJoinTarget("ZZZZ2222", null), { kind: "not_found" });
    assert.deepEqual(await mod.legacyJoinTarget("??", null), { kind: "not_found" });
  });
});
