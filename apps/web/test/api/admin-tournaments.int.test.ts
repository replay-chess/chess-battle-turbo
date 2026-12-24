/**
 * The admin tournament routes on a real Postgres (phase-12 plan §7.3 ADM-8a…8f, §4.14, §7.8 reminder moves and skips,
 * §10.3 audit, §11.1 admin rows, §12.2 "Admin" and "Test hooks"; D-D reverification through P10's seam, never Clerk):
 *
 *   ADM-8a   every visibility and status, `meta.total` on page 1 only, the phase filter, the admin's tagged invite link
 *   ADM-8b   Idempotency-Key required; a replay answers the same body, another body under the key 422
 *            `idempotency_key_reused`; a start under 10 minutes, an unpublished position and a cap above
 *            TOURNAMENT_MAX_PLAYERS are `validation_failed` (400 in this codebase's codes.ts) with field messages; the rows (position snapshot, lobby and late-entry times,
 *            no auto-join), WS-7, purges, audit, `admin_action`
 *   ADM-8c/d If-Match (missing or stale → 412 precondition_failed); a moved start moves the lobby, the late entry and
 *            the reminder rows; a cap below the players → validation_failed; `rotateInviteCode` kills the old link; 409 once started
 *   ADM-8e   reverification when it has players (403 `reverification_required` until verified), reminders skipped,
 *            WS-7 removal; a second cancel 409 `already_ended`; no reverification for an empty arena
 *   ADM-8f   a new tournament from the source's snapshot, replayable under its key
 *   authz    anonymous 401, a member 403 (the DB role decides)
 *   TH-1/2   404 without the token or without ALLOW_TEST_HOOKS; TH-2 deletes the tournament with its games and reminders
 *
 * Only rows created here (users with no Clerk account, tournaments, one DRAFT position) are touched. Skipped unless
 * TEST_DATABASE_URL is set; loopback hosts only.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Chess } from "chess.js";
import {
  AdminTournamentDetail,
  AdminTournamentsData,
  CancelTournamentData,
  TournamentCreated,
  TournamentDuplicated,
} from "@repo/contracts/http/admin";
import { PairingsData } from "@repo/contracts/internal/tournaments";
import { E2E_TOKEN, TEST_URL, tournamentsWorld, type TournamentsWorld, type U } from "./tournaments-world";

const MIN = 60_000;

describe("P12 admin tournament routes (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: TournamentsWorld;
  let admin!: U;
  const m: U[] = [];
  let draftPositionId: bigint | null = null;
  let draftRef = "";

  before(async () => {
    w = await tournamentsWorld();
    admin = await w.user("admin");
    for (let i = 0; i < 4; i += 1) m.push(await w.user("member", `Entrant${i}`));
    // A DRAFT position of this test (a legal FEN reached by random moves, unique by construction of the run).
    const chess = new Chess();
    for (let i = 0; i < 14; i += 1) {
      const moves = chess.moves();
      chess.move(moves[Math.floor(Math.random() * moves.length)]!);
    }
    const p = await w.db.chessPosition.create({
      data: { fen: chess.fen(), sideToMove: chess.turn(), status: "DRAFT", isActive: false, title: `Draft ${w.run}` },
      select: { id: true, referenceId: true },
    });
    draftPositionId = p.id;
    draftRef = p.referenceId;
  });
  after(async () => {
    await w?.teardown().catch(() => undefined);
    if (draftPositionId !== null) {
      const { PrismaClient } = await import("@repo/db");
      const db = new PrismaClient({ datasourceUrl: TEST_URL });
      await db.chessPosition.delete({ where: { id: draftPositionId } }).catch(() => undefined);
      await db.$disconnect();
    }
  });

  const S = (slug: string) => ({ params: { slug } });
  const body = (over: Record<string, unknown> = {}, now = Date.now()) => ({
    name: `Admin Arena ${w.run}`,
    description: "Positions from the classics.",
    clock: "3+2",
    durationMinutes: 30,
    startsAt: new Date(now + 45 * MIN).toISOString(),
    maxParticipants: 16,
    positionRefs: w.positions.slice(0, 2),
    visibility: "public",
    ...over,
  });
  const create = (b: Record<string, unknown>, key: string | null = randomUUID(), who: U | null = admin) =>
    w.call(w.routes.admin, "POST", "/api/admin/tournaments", who, { body: b, headers: key ? { "idempotency-key": key } : {} });

  it("authz: anonymous 401, a member 403 on every admin tournament route", async () => {
    const { slug } = await w.createTournament(admin);
    const calls = [
      [w.routes.admin, "GET", "/api/admin/tournaments", {}],
      [w.routes.admin, "POST", "/api/admin/tournaments", { body: body(), headers: { "idempotency-key": randomUUID() } }],
      [w.routes.adminOne, "GET", `/api/admin/tournaments/${slug}`, S(slug)],
      [w.routes.adminOne, "PATCH", `/api/admin/tournaments/${slug}`, { body: { name: "X" }, headers: { "if-match": '"1"' }, ...S(slug) }],
      [w.routes.adminCancel, "POST", `/api/admin/tournaments/${slug}/cancel`, { body: { reason: "x" }, ...S(slug) }],
      [w.routes.adminDuplicate, "POST", `/api/admin/tournaments/${slug}/duplicate`, { body: { startsAt: body().startsAt }, headers: { "idempotency-key": randomUUID() }, ...S(slug) }],
    ] as const;
    for (const [h, method, path, init] of calls) {
      const anon = await w.call(h, method, path, null, init);
      assert.equal(anon.res.status, 401, `${method} ${path} anonymous`);
      const member = await w.call(h, method, path, m[0]!, init);
      assert.equal(member.res.status, 403, `${method} ${path} member`);
    }
    assert.equal((await w.tRow(slug)).status, "LOBBY", "nothing changed");
  });

  it("admin-v3 off: every admin tournament route answers 404 for the admin and writes nothing (plan §6.5)", async () => {
    const { slug } = await w.createTournament(admin);
    const before = await w.tRow(slug);
    const countOf = async () =>
      Number((await w.db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM tournaments WHERE name LIKE $1`, `%${w.run}%`))[0]!.n);
    const tournamentsBefore = await countOf();
    w.setAdminV3(false);
    try {
      const calls = [
        [w.routes.admin, "GET", "/api/admin/tournaments", {}],
        [w.routes.admin, "POST", "/api/admin/tournaments", { body: body(), headers: { "idempotency-key": randomUUID() } }],
        [w.routes.adminOne, "GET", `/api/admin/tournaments/${slug}`, S(slug)],
        [w.routes.adminOne, "PATCH", `/api/admin/tournaments/${slug}`, { body: { name: "X" }, headers: { "if-match": `"${before.version}"` }, ...S(slug) }],
        [w.routes.adminCancel, "POST", `/api/admin/tournaments/${slug}/cancel`, { body: { reason: "x" }, ...S(slug) }],
        [w.routes.adminDuplicate, "POST", `/api/admin/tournaments/${slug}/duplicate`, { body: { startsAt: body().startsAt }, headers: { "idempotency-key": randomUUID() }, ...S(slug) }],
      ] as const;
      for (const [h, method, path, init] of calls) {
        const r = await w.call(h, method, path, admin, init);
        assert.equal(r.res.status, 404, `${method} ${path} with admin-v3 off`);
        // The gate runs after the role check, so it never tells a member more than 403.
        const member = await w.call(h, method, path, m[0]!, init);
        assert.equal(member.res.status, 403, `${method} ${path} member with admin-v3 off`);
      }
    } finally {
      w.setAdminV3(true);
    }
    const afterRow = await w.tRow(slug);
    assert.equal(afterRow.status, "LOBBY", "nothing changed");
    assert.equal(afterRow.name, before.name, "the name is unchanged");
    assert.equal(await countOf(), tournamentsBefore, "no tournament was created or duplicated");
  });

  it("ADM-8b: creates with the snapshot rows and times, no auto-join; WS-7, purges, audit, admin_action; replay and reuse of the key", async () => {
    const now = Date.now();
    const b = body({ name: `Create ${w.run}`, visibility: "invite" }, now);
    const key = randomUUID();
    const r = await create(b, key);
    assert.equal(r.res.status, 201, JSON.stringify(r.json));
    const data = TournamentCreated.parse(r.json.data);
    w.tournaments.push(data.slug);
    assert.match(data.slug, /^create-[a-z0-9-]+$/);
    assert.equal(data.url, `https://replay.example.test/t/${data.slug}`);
    assert.match(data.inviteUrl, /^https:\/\/replay\.example\.test\/join-tournament\/[0-9A-Z]{8}\?i=/);
    await w.runAfter(r.recorded);

    const t = await w.tRow(data.slug);
    const startsAt = Date.parse(b.startsAt);
    assert.equal(new Date(t.scheduledStartAt).getTime(), startsAt);
    assert.equal(new Date(t.lobbyOpensAt).getTime(), startsAt - 60 * MIN);
    assert.equal(new Date(t.lateJoinUntil).getTime(), startsAt + 20 * MIN, "start + 30 min − 10 min");
    assert.deepEqual([t.status, t.visibility, t.participantCount, t.initialTimeSeconds, t.incrementSeconds], ["LOBBY", "INVITE", 0, 180, 2]);
    assert.equal(String(t.createdByUserId), String(admin.id));
    const positions = await w.db.$queryRawUnsafe<{ order: number; fen: string; label: string; ref: string }[]>(
      `SELECT tp."order", tp.fen, tp.label, cp."referenceId" AS ref FROM tournament_positions tp JOIN chess_positions cp ON cp.id = tp."chessPositionId"
        WHERE tp."tournamentId" = $1 ORDER BY tp."order"`,
      t.id,
    );
    assert.deepEqual(positions.map((p) => [p.order, p.ref]), [[0, w.positions[0]], [1, w.positions[1]]]);
    assert.ok(positions.every((p) => p.label.length > 0 && p.fen.split(" ").length === 6), "the FEN and label are snapshotted");
    const pushed = w.rec.pushes.find((p) => (p.body.items as { slug: string }[] | undefined)?.some((i) => i.slug === data.slug));
    assert.ok(pushed, "WS-7 armed the socket");
    assert.ok(w.rec.purges.includes("tournaments:list") && w.rec.purges.includes("tournaments:schedule"));
    const audit = await w.db.$queryRawUnsafe<{ actorKind: string; meta: Record<string, unknown> }[]>(
      `SELECT "actorKind"::text AS "actorKind", meta FROM audit_logs WHERE action = 'tournament.created' AND "targetId" = $1`,
      data.slug,
    );
    assert.equal(audit[0]?.actorKind, "ADMIN");
    assert.ok(!JSON.stringify(audit[0]!.meta).includes("@"), "no email in audit meta");
    assert.ok(w.rec.events.some((e) => e.event === "admin_action" && e.props.action === "tournament.created" && e.who === admin.ref));

    const replay = await create(b, key);
    assert.equal(replay.res.status, 201);
    assert.deepEqual(replay.json.data, r.json.data, "the same key replays the stored body");
    assert.equal(replay.res.headers.get("idempotent-replayed"), "true");
    const reused = await create({ ...b, name: `Other ${w.run}` }, key);
    assert.equal(reused.res.status, 422);
    assert.equal(reused.json.error.code, "idempotency_key_reused");
    const noKey = await create(b, null);
    assert.equal(noKey.res.status, 400);
    const count = await w.db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM tournaments WHERE name = $1`, b.name);
    assert.equal(count[0]!.n, 1, "one tournament for the key");
  });

  it("ADM-8b validation: start under 10 minutes, an unpublished position, a cap above TOURNAMENT_MAX_PLAYERS → validation_failed with field messages", async () => {
    const now = Date.now();
    const soon = await create(body({ startsAt: new Date(now + 5 * MIN).toISOString() }, now));
    assert.equal(soon.res.status, 400);
    assert.equal(soon.json.error.code, "validation_failed");
    assert.ok(soon.json.error.fields.startsAt, JSON.stringify(soon.json));
    const draft = await create(body({ positionRefs: [w.positions[0], draftRef] }));
    assert.equal(draft.res.status, 400);
    assert.ok(draft.json.error.fields.positionRefs);
    const cap = await create(body({ maxParticipants: 65 }));
    assert.equal(cap.res.status, 400);
    assert.match(String(cap.json.error.fields.maxParticipants), /64/, "the copy names today's cap");
    const unknownHost = await create(body({ hostRef: "cnosuchuser000000000000000" }));
    assert.equal(unknownHost.res.status, 400);
  });

  it("ADM-8a/8c: the list (every visibility and status, total on page 1, the phase filter) and the detail with its version", async () => {
    const pub = await w.createTournament(admin, { startsAt: new Date(Date.now() + 3 * 60 * MIN).toISOString() });
    const inv = await w.createTournament(admin, { visibility: "invite" });
    const live = await w.createTournament(admin);
    await w.join(live.slug, m[0]!);
    await w.join(live.slug, m[1]!);
    const s = await w.call(w.routes.start, "POST", `/api/tournaments/${live.slug}/start`, admin, { body: {}, ...S(live.slug) });
    assert.equal(s.res.status, 200);

    const page1 = await w.call(w.routes.admin, "GET", "/api/admin/tournaments?limit=50", admin);
    assert.equal(page1.res.status, 200, JSON.stringify(page1.json));
    const rows = AdminTournamentsData.parse(page1.json.data);
    assert.equal(typeof page1.json.meta.total, "number", "total on page 1");
    const bySlug = new Map(rows.map((r) => [r.slug, r]));
    assert.equal(bySlug.get(inv.slug)?.visibility, "invite", "invite-only tournaments are listed for admins");
    assert.equal(bySlug.get(live.slug)?.phase, "live");
    assert.equal(bySlug.get(pub.slug)?.phase, "scheduled", "the lobby opens an hour before the start");
    assert.equal(bySlug.get(inv.slug)?.phase, "lobby");
    assert.match(bySlug.get(pub.slug)!.inviteUrl, /join-tournament\/[0-9A-Z]{8}\?i=/);
    if (page1.json.meta.nextCursor) {
      const page2 = await w.call(w.routes.admin, "GET", `/api/admin/tournaments?limit=50&cursor=${page1.json.meta.nextCursor}`, admin);
      assert.equal(page2.json.meta.total, undefined, "no total on later pages");
    }
    const liveOnly = await w.call(w.routes.admin, "GET", "/api/admin/tournaments?status=live&limit=50", admin);
    const liveRows = AdminTournamentsData.parse(liveOnly.json.data);
    assert.ok(liveRows.every((r) => r.phase === "live") && liveRows.some((r) => r.slug === live.slug));

    const one = await w.call(w.routes.adminOne, "GET", `/api/admin/tournaments/${pub.slug}`, admin, S(pub.slug));
    const detail = AdminTournamentDetail.parse(one.json.data);
    assert.equal(detail.version, new Date((await w.tRow(pub.slug)).updatedAt).getTime());
    assert.deepEqual(detail.positions.map((p) => p.ref), w.positions.slice(0, 2));
    const missing = await w.call(w.routes.adminOne, "GET", `/api/admin/tournaments/no-such-arena-000`, admin, S("no-such-arena-000"));
    assert.equal(missing.res.status, 404);
  });

  it("ADM-8d: If-Match required and current; a moved start moves lobby, late entry and reminders; cap below players validation_failed; rotate the code; 409 once started", async () => {
    const created = await w.createTournament(admin, { visibility: "invite" });
    const slug = created.slug;
    const code = new URL(created.inviteUrl).pathname.split("/").pop()!;
    const j = await w.join(slug, m[0]!, { body: { inviteCode: code } });
    assert.equal(j.res.status, 201);
    await w.join(slug, m[1]!, { body: { inviteCode: code } });
    const detail = AdminTournamentDetail.parse((await w.call(w.routes.adminOne, "GET", `/api/admin/tournaments/${slug}`, admin, S(slug))).json.data);
    const patch = (b: Record<string, unknown>, ifMatch: string | null) =>
      w.call(w.routes.adminOne, "PATCH", `/api/admin/tournaments/${slug}`, admin, { body: b, headers: ifMatch ? { "if-match": ifMatch } : {}, ...S(slug) });

    const none = await patch({ name: "Renamed" }, null);
    assert.equal(none.res.status, 412);
    assert.equal(none.json.error.code, "precondition_failed");
    const stale = await patch({ name: "Renamed" }, `"${detail.version - 1}"`);
    assert.equal(stale.res.status, 412);

    const newStart = Date.parse(detail.startsAt) + 30 * MIN;
    const ok = await patch({ name: `Renamed ${w.run}`, startsAt: new Date(newStart).toISOString() }, `"${detail.version}"`);
    assert.equal(ok.res.status, 200, JSON.stringify(ok.json));
    const after1 = AdminTournamentDetail.parse(ok.json.data);
    assert.equal(after1.name, `Renamed ${w.run}`);
    assert.equal(after1.slug, slug, "the slug never changes");
    assert.ok(after1.version > detail.version);
    await w.runAfter(ok.recorded);
    const t = await w.tRow(slug);
    assert.equal(new Date(t.scheduledStartAt).getTime(), newStart);
    assert.equal(new Date(t.lobbyOpensAt).getTime(), newStart - 60 * MIN);
    assert.equal(new Date(t.lateJoinUntil).getTime(), newStart + 50 * MIN);
    const notes = await w.db.$queryRawUnsafe<{ runAt: Date }[]>(`SELECT "runAt" FROM notifications WHERE "dedupeKey" LIKE $1`, `tstart:${t.referenceId}:%`);
    assert.equal(notes.length, 2);
    assert.ok(notes.every((n) => n.runAt.getTime() === newStart - 5 * MIN), "both reminders moved with the start");
    assert.ok(
      (await w.db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM jobs WHERE kind = 'NOTIFY_DISPATCH' AND payload ->> 'minute' = $1`, new Date(newStart - 5 * MIN).toISOString().slice(0, 16))).length === 1,
      "a drain row for the moved minute",
    );
    assert.ok(w.rec.pushes.some((p) => (p.body.items as { slug: string; startsAt: string }[] | undefined)?.some((i) => i.slug === slug && Date.parse(i.startsAt) === newStart)));
    const audit = await w.db.$queryRawUnsafe<{ meta: { fields: string[] } }[]>(`SELECT meta FROM audit_logs WHERE action = 'tournament.updated' AND "targetId" = $1`, slug);
    assert.deepEqual(audit[0]!.meta.fields.sort(), ["name", "startsAt"], "field names only");

    await w.join(slug, m[2]!, { body: { inviteCode: code } });
    const versionNow = async () => AdminTournamentDetail.parse((await w.call(w.routes.adminOne, "GET", `/api/admin/tournaments/${slug}`, admin, S(slug))).json.data).version;
    const afterJoin = await versionNow();
    assert.ok(afterJoin > after1.version, "a join changes the version, so an edit form opened before it is stale");
    const below = await patch({ maxParticipants: 2 }, `"${afterJoin}"`);
    assert.equal(below.res.status, 400, "a cap below the 3 players who joined");
    assert.equal(below.json.error.code, "validation_failed");
    assert.ok(below.json.error.fields.maxParticipants);
    const v3 = afterJoin;

    const rotated = await patch({ rotateInviteCode: true }, `"${v3}"`);
    assert.equal(rotated.res.status, 200, JSON.stringify(rotated.json));
    const newCode = new URL(AdminTournamentDetail.parse(rotated.json.data).inviteUrl).pathname.split("/").pop()!;
    assert.notEqual(newCode, code);
    const oldLink = await w.join(slug, m[3]!, { body: { inviteCode: code } });
    // fix-r17 F3: a stale code answers as an unknown slug (404), not 403 invite_required.
    assert.equal(oldLink.res.status, 404, "every shared link stops working");
    assert.equal(oldLink.json.error.code, "not_found");

    const v4 = AdminTournamentDetail.parse(rotated.json.data).version;
    const s = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...S(slug) });
    assert.equal(s.res.status, 200);
    const late = await patch({ name: "Too late" }, `"${(await w.call(w.routes.adminOne, "GET", `/api/admin/tournaments/${slug}`, admin, S(slug))).json.data.version}"`);
    assert.equal(late.res.status, 409);
    assert.equal(late.json.error.details.reason, "already_started");
    assert.ok(v4 > v3);
  });

  it("ADM-8d: a public arena made invite-only gets a new code; the public-era link no longer admits (verify-1-cycle-2 security 3)", async () => {
    const created = await w.createTournament(admin, { visibility: "public" });
    const slug = created.slug;
    const oldCode = new URL(created.inviteUrl).pathname.split("/").pop()!;
    const joiner = await w.user("member", "PublicEra");
    assert.equal((await w.join(slug, joiner)).res.status, 201);
    // The participant's lobby (TOU-7) shows a share link carrying the public-era code.
    const me = await w.call(w.routes.me, "GET", `/api/tournaments/${slug}/me`, joiner, S(slug));
    assert.equal(me.res.status, 200, JSON.stringify(me.json));
    assert.ok(String(me.json.data.inviteUrl ?? "").includes(oldCode), "the participant's share link carries the code");
    const version = AdminTournamentDetail.parse((await w.call(w.routes.adminOne, "GET", `/api/admin/tournaments/${slug}`, admin, S(slug))).json.data).version;
    const res = await w.call(w.routes.adminOne, "PATCH", `/api/admin/tournaments/${slug}`, admin, { body: { visibility: "invite" }, headers: { "if-match": `"${version}"` }, ...S(slug) });
    assert.equal(res.res.status, 200, JSON.stringify(res.json));
    const after = AdminTournamentDetail.parse(res.json.data);
    const newCode = new URL(after.inviteUrl).pathname.split("/").pop()!;
    assert.equal(after.visibility, "invite");
    assert.notEqual(newCode, oldCode, "the code rotated with the visibility");
    const outsider = await w.user("member", "SawTheLink");
    const old = await w.join(slug, outsider, { body: { inviteCode: oldCode } });
    assert.equal(old.res.status, 404, JSON.stringify(old.json)); // fix-r17 F3: as an unknown slug
    assert.equal(old.json.error.code, "not_found");
    assert.equal((await w.join(slug, outsider, { body: { inviteCode: newCode } })).res.status, 201, "the new link admits");
    // A save that leaves the visibility as it is keeps the code (an edit never revokes links by surprise).
    const v2 = AdminTournamentDetail.parse((await w.call(w.routes.adminOne, "GET", `/api/admin/tournaments/${slug}`, admin, S(slug))).json.data).version;
    const same = await w.call(w.routes.adminOne, "PATCH", `/api/admin/tournaments/${slug}`, admin, { body: { visibility: "invite", name: `Kept ${w.run}` }, headers: { "if-match": `"${v2}"` }, ...S(slug) });
    assert.equal(same.res.status, 200, JSON.stringify(same.json));
    assert.equal(new URL(AdminTournamentDetail.parse(same.json.data).inviteUrl).pathname.split("/").pop(), newCode);
  });

  it("ADM-8e: reverification when it has players; reminders skipped; WS-7 removal; a second cancel 409; an empty arena needs no reverification", async () => {
    const { slug } = await w.createTournament(admin);
    await w.join(slug, m[0]!);
    const before = w.rec.reverifications;
    w.setReverified(false);
    const refused = await w.call(w.routes.adminCancel, "POST", `/api/admin/tournaments/${slug}/cancel`, admin, { body: { reason: "Venue double-booked" }, ...S(slug) });
    assert.equal(refused.res.status, 403);
    assert.equal(refused.json.error.code, "reverification_required");
    // fix-r17 F1: the message names this action (every step-up said "Confirm it's you to delete your account.").
    assert.equal(refused.json.error.message, "Confirm it's you to cancel this tournament.");
    assert.equal((await w.tRow(slug)).status, "LOBBY");
    w.setReverified(true);
    const ok = await w.call(w.routes.adminCancel, "POST", `/api/admin/tournaments/${slug}/cancel`, admin, { body: { reason: "Venue double-booked" }, ...S(slug) });
    assert.equal(ok.res.status, 200, JSON.stringify(ok.json));
    assert.deepEqual(CancelTournamentData.parse(ok.json.data), { phase: "cancelled" });
    assert.equal(w.rec.reverifications - before, 2);
    await w.runAfter(ok.recorded);
    const t = await w.tRow(slug);
    assert.deepEqual([t.status, t.cancelledReason], ["CANCELLED", "Venue double-booked"]);
    const note = await w.db.$queryRawUnsafe<{ p: string }[]>(`SELECT "pushStatus"::text AS p FROM notifications WHERE "dedupeKey" = $1`, `tstart:${t.referenceId}:${m[0]!.ref}`);
    assert.equal(note[0]?.p, "SKIPPED");
    assert.ok(w.rec.pushes.some((p) => (p.body.removed as { slug: string; reason: string }[] | undefined)?.some((x) => x.slug === slug && x.reason === "cancelled")));
    assert.ok(w.rec.events.some((e) => e.event === "tournament_cancelled" && e.props.slug === slug && e.props.reason === "admin"));
    const again = await w.call(w.routes.adminCancel, "POST", `/api/admin/tournaments/${slug}/cancel`, admin, { body: { reason: "Again" }, ...S(slug) });
    assert.equal(again.res.status, 409);
    assert.equal(again.json.error.details.reason, "already_ended");

    const empty = await w.createTournament(admin);
    const n = w.rec.reverifications;
    const quiet = await w.call(w.routes.adminCancel, "POST", `/api/admin/tournaments/${empty.slug}/cancel`, admin, { body: { reason: "No longer needed" }, ...S(empty.slug) });
    assert.equal(quiet.res.status, 200);
    assert.equal(w.rec.reverifications, n, "no players, no reverification");
  });

  it("ADM-8f: duplicates from the snapshot with a new start; replays under its key; a start too soon is validation_failed", async () => {
    const src = await w.createTournament(admin, { visibility: "invite", maxParticipants: 12 });
    const startsAt = new Date(Date.now() + 3 * 24 * 60 * MIN).toISOString();
    const key = randomUUID();
    const dup = () =>
      w.call(w.routes.adminDuplicate, "POST", `/api/admin/tournaments/${src.slug}/duplicate`, admin, { body: { startsAt }, headers: { "idempotency-key": key }, ...S(src.slug) });
    const r = await dup();
    assert.equal(r.res.status, 201, JSON.stringify(r.json));
    const data = TournamentDuplicated.parse(r.json.data);
    w.tournaments.push(data.slug);
    assert.notEqual(data.slug, src.slug);
    await w.runAfter(r.recorded);
    const [a, b] = [await w.tRow(src.slug), await w.tRow(data.slug)];
    assert.deepEqual([b.name, b.visibility, b.maxParticipants, b.durationMinutes, b.status], [a.name, a.visibility, 12, a.durationMinutes, "LOBBY"]);
    assert.notEqual(b.inviteCode, a.inviteCode, "a new invite code");
    assert.equal(new Date(b.scheduledStartAt).toISOString(), startsAt);
    const fens = async (id: bigint) =>
      (await w.db.$queryRawUnsafe<{ fen: string }[]>(`SELECT fen FROM tournament_positions WHERE "tournamentId" = $1 ORDER BY "order"`, id)).map((x) => x.fen);
    assert.deepEqual(await fens(b.id), await fens(a.id));
    const replay = await dup();
    assert.deepEqual(replay.json.data, r.json.data);
    const soon = await w.call(w.routes.adminDuplicate, "POST", `/api/admin/tournaments/${src.slug}/duplicate`, admin, {
      body: { startsAt: new Date(Date.now() + 2 * MIN).toISOString() },
      headers: { "idempotency-key": randomUUID() },
      ...S(src.slug),
    });
    assert.equal(soon.res.status, 400);
    assert.ok(soon.json.error.fields.startsAt);
  });

  it("TH-1/TH-2: 404 without the token or ALLOW_TEST_HOOKS; TH-1 shifts the times; TH-2 deletes the tournament, its games and reminders", async () => {
    const arena = await w.createTournament(admin);
    const slug = arena.slug;
    await w.join(slug, m[0]!);
    await w.join(slug, m[1]!);
    const th1 = (headers: Record<string, string>, b: Record<string, number>) =>
      w.call(w.routes.thTime, "POST", `/api/test/tournaments/${slug}/time`, null, { body: b, headers, params: { slug } });
    const th2 = (headers: Record<string, string>) => w.call(w.routes.thDelete, "DELETE", `/api/test/tournaments/${slug}`, null, { headers, params: { slug } });

    assert.equal((await th1({}, { startsInSec: 120 })).res.status, 404, "no token");
    assert.equal((await th1({ "x-e2e-token": "wrong" }, { startsInSec: 120 })).res.status, 404, "a wrong token");
    assert.equal((await th2({})).res.status, 404);
    process.env.ALLOW_TEST_HOOKS = "0";
    try {
      assert.equal((await th1({ "x-e2e-token": E2E_TOKEN }, { startsInSec: 120 })).res.status, 404, "hooks off");
      assert.equal((await th2({ "x-e2e-token": E2E_TOKEN })).res.status, 404);
    } finally {
      process.env.ALLOW_TEST_HOOKS = "1";
    }

    const t0 = Date.now();
    const shifted = await th1({ "x-e2e-token": E2E_TOKEN }, { startsInSec: 120 });
    assert.equal(shifted.res.status, 200, JSON.stringify(shifted.json));
    const t = await w.tRow(slug);
    const startsAt = new Date(t.scheduledStartAt).getTime();
    assert.ok(Math.abs(startsAt - (t0 + 120_000)) < 5_000, "starts in two minutes");
    assert.equal(new Date(t.lobbyOpensAt).getTime(), startsAt - 60 * MIN);
    const notes = await w.db.$queryRawUnsafe<{ runAt: Date }[]>(`SELECT "runAt" FROM notifications WHERE "dedupeKey" LIKE $1`, `tstart:${t.referenceId}:%`);
    assert.ok(notes.length === 2 && notes.every((n) => Math.abs(n.runAt.getTime() - t0) < 5_000), "a start under 5 minutes away makes the reminders due now");
    assert.ok(w.rec.pushes.some((p) => (p.body.items as { slug: string }[] | undefined)?.some((i) => i.slug === slug)), "WS-7 re-armed the socket");

    // A live game in it, so TH-2 has games to delete.
    const st = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...S(slug) });
    assert.equal(st.res.status, 200);
    const pr = await w.signed(w.routes.pairings, "POST", `/api/internal/tournaments/${slug}/pairings`, {
      v: 1,
      pairs: [{ whiteRef: m[0]!.ref, blackRef: m[1]!.ref, clientPairId: `th-${w.run}-1` }],
    }, { params: { slug } });
    assert.ok(PairingsData.parse(pr.json.data).results[0]!.ok);
    const del = await th2({ "x-e2e-token": E2E_TOKEN });
    assert.equal(del.res.status, 200, JSON.stringify(del.json));
    assert.equal(del.json.data.games, 1);
    const left = await w.db.$queryRawUnsafe<{ t: number; g: number; n: number }[]>(
      `SELECT (SELECT count(*)::int FROM tournaments WHERE slug = $1) AS t,
              (SELECT count(*)::int FROM games WHERE "tournamentId" = $2) AS g,
              (SELECT count(*)::int FROM notifications WHERE "dedupeKey" LIKE $3) AS n`,
      slug,
      t.id,
      `tstart:${t.referenceId}:%`,
    );
    assert.deepEqual(left[0], { t: 0, g: 0, n: 0 });
    assert.equal((await th2({ "x-e2e-token": E2E_TOKEN })).res.status, 404, "deleting twice is 404");
  });
});
