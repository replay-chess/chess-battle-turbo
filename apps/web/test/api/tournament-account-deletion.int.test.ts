/**
 * P10's account deletion against P12's tournament rows (phase-12 plan §11.4, §12.4 "a deleted user shows as 'Deleted
 * player' in finished standings"; verify-2 correctness 1 and 4, security 1 and 3). Every row is written through the
 * product: ADM-8b creates the arenas, TOU-4a joins (the snapshot name), TOU-9a/b start and end, INT-10 pairs, P2's
 * `finishGame` plays the game, INT-11b finalizes, ADM-8e cancels, P10's `assignGeneratedUsername` gives the members a
 * handle and a display name, and P10's `deleteAccount` (the whole deletion transaction) deletes them.
 *
 *   finished   the champion deletes the account: TOU-11 and the stored FinalStandingsV1 show the deleted person (no ref,
 *              handle, rating; rank and score kept), the arena's cached reads are purged
 *   cancelled  a member with a display name joins, the arena is cancelled, the member deletes: TOU-3 shows "Deleted
 *              player", never the account name (the join snapshot was the display name)
 *   lobby      a cap-2 lobby: one of two players deletes → participantCount = rows (1), `tournament:player_left` to the
 *              room, a third member can join
 *   host       `hosting_tournament` blocks the arena's host (hostUserId), not the admin who created it; a host-less
 *              arena is hosted by its creator
 *   race       an arena finalized during the deletion (before the open participations go, or waiting on them) never
 *              keeps the member's name, ref or rating (verify-1 correctness 2; P10's statement order)
 *   renamed    TOU-11 reads the live handle: a renamed member's row carries the new one; ADM-15's route purges
 * Skipped unless TEST_DATABASE_URL is set; a throwaway local Postgres only.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { parseFinalStandings } from "@repo/db/json";
import { createMemoryProvider } from "@/lib/billing/providers/memory";
import { TEST_URL, tournamentsWorld, type TournamentsWorld, type U } from "./tournaments-world";

const PEPPER = randomBytes(32).toString("hex");
const ENV = { HASH_PEPPER: PEPPER, ACCOUNT_DATA_KEYS: `t1:${randomBytes(32).toString("base64")}` } as const;

describe("P12 × P10 account deletion (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: TournamentsWorld;
  let admin!: U;
  const m: U[] = [];
  const saved = new Map<string, string | undefined>();
  const restores: (() => void)[] = [];
  const P = (slug: string) => ({ params: { slug } });

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved.set(k, process.env[k]);
      process.env[k] = v;
    }
    w = await tournamentsWorld();
    admin = await w.user("admin");
    for (let i = 0; i < 8; i += 1) m.push(await w.user("member", `Real Name${i}`));
    const [profile, billing, deletion, telemetry] = await Promise.all([
      import("@/lib/services/profile"),
      import("@/lib/billing/providers"),
      import("@/lib/services/account-deletion"),
      import("@/lib/account/telemetry.server"),
    ]);
    restores.push(profile.setAccountV3Flag(async () => true));
    restores.push(profile.setPlayerPurger({ page: () => undefined, cdn: async () => undefined }));
    const provider = createMemoryProvider();
    provider.cancelNow = async () => undefined;
    restores.push(billing.setBillingProviderForTests(provider));
    restores.push(deletion.setClerkUserDeleter(async () => undefined));
    restores.push(telemetry.setAccountEventSink(() => undefined));
    // ADM-15's admin-write hook revalidates the admin metrics tag through the catalog purger (recorded, as admin.contract).
    const catalog = await import("@/lib/catalog/revalidate");
    restores.push(catalog.setRevalidateDeps({ revalidate: () => undefined, report: () => undefined }));
    // Handles and display names the P10 way (the Clerk user.created generator): "Pseudonym N", not the account name.
    const { assignGeneratedUsername } = await import("@/lib/services/username");
    for (const [i, u] of m.entries()) assert.ok(await assignGeneratedUsername(u.id, { displayName: `Pseudonym ${i}`, now: new Date() }));
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    await w?.teardown();
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function deleteMember(u: U) {
    const { deleteAccount } = await import("@/lib/services/account-deletion");
    const tasks: (() => unknown)[] = [];
    const out = await deleteAccount({ userId: u.id, source: "admin", now: new Date(), after: (t) => void tasks.push(t) });
    for (const t of tasks) await t();
    return out;
  }

  async function pair(slug: string, white: U, black: U, tag: string): Promise<string> {
    const pr = await w.signed(w.routes.pairings, "POST", `/api/internal/tournaments/${slug}/pairings`, {
      v: 1,
      pairs: [{ whiteRef: white.ref, blackRef: black.ref, clientPairId: `del-${w.run}-${tag}` }],
    }, P(slug));
    assert.equal(pr.res.status, 200, JSON.stringify(pr.json));
    const [res] = pr.json.data.results as { ok: boolean; game: { ref: string } }[];
    assert.ok(res?.ok, JSON.stringify(pr.json.data));
    return res!.game.ref;
  }

  async function finishedArena(players: U[], winner: U, loser: U, tag: string): Promise<string> {
    const { slug } = await w.createTournament(admin);
    for (const u of players) assert.equal((await w.join(slug, u)).res.status, 201);
    const s = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...P(slug) });
    assert.equal(s.res.status, 200, JSON.stringify(s.json));
    const ref = await pair(slug, winner, loser, tag);
    const fin = await w.playAndFinish(ref, "w");
    assert.equal(fin.finished, true);
    const end = await w.call(w.routes.end, "POST", `/api/tournaments/${slug}/end`, admin, { body: {}, ...P(slug) });
    assert.equal(end.res.status, 200, JSON.stringify(end.json));
    const endsAt = new Date((await w.tRow(slug)).endsAt).getTime();
    const done = await w.signed(w.routes.finalize, "POST", `/api/internal/tournaments/${slug}/finalize`, { v: 1, at: new Date(endsAt).toISOString(), forced: false }, { ...P(slug), now: endsAt + 1_000 });
    assert.equal(done.res.status, 200, JSON.stringify(done.json));
    return slug;
  }

  const results = async (slug: string) => {
    const r = await w.call(w.routes.results, "GET", `/api/tournaments/${slug}/results`, null, P(slug));
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    return r.json.data.standings as { rank: number; player: { ref: string | null; username: string | null; displayName: string; rating: number | null }; score: number }[];
  };

  it("finished: the champion deletes the account → the results and the frozen document show the deleted person; caches purged", async () => {
    const [a, b] = [m[0]!, m[1]!];
    const slug = await finishedArena([a, b], a, b, "fin");
    const before = await results(slug);
    assert.equal(before[0]!.player.ref, a.ref);
    assert.equal(before[0]!.player.displayName, "Pseudonym 0");
    assert.ok(before[0]!.player.username);
    const purgedBefore = w.rec.purges.length;

    assert.ok(await deleteMember(a));
    const after = await results(slug);
    assert.deepEqual(
      { ...after[0]!.player, rank: after[0]!.rank, score: after[0]!.score },
      { ref: null, username: null, displayName: "Deleted player", initials: "DP", avatarUrl: null, rating: null, rank: 1, score: before[0]!.score },
    );
    assert.equal(after[1]!.player.ref, b.ref, "the other player is untouched");
    const doc = parseFinalStandings((await w.tRow(slug)).finalStandings);
    assert.ok(doc, "the stored document still parses");
    const text = JSON.stringify(doc);
    assert.ok(!text.includes(a.ref) && !text.includes("Pseudonym 0") && !text.includes(a.name), "nothing of the member is left in it");
    assert.ok(w.rec.purges.slice(purgedBefore).some((t) => t.includes(slug)), "the arena's cached reads were purged");
  });

  it("cancelled: the join snapshot is the display name, and a deletion leaves 'Deleted player', never the account name", async () => {
    const c = m[2]!;
    const { slug } = await w.createTournament(admin);
    assert.equal((await w.join(slug, c)).res.status, 201);
    const snap = await w.db.$queryRawUnsafe<{ dn: string }[]>(
      `SELECT p."displayName" AS dn FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId" WHERE t.slug = $1`,
      slug,
    );
    assert.deepEqual(snap, [{ dn: "Pseudonym 2" }], "the shown name is stored, not the account name");
    const cancel = await w.call(w.routes.adminCancel, "POST", `/api/admin/tournaments/${slug}/cancel`, admin, { body: { reason: "Test cancel." }, ...P(slug) });
    assert.equal(cancel.res.status, 200, JSON.stringify(cancel.json));
    assert.ok(await deleteMember(c));
    for (const route of [w.routes.participants, w.routes.standings] as const) {
      const path = route === w.routes.participants ? `/api/tournaments/${slug}/participants` : `/api/tournaments/${slug}/standings`;
      const r = await w.call(route, "GET", path, null, P(slug));
      assert.equal(r.res.status, 200, JSON.stringify(r.json));
      const text = JSON.stringify(r.json.data);
      assert.ok(!text.includes(c.name) && !text.includes("Pseudonym 2"), `${path}: neither name is public`);
      assert.match(text, /Deleted player/);
    }
  });

  it("lobby: a deleted player leaves the counter, the room is told, and the freed place can be taken", async () => {
    const [d, e, f] = [m[3]!, m[4]!, m[5]!];
    const { slug } = await w.createTournament(admin, { maxParticipants: 2 });
    for (const u of [d, e]) assert.equal((await w.join(slug, u)).res.status, 201);
    assert.equal((await w.join(slug, f)).json.error.details.reason, "tournament_full");
    const emits = w.rec.emits.length;
    assert.ok(await deleteMember(d));
    const t = await w.tRow(slug);
    const rows = await w.db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM tournament_participants WHERE "tournamentId" = $1`, t.id);
    assert.equal(t.participantCount, rows[0]!.n);
    assert.equal(t.participantCount, 1);
    const left = w.rec.emits.slice(emits).find((x) => x.body.event === "tournament:player_left");
    assert.ok(left, "player_left was sent");
    assert.deepEqual(left!.body.data, { slug, playerRef: d.ref, count: 1, at: (left!.body.data as { at: number }).at });
    assert.equal((await w.join(slug, f)).res.status, 201, "the freed place is joinable");
  });

  it("host: hosting_tournament blocks the arena's host (hostUserId), not the admin who created it", async () => {
    const host = m[6]!;
    const creator = await w.user("admin", "Creator");
    const { slug } = await w.createTournament(creator, { hostRef: host.ref });
    assert.equal((await w.tRow(slug)).hostUserId, host.id);
    const { deletionFactsSql } = await import("@/lib/services/account-deletion");
    const facts = async (u: U) => (await w.db.$queryRaw<{ hostedOpenTournaments: number }[]>(deletionFactsSql(u.id)))[0]!.hostedOpenTournaments;
    assert.equal(await facts(host), 1, "the host hosts it");
    assert.equal(await facts(creator), 0, "the creating admin does not");
    await assert.rejects(deleteMember(host), (err: { code?: string; details?: { reason?: string } }) => err.details?.reason === "hosting_tournament");
  });

  it("host-less: an arena created with no host is hosted by its creator, whose deletion answers 409 hosting_tournament (verify-1 tests-quality 2c)", async () => {
    const creator = await w.user("admin", "Hostless");
    const { slug } = await w.createTournament(creator);
    const row = await w.tRow(slug);
    assert.deepEqual([row.hostUserId, String(row.createdByUserId)], [null, String(creator.id)], "no host; the creator is recorded");
    const { deletionFactsSql } = await import("@/lib/services/account-deletion");
    const facts = (await w.db.$queryRaw<{ hostedOpenTournaments: number }[]>(deletionFactsSql(creator.id)))[0]!;
    assert.equal(facts.hostedOpenTournaments, 1, "the creator hosts a host-less arena");
    await assert.rejects(deleteMember(creator), (err: { details?: { reason?: string } }) => err.details?.reason === "hosting_tournament");
    assert.equal((await w.db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM users WHERE id = $1`, creator.id)).length, 1, "nothing deleted");
  });

  /** Three members with P10 display names in a started arena; x beats y; the admin ends it (endsAt = now). */
  async function endedArena(tag: string) {
    const { assignGeneratedUsername } = await import("@/lib/services/username");
    const ps: U[] = [];
    for (let i = 0; i < 3; i += 1) {
      const u = await w.user("member", `Race Real${tag}${i}`);
      assert.ok(await assignGeneratedUsername(u.id, { displayName: `Shown ${tag}${i}`, now: new Date() }));
      ps.push(u);
    }
    const [x, y] = ps as [U, U, U];
    const { slug } = await w.createTournament(admin);
    for (const u of ps) assert.equal((await w.join(slug, u)).res.status, 201);
    const s = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...P(slug) });
    assert.equal(s.res.status, 200, JSON.stringify(s.json));
    assert.equal((await w.playAndFinish(await pair(slug, x, y, tag), "w")).finished, true);
    const end = await w.call(w.routes.end, "POST", `/api/tournaments/${slug}/end`, admin, { body: {}, ...P(slug) });
    assert.equal(end.res.status, 200, JSON.stringify(end.json));
    const endsAt = new Date((await w.tRow(slug)).endsAt).getTime();
    const finalize = () =>
      w.signed(w.routes.finalize, "POST", `/api/internal/tournaments/${slug}/finalize`, { v: 1, at: new Date(endsAt).toISOString(), forced: false }, { ...P(slug), now: endsAt + 1_000 });
    return { slug, ps, finalize };
  }

  /** Nothing of the member (ref, account name, shown name) in the frozen document, the name snapshots or TOU-11. */
  async function assertGone(slug: string, u: U, shown: string) {
    const t = await w.tRow(slug);
    assert.equal(t.status, "COMPLETED");
    const text = JSON.stringify(parseFinalStandings(t.finalStandings));
    for (const v of [u.ref, u.name, shown]) assert.ok(!text.includes(v), `the frozen document holds no "${v}"`);
    const names = await w.db.$queryRawUnsafe<{ dn: string | null }[]>(`SELECT "displayName" AS dn FROM tournament_participants WHERE "tournamentId" = $1`, t.id);
    assert.ok(!names.some((n) => n.dn === shown || n.dn === u.name), "no name snapshot of the member");
    const pub = JSON.stringify(await results(slug));
    for (const v of [u.ref, u.name, shown]) assert.ok(!pub.includes(v), `TOU-11 shows no "${v}"`);
  }

  it("deletion vs finalize: an arena finalized in the middle of the deletion (before its open participations go) still loses the member (verify-1 correctness 2)", async () => {
    const { slug, ps, finalize } = await endedArena("a");
    const victim = ps[0]!;
    const { setDeletionStatementHook } = await import("@/lib/services/account-deletion");
    let finalized = 0;
    const restore = setDeletionStatementHook(async (id) => {
      if (id !== "open_participations_count") return;
      // Another connection finalizes the arena here: the reviewer's interleaving (logs/verify3-cd/delete-vs-finalize.log).
      const fin = await finalize();
      assert.equal(fin.res.status, 200, JSON.stringify(fin.json));
      finalized += 1;
    });
    try {
      assert.ok(await deleteMember(victim));
    } finally {
      restore();
    }
    assert.equal(finalized, 1, "the finalize ran inside the deletion");
    await assertGone(slug, victim, "Shown a0");
    const rows = await results(slug);
    assert.equal(rows.length, 3, "the member's row is kept (finished arena), as the deleted person");
    assert.deepEqual(rows.filter((r) => r.player.ref === null).map((r) => [r.player.displayName, r.rank]), [["Deleted player", 1]]);
  });

  it("deletion vs finalize: a finalize that starts after the counter UPDATE waits for the deletion and freezes without the member (verify-1 correctness 2)", async () => {
    const { slug, ps, finalize } = await endedArena("b");
    const victim = ps[1]!;
    const { setDeletionStatementHook } = await import("@/lib/services/account-deletion");
    let pending: ReturnType<typeof finalize> | null = null;
    let settled = false;
    let waitedInHook: boolean | null = null;
    const restore = setDeletionStatementHook(async (id) => {
      if (id !== "finished_participants_name" || pending) return;
      // Another connection starts the finalize here, after `open_participations_count` locked the arena's row.
      pending = finalize();
      void pending.then(() => {
        settled = true;
      });
      await new Promise((r) => setTimeout(r, 500));
      waitedInHook = !settled;
    });
    try {
      assert.ok(await deleteMember(victim));
    } finally {
      restore();
    }
    assert.equal(waitedInHook, true, "the finalize waited for the deletion's lock on the arena (500 ms inside the transaction)");
    const fin = await pending!;
    assert.equal(fin.res.status, 200, JSON.stringify(fin.json));
    await assertGone(slug, victim, "Shown b1");
    const rows = await results(slug);
    assert.equal(rows.length, 2, "the live arena's participation was deleted before the freeze");
    assert.ok(rows.every((r) => r.player.ref !== null));
  });

  it("renamed: the results carry the member's current handle", async () => {
    const [g, h] = [m[7]!, m[1]!];
    const slug = await finishedArena([g, h], g, h, "ren");
    const old = (await results(slug))[0]!.player.username;
    // ADM-15 through its route (verify-1 tests-quality 2a): the route itself must purge the member's tournaments.
    const rename = (await import("@/app/api/admin/users/[ref]/rename/route")) as unknown as Parameters<typeof w.call>[0];
    const fresh = `ren_${w.run.slice(-6)}`.slice(0, 20);
    const [purged, cdn] = [w.rec.purges.length, w.rec.cdn.length];
    const r = await w.call(rename, "POST", `/api/admin/users/${g.ref}/rename`, admin, { body: { username: fresh }, params: { ref: g.ref } });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    await w.runAfter(r.recorded);
    assert.ok(w.rec.purges.slice(purged).some((t) => t.includes(slug)), "the rename route purges the member's tournament reads");
    assert.ok(w.rec.cdn.slice(cdn).some((t) => t.includes(slug)), "and their CDN copies");
    const now = (await results(slug))[0]!;
    assert.notEqual(now.player.username, old);
    assert.equal(now.player.username, fresh);
    assert.equal(now.player.ref, g.ref);
  });
});
