/**
 * The legacy `/api/tournament/*` routes and the `tournaments-v3` flag against v3 rows, on a real Postgres (verify-1
 * security findings 1 and 3, tests-quality findings 1 and 2). The v3 arenas come from ADM-8b and TOU-4a
 * (tournaments-world.ts); the pre-P12 row is the shape the legacy create route writes (no slug, PUBLIC).
 *
 *   legacy list      never lists an invite-only arena; a v3 public arena and a legacy row are listed
 *   legacy detail    an invite-only arena 404s; an expired v3 arena is never auto-completed (it stays finalizable), a
 *                    legacy row still is
 *   legacy writes    join / find-match / cancel-search / start / end: 404 on an invite-only arena, 409 arena_managed on
 *                    a v3 arena, with no row written (the invite code, the cap, the counters and joinOrder stay the
 *                    engine's)
 *   legacy create    docs/native/BACKEND-COMPLIANCE.md C14: a name or a description with a blocked word → 400, no row
 *   tournaments-v3   off for the viewer: every session route 404s (join, leave, my state, my results, mine, start, end);
 *                    off in the environment (FLAGS_OVERRIDE, the flags-off project): every route 404s, the public
 *                    reads included
 *
 * Legacy session routes resolve the caller through P1's perf identity (`x-perf-token`, test hooks on), the path k6
 * uses: these routes never ran through route(), so the route harness's viewer does not reach them. Skipped unless
 * TEST_DATABASE_URL is set; loopback hosts only.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { TEST_URL, tournamentsWorld, type Handlers, type Loose, type TournamentsWorld, type U } from "./tournaments-world";

const MIN = 60_000;

describe("P12 legacy tournament routes and tournaments-v3 (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: TournamentsWorld;
  let admin!: U;
  const m: U[] = [];
  const perfToken = randomBytes(16).toString("hex");
  const saved: Record<string, string | undefined> = {};
  const legacy: Record<string, Handlers> = {};
  const legacyRefs: string[] = [];
  let invite!: { slug: string; ref: string };
  let arena!: { slug: string; ref: string };
  let old!: { ref: string; id: bigint };

  before(async () => {
    w = await tournamentsWorld();
    for (const k of ["PERF_AUTH_BYPASS", "PERF_TOKEN"]) saved[k] = process.env[k];
    process.env.PERF_AUTH_BYPASS = "true";
    process.env.PERF_TOKEN = perfToken;
    admin = await w.user("admin");
    for (let i = 0; i < 3; i += 1) m.push(await w.user("member", `Legacy${i}`));
    // Clerk's server SDK cannot run outside Next: the legacy detail route's session read gets a signed-out answer
    // (its participant lookup is not under test here), as test/integration/query-budget.int.test.ts does.
    const nodeModule = await import("node:module");
    nodeModule.registerHooks?.({
      resolve: (specifier, context, next) =>
        specifier === "@clerk/nextjs/server"
          ? {
              url:
                "data:text/javascript," +
                encodeURIComponent("export async function auth() { return { userId: null }; } export function clerkClient() { throw new Error('no Clerk in tests'); }"),
              shortCircuit: true,
            }
          : next(specifier, context),
    });
    legacy.list = (await import("@/app/api/tournament/route")) as unknown as Handlers;
    legacy.detail = (await import("@/app/api/tournament/[tournamentReferenceId]/route")) as unknown as Handlers;
    legacy.create = (await import("@/app/api/tournament/create/route")) as unknown as Handlers;
    legacy.join = (await import("@/app/api/tournament/join/route")) as unknown as Handlers;
    legacy.findMatch = (await import("@/app/api/tournament/find-match/route")) as unknown as Handlers;
    legacy.cancel = (await import("@/app/api/tournament/cancel-search/route")) as unknown as Handlers;
    legacy.start = (await import("@/app/api/tournament/start/route")) as unknown as Handlers;
    legacy.end = (await import("@/app/api/tournament/end/route")) as unknown as Handlers;

    const inv = await w.createTournament(admin, { visibility: "invite", maxParticipants: 2 });
    invite = { slug: inv.slug, ref: inv.ref };
    const pub = await w.createTournament(admin, { maxParticipants: 2 });
    arena = { slug: pub.slug, ref: pub.ref };
    await w.join(arena.slug, m[0]!);
    const row = await w.db.tournament.create({
      data: {
        name: `Legacy ${w.run}`,
        mode: "FREE",
        initialTimeSeconds: 300,
        incrementSeconds: 0,
        durationMinutes: 30,
        createdByUserId: admin.id,
        scheduledStartAt: new Date(Date.now() - 40 * MIN),
        startedAt: new Date(Date.now() - 40 * MIN),
        endsAt: new Date(Date.now() - 10 * MIN),
        status: "ACTIVE",
      },
      select: { id: true, referenceId: true },
    });
    old = { ref: row.referenceId, id: row.id };
    legacyRefs.push(row.referenceId);
  });
  after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (legacyRefs.length) await w?.db.$executeRawUnsafe(`DELETE FROM tournaments WHERE "referenceId" = ANY($1::text[])`, legacyRefs);
    await w?.teardown();
  });

  /** A legacy session call as `who` (P1's perf identity: the token header plus `userReferenceId` in the body). */
  async function legacyPost(h: Handlers, path: string, who: U, ref: string) {
    return w.call(h, "POST", path, null, {
      body: { tournamentReferenceId: ref, userReferenceId: who.ref },
      headers: { "x-perf-token": perfToken },
    });
  }
  const rowOf = async (ref: string) =>
    (await w.db.$queryRawUnsafe<Loose[]>(
      `SELECT status::text AS status, "participantCount", "joinSeq", "finalizedAt", "completedAt",
              (SELECT count(*)::int FROM tournament_participants p WHERE p."tournamentId" = t.id) AS rows
         FROM tournaments t WHERE "referenceId" = $1`,
      ref,
    ))[0]!;

  it("legacy list: invite-only arenas are never listed; public v3 and legacy rows are", async () => {
    const r = await w.call(legacy.list!, "GET", "/api/tournament?statuses=LOBBY,ACTIVE", null);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const refs = (r.json.data.tournaments as { referenceId: string }[]).map((t) => t.referenceId);
    assert.ok(!refs.includes(invite.ref), "the invite-only arena is unlisted");
    assert.ok(refs.includes(arena.ref), "the public arena is listed");
    assert.ok(refs.includes(old.ref), "the legacy row is listed");
    // The count reads the whole table, which the other int files (same database, run in parallel) change at any time:
    // compare only when the public LOBBY count was the same before and after the API call (REGRESSION-3: 6 !== 7 when
    // another file created an arena in between). The invite-only arena of this file is a LOBBY row throughout.
    const publicLobbies = async () =>
      (await w.db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM tournaments WHERE status = 'LOBBY' AND visibility = 'PUBLIC'`))[0]!.n;
    let compared = false;
    for (let attempt = 0; attempt < 20 && !compared; attempt += 1) {
      const before = await publicLobbies();
      const count = await w.call(legacy.list!, "GET", "/api/tournament?count=true&status=LOBBY", null);
      assert.equal(count.res.status, 200, JSON.stringify(count.json));
      if ((await publicLobbies()) !== before) continue;
      assert.equal(count.json.data.count, before, "the count leaves invite-only rows out too");
      compared = true;
    }
    assert.ok(compared, "a quiet moment to compare the count came within 20 attempts");
  });

  it("legacy create: the word filter on the name and the description (400, no row); a clean one is created", async () => {
    const create = (over: Loose) =>
      w.call(legacy.create!, "POST", "/api/tournament/create", null, {
        body: {
          name: `Clean ${w.run}`,
          description: "Friday blitz",
          mode: "FREE",
          durationMinutes: 30,
          initialTimeSeconds: 300,
          incrementSeconds: 5,
          scheduledStartAt: new Date(Date.now() + 60 * MIN).toISOString(),
          userReferenceId: m[0]!.ref,
          ...over,
        },
        headers: { "x-perf-token": perfToken },
      });
    const mine = async () =>
      (await w.db.$queryRawUnsafe<{ ref: string }[]>(`SELECT "referenceId" AS ref FROM tournaments WHERE "createdByUserId" = $1`, m[0]!.id)).map((r) => r.ref);
    for (const over of [{ name: `Fucking ${w.run}` }, { description: "No bitches here" }]) {
      const r = await create(over);
      assert.equal(r.res.status, 400, JSON.stringify(r.json));
    }
    assert.deepEqual(await mine(), []);
    const clean = await create({});
    assert.equal(clean.res.status, 201, JSON.stringify(clean.json));
    legacyRefs.push(...(await mine()));
    assert.equal((await mine()).length, 1);
  });

  it("legacy detail: an invite-only arena is not found (search mode too)", async () => {
    const r = await w.call(legacy.detail!, "GET", `/api/tournament/${invite.ref}`, null, { params: { tournamentReferenceId: invite.ref } });
    assert.equal(r.res.status, 404);
    const s = await w.call(legacy.detail!, "GET", `/api/tournament/${invite.ref}?search=a`, null, { params: { tournamentReferenceId: invite.ref } });
    assert.equal(s.res.status, 404);
  });

  it("legacy detail and search show the v3 person rule: the display name, never the account name behind it (verify-2 security 2)", async () => {
    const { assignGeneratedUsername } = await import("@/lib/services/username");
    const handle = await assignGeneratedUsername(m[0]!.id, { displayName: "Shown Pseudonym", now: new Date() });
    assert.ok(handle);
    const P = { params: { tournamentReferenceId: arena.ref } };
    const r = await w.call(legacy.detail!, "GET", `/api/tournament/${arena.ref}`, null, P);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const text = JSON.stringify(r.json.data);
    assert.ok(text.includes("Shown Pseudonym"), "the participant shows the display name");
    assert.ok(!text.includes(m[0]!.name), "the account name is not sent");
    const search = async (q: string) =>
      (await w.call(legacy.detail!, "GET", `/api/tournament/${arena.ref}?search=${encodeURIComponent(q)}`, null, P)).json.searchResults as { user: { name: string } }[];
    assert.deepEqual(await search(m[0]!.name.split(" ")[0]!), [], "the account name finds nothing");
    assert.deepEqual((await search("Pseudonym")).map((x) => x.user.name), ["Shown Pseudonym"]);
    assert.deepEqual((await search(handle!)).map((x) => x.user.name), ["Shown Pseudonym"], "the handle finds the member");
    assert.deepEqual(await search("%"), [], "the pattern is escaped");
  });

  it("legacy detail on an expired arena: the v3 row is never auto-completed (still finalizable); a legacy row still is", async () => {
    await w.db.$executeRawUnsafe(
      `UPDATE tournaments SET status = 'ACTIVE', "startedAt" = now() - interval '70 minutes', "endsAt" = now() - interval '5 minutes' WHERE slug = $1`,
      arena.slug,
    );
    const read = await w.call(legacy.detail!, "GET", `/api/tournament/${arena.ref}`, null, { params: { tournamentReferenceId: arena.ref } });
    assert.equal(read.res.status, 200, JSON.stringify(read.json));
    assert.equal(read.json.data.status, "ACTIVE");
    const a = await rowOf(arena.ref);
    assert.deepEqual([a.status, a.finalizedAt, a.completedAt], ["ACTIVE", null, null], "the arena stays ACTIVE for its finalize");

    // The legacy auto-complete then schedules its socket notify with Next's after(), which needs a Next request scope
    // (outside one the route answers 500); the write under test happened before it.
    await w.call(legacy.detail!, "GET", `/api/tournament/${old.ref}`, null, { params: { tournamentReferenceId: old.ref } });
    assert.equal((await rowOf(old.ref)).status, "COMPLETED", "a pre-P12 row keeps the legacy auto-complete");

    const { autoCompleteTournamentIfExpired } = await import("@/lib/services/tournament/tournament.service");
    const t = await w.db.tournament.findUniqueOrThrow({ where: { referenceId: arena.ref } });
    assert.equal(await autoCompleteTournamentIfExpired(t), false);
    assert.equal(await autoCompleteTournamentIfExpired({ ...t, slug: null }), false, "the write itself refuses a slugged row");
    assert.equal((await rowOf(arena.ref)).status, "ACTIVE");
    await w.db.$executeRawUnsafe(
      `UPDATE tournaments SET status = 'LOBBY', "startedAt" = NULL, "endsAt" = NULL WHERE slug = $1`,
      arena.slug,
    );
  });

  it("legacy join: 404 on an invite-only arena (no code bypass), 409 arena_managed on a v3 arena; nothing written", async () => {
    const before = await rowOf(invite.ref);
    const inv = await legacyPost(legacy.join!, "/api/tournament/join", m[1]!, invite.ref);
    assert.equal(inv.res.status, 404, JSON.stringify(inv.json));
    assert.deepEqual(await rowOf(invite.ref), before);

    const beforeArena = await rowOf(arena.ref);
    for (const who of [m[1]!, m[2]!]) {
      const r = await legacyPost(legacy.join!, "/api/tournament/join", who, arena.ref);
      assert.equal(r.res.status, 409, JSON.stringify(r.json));
      assert.equal(r.json.reason, "arena_managed");
    }
    assert.deepEqual(await rowOf(arena.ref), beforeArena, "the cap, the counter and joinOrder stay the engine's");
  });

  it("legacy find-match, cancel-search, start, end: 404 on invite-only, 409 on a v3 arena", async () => {
    const cases: [string, Handlers, U][] = [
      ["/api/tournament/find-match", legacy.findMatch!, m[0]!],
      ["/api/tournament/cancel-search", legacy.cancel!, m[0]!],
      ["/api/tournament/start", legacy.start!, admin],
      ["/api/tournament/end", legacy.end!, admin],
    ];
    const before = await rowOf(arena.ref);
    for (const [path, h, who] of cases) {
      const a = await legacyPost(h, path, who, arena.ref);
      assert.equal(a.res.status, 409, `${path} ${JSON.stringify(a.json)}`);
      assert.equal(a.json.reason, "arena_managed", path);
      const i = await legacyPost(h, path, who, invite.ref);
      assert.equal(i.res.status, 404, `${path} ${JSON.stringify(i.json)}`);
    }
    assert.deepEqual(await rowOf(arena.ref), before);
  });

  it("tournaments-v3 off for the viewer: every session route 404s; the public reads still answer", async () => {
    const S = (slug: string) => ({ params: { slug } });
    w.setTournamentsV3(false);
    try {
      const join = await w.call(w.routes.participants, "POST", `/api/tournaments/${arena.slug}/participants`, m[1]!, { body: {}, ...S(arena.slug) });
      assert.equal(join.res.status, 404, JSON.stringify(join.json));
      const leave = await w.call(w.routes.leave, "DELETE", `/api/tournaments/${arena.slug}/participants/me`, m[0]!, S(arena.slug));
      assert.equal(leave.res.status, 404);
      for (const [h, path] of [
        [w.routes.me, `/api/tournaments/${arena.slug}/me`],
        [w.routes.resultsMe, `/api/tournaments/${arena.slug}/results/me`],
        [w.routes.mine, "/api/me/tournaments"],
      ] as const) {
        const r = await w.call(h, "GET", path, m[0]!, S(arena.slug));
        assert.equal(r.res.status, 404, path);
      }
      for (const kind of ["start", "end"] as const) {
        const r = await w.call(w.routes[kind], "POST", `/api/tournaments/${arena.slug}/${kind}`, admin, { body: {}, ...S(arena.slug) });
        assert.equal(r.res.status, 404, kind);
      }
      assert.equal((await rowOf(arena.ref)).rows, 1, "nothing joined or left");
      const pub = await w.call(w.routes.get, "GET", `/api/tournaments/${arena.slug}`, null, S(arena.slug));
      assert.equal(pub.res.status, 200, "public reads are not per viewer (no session, CDN-cached)");
    } finally {
      w.setTournamentsV3(true);
    }
    const back = await w.call(w.routes.me, "GET", `/api/tournaments/${arena.slug}/me`, m[0]!, S(arena.slug));
    assert.equal(back.res.status, 200);
  });

  it("tournaments-v3 off in the environment (FLAGS_OVERRIDE, the flags-off project): every v3 route 404s, signed out too", async () => {
    const env = { FLAGS_OVERRIDE: "tournaments-v3:off" };
    const S = (slug: string) => ({ params: { slug }, env });
    // The invite-only arena's REAL code: with the flag on its preview answers 200, so the 404 below is the gate and
    // not an unknown code (verify-2 tests-quality 3: an unknown code 404s with the flag on too).
    const code = (await w.db.tournament.findUniqueOrThrow({ where: { slug: invite.slug }, select: { inviteCode: true } })).inviteCode!;
    const anon: [Handlers, string, Record<string, string>][] = [
      [w.routes.list, "/api/tournaments?tab=upcoming", {}],
      [w.routes.get, `/api/tournaments/${arena.slug}`, { slug: arena.slug }],
      [w.routes.participants, `/api/tournaments/${arena.slug}/participants`, { slug: arena.slug }],
      [w.routes.standings, `/api/tournaments/${arena.slug}/standings`, { slug: arena.slug }],
      [w.routes.results, `/api/tournaments/${arena.slug}/results`, { slug: arena.slug }],
      [w.routes.invite, `/api/tournament-invites/${code}`, { code }],
    ];
    for (const [h, path, params] of anon) {
      // Each row proves its gate: answered with the flag on, 404 with it off.
      const served = await w.call(h, "GET", path, null, { params, env: { FLAGS_OVERRIDE: "tournaments-v3:on" } });
      assert.notEqual(served.res.status, 404, `${path} with the flag on: ${JSON.stringify(served.json)}`);
      const r = await w.call(h, "GET", path, null, { params, env });
      assert.equal(r.res.status, 404, path);
      assert.equal(r.json.error.code, "not_found", path);
    }
    const join = await w.call(w.routes.participants, "POST", `/api/tournaments/${arena.slug}/participants`, m[1]!, { body: {}, ...S(arena.slug) });
    assert.equal(join.res.status, 404);
    const on = await w.call(w.routes.get, "GET", `/api/tournaments/${arena.slug}`, null, { params: { slug: arena.slug }, env: { FLAGS_OVERRIDE: "tournaments-v3:on" } });
    assert.equal(on.res.status, 200);
  });
});
