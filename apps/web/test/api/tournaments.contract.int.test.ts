/**
 * The player tournament routes on a real Postgres (phase-12 plan §12.2 "Join", "Leave", "Start / end", "Reads",
 * "Envelope"; §9.2 statement budgets; §11.1 rows of TOU-*). Tournaments are created by ADM-8b, joined through TOU-4a,
 * started by the host route, paired by INT-10 and their games finished by P2's real finish statement after legal moves
 * (tests/api/tournaments-world.ts). Responses are validated against the contracts (ROUTE_VALIDATE_RESPONSES=1, strict
 * serialisation, the GET-purity check). Skipped unless TEST_DATABASE_URL is set; loopback hosts only.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  InviteData,
  JoinData,
  ListTournamentsData,
  MyResults,
  MyTournamentState,
  MyTournamentsData,
  ParticipantsData,
  StandingsData,
  TournamentSnapshot,
} from "@repo/contracts/http/tournaments";
import { TOURNAMENTS_LIST_TAG, tournamentStandingsTag, tournamentTag } from "@repo/contracts/http/tournaments.plain";
import { ROOM } from "@repo/contracts/socket/rooms";
import { hasForbiddenKey } from "@repo/domain/tournaments/dto";
import { routeStatements } from "../helpers/query-counter";
import { TEST_URL, tournamentsWorld, type TournamentsWorld, type U } from "./tournaments-world";

const MIN = 60_000;

describe("P12 tournament routes (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: TournamentsWorld;
  let admin!: U;
  const m: U[] = [];
  let lapsed!: U;
  let none!: U;

  before(async () => {
    w = await tournamentsWorld();
    admin = await w.user("admin");
    for (let i = 0; i < 6; i += 1) m.push(await w.user("member", `Member${i}`));
    lapsed = await w.user("lapsed");
    none = await w.user("none");
  });
  after(async () => {
    await w?.teardown();
  });

  const P = (slug: string) => ({ params: { slug } });

  it("join (lobby): 201 with my state, the seed, one reminder row + its drain job, the room emit, purges, the event; again → 200", async () => {
    const { slug } = await w.createTournament(admin);
    const { setServerMetricRecorder } = await import("@/lib/p10/metrics.server");
    const metrics: { name: string; result: unknown }[] = [];
    const restore = setServerMetricRecorder((_k, name, _v, attrs) => metrics.push({ name, result: attrs.result }));
    const r = await w.join(slug, m[0]!);
    assert.equal(r.res.status, 201, JSON.stringify(r.json));
    const data = JoinData.parse(r.json.data);
    // §9.2: the pool ratings and P10's channel read before the transaction; in it the conditional count UPDATE, the
    // participant INSERT, P10's reminder row and its drain job; then the state the response carries (TOU-7's read).
    assert.equal(routeStatements(r.recorded), 7, "TOU-4a statements");
    assert.equal(data.me.participant, true);
    assert.equal(data.me.seed, 1);
    assert.equal(data.me.canLeave, true);
    assert.equal(data.lobbyUrl, `/t/${slug}`);
    assert.equal(data.me.accessCode, null, "native 10 B3: an open arena has no access code");
    assert.match(data.me.inviteUrl!, /^https:\/\/replay\.example\.test\/join-tournament\/[0-9A-Z]{8}\?i=/);
    const t = await w.tRow(slug);
    assert.equal(t.participantCount, 1);
    const notes = await w.db.$queryRawUnsafe<{ kind: string; runAt: Date; url: string }[]>(
      `SELECT kind::text AS kind, "runAt", url FROM notifications WHERE "dedupeKey" = $1`,
      `tstart:${t.referenceId}:${m[0]!.ref}`,
    );
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.kind, "TOURNAMENT_STARTING");
    assert.equal(notes[0]!.url, `/t/${slug}`);
    assert.equal(notes[0]!.runAt.getTime(), new Date(t.scheduledStartAt).getTime() - 5 * MIN);
    // One drain row per UTC minute (P10's `notify-drain:<minute>`): an earlier reminder of the same minute may own it.
    const drain = await w.db.$queryRawUnsafe<{ runAt: Date }[]>(
      `SELECT "runAt" FROM jobs WHERE kind = 'NOTIFY_DISPATCH' AND payload ->> 'minute' = $1 AND status = 'QUEUED'`,
      notes[0]!.runAt.toISOString().slice(0, 16),
    );
    assert.equal(drain.length, 1, "one NOTIFY_DISPATCH row for the reminder's minute");
    assert.ok(drain[0]!.runAt.getTime() <= notes[0]!.runAt.getTime(), "it runs no later than the reminder");
    const emit = w.rec.emits.find((e) => e.body.event === "tournament:player_joined" && (e.body.data as { slug: string }).slug === slug);
    assert.ok(emit, "player_joined was emitted to the room");
    assert.deepEqual(emit!.body.targets, [{ room: ROOM.tournament(slug) }]);
    assert.equal((emit!.body.data as { joinOrder: number }).joinOrder, 1);
    assert.ok(w.rec.purges.includes(tournamentTag(slug)) && w.rec.purges.includes(TOURNAMENTS_LIST_TAG));
    assert.ok(w.rec.events.some((e) => e.event === "tournament_joined" && e.props.slug === slug && e.who === m[0]!.ref));
    assert.ok(w.rec.kicks.length > 0, "the worker was told the reminder's runAt");

    const again = await w.join(slug, m[0]!);
    assert.equal(again.res.status, 200);
    assert.deepEqual(again.json.data, r.json.data);
    assert.equal((await w.tRow(slug)).participantCount, 1, "a repeated join undoes its own increments");
    assert.equal((await w.tRow(slug)).joinSeq, 1);
    // §10.2 `api.tournament.join{result}`: one count per answered join.
    restore();
    assert.deepEqual(metrics.filter((x) => x.name === "api.tournament.join").map((x) => x.result), ["joined", "already"]);
  });

  it("join paywall: a non-member gets 402 trial_available, a lapsed member 402 with their reason; anonymous 401", async () => {
    const { slug } = await w.createTournament(admin);
    const n = await w.join(slug, none);
    assert.equal(n.res.status, 402);
    assert.equal(n.json.error.code, "subscription_required");
    assert.equal(n.json.error.details.reason, "trial_available");
    const l = await w.join(slug, lapsed);
    assert.equal(l.res.status, 402);
    assert.ok(["trial_used", "expired"].includes(l.json.error.details.reason));
    const anon = await w.call(w.routes.participants, "POST", `/api/tournaments/${slug}/participants`, null, { body: {}, ...P(slug) });
    assert.equal(anon.res.status, 401);
    assert.equal((await w.tRow(slug)).participantCount, 0);
  });

  it("invite-only: 404 (as unknown) without the code, 201 with it (normalised); TOU-12 shows the inviter only for a valid tag", async () => {
    const { slug, inviteUrl } = await w.createTournament(admin, { visibility: "invite" });
    const code = new URL(inviteUrl).pathname.split("/").pop()!;
    const tag = new URL(inviteUrl).searchParams.get("i")!;
    // fix-r17 F3: no code or a wrong one answers as an unknown slug (404), not 403 invite_required.
    const no = await w.join(slug, m[1]!);
    assert.equal(no.res.status, 404);
    assert.equal(no.json.error.code, "not_found");
    const wrong = await w.join(slug, m[1]!, { body: { inviteCode: "ZZZZZZZZ" } });
    assert.equal(wrong.res.status, 404);
    const pasted = `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`;
    const ok = await w.join(slug, m[1]!, { body: { inviteCode: pasted } });
    assert.equal(ok.res.status, 201, JSON.stringify(ok.json));

    // Native 10 B3: those who are in (or run) an invite-only arena get its code, which every public read of it needs.
    assert.equal(JoinData.parse(ok.json.data).me.accessCode, code);
    const host = await w.call(w.routes.me, "GET", `/api/tournaments/${slug}/me`, admin, P(slug));
    assert.equal(host.json.data.accessCode, code);
    const guest = await w.call(w.routes.me, "GET", `/api/tournaments/${slug}/me?c=${code}`, m[3]!, P(slug));
    assert.equal(guest.res.status, 200, JSON.stringify(guest.json));
    assert.equal(guest.json.data.accessCode, null, "a member who only holds the link is not told more");

    const inv = await w.call(w.routes.invite, "GET", `/api/tournament-invites/${code}?i=${encodeURIComponent(tag)}`, null, { params: { code } });
    assert.equal(inv.res.status, 200, JSON.stringify(inv.json));
    const data = InviteData.parse(inv.json.data);
    assert.equal(data.inviter?.ref, admin.ref);
    assert.equal(data.joinState, "open");
    assert.equal(hasForbiddenKey(inv.json), false);
    assert.ok(!JSON.stringify(inv.json).includes(code), "the code is never in a public payload");
    const bad = await w.call(w.routes.invite, "GET", `/api/tournament-invites/${code}?i=${tag.slice(0, -1)}X`, null, { params: { code } });
    assert.equal(bad.res.status, 200);
    assert.equal(bad.json.data.inviter, null);
    const unknown = await w.call(w.routes.invite, "GET", `/api/tournament-invites/22222222`, null, { params: { code: "22222222" } });
    assert.equal(unknown.res.status, 404);

    // fix-r16 item 1: the public reads of an invite-only arena answer only with its code (404 as an unknown slug
    // otherwise), so its name and player list never reach someone who just has the slug.
    for (const [h, path] of [
      [w.routes.get, `/api/tournaments/${slug}`],
      [w.routes.participants, `/api/tournaments/${slug}/participants`],
      [w.routes.standings, `/api/tournaments/${slug}/standings`],
    ] as const) {
      const hidden = await w.call(h, "GET", path, null, P(slug));
      assert.equal(hidden.res.status, 404, `${path} without the code`);
      assert.equal(hidden.json.error.code, "not_found");
      assert.ok(!JSON.stringify(hidden.json).includes("Member"), `${path}: no player data`);
      const wrongCode = await w.call(h, "GET", `${path}?c=ZZZZZZZZ`, null, P(slug));
      assert.equal(wrongCode.res.status, 404, `${path} with a wrong code`);
      const shown = await w.call(h, "GET", `${path}?c=${pasted}`, null, P(slug));
      assert.equal(shown.res.status, 200, `${path} with the code (as pasted): ${JSON.stringify(shown.json)}`);
    }

    const list = await w.call(w.routes.list, "GET", "/api/tournaments?tab=upcoming&limit=20", null);
    assert.ok(!ListTournamentsData.parse(list.json.data).items.some((c) => c.slug === slug), "invite-only is never listed");
    const mine = await w.call(w.routes.mine, "GET", "/api/me/tournaments", m[1]!);
    const item = MyTournamentsData.parse(mine.json.data).items.find((i) => i.slug === slug);
    assert.ok(item?.card, "an invite-only registration carries its card in TOU-13");
  });

  // fix-r17 F3 (tester re-check c5236adf N1: `/results/me` answered 200 for a real invite-only slug, 404 for a made-up
  // one). Every tournament route, read or write, must answer someone without access exactly as for an unknown slug.
  it("invite-only: every route answers a viewer without access exactly as for an unknown slug; access opens them", async () => {
    const { slug, inviteUrl } = await w.createTournament(admin, { visibility: "invite" });
    const code = new URL(inviteUrl).pathname.split("/").pop()!;
    assert.equal((await w.join(slug, m[2]!, { body: { inviteCode: code } })).res.status, 201);
    const ghost = `no-such-arena-${w.run}`;
    const routes = (s: string, q = "") =>
      [
        ["GET snapshot", w.routes.get, "GET", `/api/tournaments/${s}${q}`, undefined],
        ["GET participants", w.routes.participants, "GET", `/api/tournaments/${s}/participants${q}`, undefined],
        ["GET standings", w.routes.standings, "GET", `/api/tournaments/${s}/standings${q}`, undefined],
        ["GET results", w.routes.results, "GET", `/api/tournaments/${s}/results${q}`, undefined],
        ["GET me", w.routes.me, "GET", `/api/tournaments/${s}/me${q}`, undefined],
        ["GET results/me", w.routes.resultsMe, "GET", `/api/tournaments/${s}/results/me${q}`, undefined],
        ["POST join", w.routes.participants, "POST", `/api/tournaments/${s}/participants`, {}],
        ["POST join (wrong code)", w.routes.participants, "POST", `/api/tournaments/${s}/participants`, { inviteCode: "ZZZZZZZZ" }],
        ["DELETE leave", w.routes.leave, "DELETE", `/api/tournaments/${s}/participants/me${q}`, undefined],
        ["POST start", w.routes.start, "POST", `/api/tournaments/${s}/start${q}`, {}],
        ["POST end", w.routes.end, "POST", `/api/tournaments/${s}/end${q}`, {}],
      ] as const;
    const answer = async (who: (typeof m)[number] | null, s: string, q = "") => {
      const out: Record<string, string> = {};
      for (const [label, h, method, path, body] of routes(s, q)) {
        const r = await w.call(h, method, path, who, { params: { slug: s }, ...(body === undefined ? {} : { body }) });
        out[label] = `${r.res.status} ${(r.json as { error?: { code?: string } } | null)?.error?.code ?? ""}`.trim();
      }
      return out;
    };
    for (const [who, label] of [[null, "signed out"], [m[3]!, "member without the code"]] as const) {
      const real = await answer(who, slug);
      const unknown = await answer(who, ghost);
      assert.deepEqual(real, unknown, `${label}: the invite-only arena reads exactly as an unknown slug`);
      assert.ok(Object.values(real).every((v) => /^(401|404)/.test(v)), `${label}: ${JSON.stringify(real)}`);
    }
    // Access opens the reads: the code (as pasted), a participant, the host (admin).
    const withCode = await answer(m[3]!, slug, `?c=${code.toLowerCase()}`);
    for (const k of ["GET snapshot", "GET participants", "GET standings", "GET me", "GET results/me"]) {
      assert.ok(!withCode[k]!.startsWith("404"), `with the code, ${k}: ${withCode[k]}`);
    }
    const asParticipant = await answer(m[2]!, slug);
    for (const k of ["GET me", "GET results/me"]) assert.ok(asParticipant[k]!.startsWith("200"), `participant ${k}: ${asParticipant[k]}`);
    const asAdmin = await w.call(w.routes.me, "GET", `/api/tournaments/${slug}/me`, admin, P(slug));
    assert.equal(asAdmin.res.status, 200);
  });

  it("leave: 204 in the lobby (count down, unsent reminder removed, player_left), 204 again; 409 once started", async () => {
    const { slug } = await w.createTournament(admin);
    await w.join(slug, m[0]!);
    await w.join(slug, m[1]!);
    const t = await w.tRow(slug);
    const r = await w.call(w.routes.leave, "DELETE", `/api/tournaments/${slug}/participants/me`, m[1]!, P(slug));
    assert.equal(r.res.status, 204);
    await w.runAfter(r.recorded);
    assert.equal((await w.tRow(slug)).participantCount, 1);
    assert.equal((await w.tRow(slug)).joinSeq, 2, "the join counter is not decremented");
    const note = await w.db.$queryRawUnsafe<{ pushStatus: string; emailStatus: string }[]>(
      `SELECT "pushStatus"::text AS "pushStatus", "emailStatus"::text AS "emailStatus" FROM notifications WHERE "dedupeKey" = $1`,
      `tstart:${t.referenceId}:${m[1]!.ref}`,
    );
    assert.deepEqual(note, [], "the unsent reminder is removed, so a rejoin can plan a new one");
    assert.ok(w.rec.emits.some((e) => e.body.event === "tournament:player_left" && (e.body.data as { playerRef: string }).playerRef === m[1]!.ref));
    const again = await w.call(w.routes.leave, "DELETE", `/api/tournaments/${slug}/participants/me`, m[1]!, P(slug));
    assert.equal(again.res.status, 204);

    // join → leave → join (verify-1 correctness finding 3): the rejoin plans the T−5 reminder again.
    const rejoin = await w.join(slug, m[1]!);
    assert.equal(rejoin.res.status, 201, JSON.stringify(rejoin.json));
    const renote = await w.db.$queryRawUnsafe<{ pushStatus: string; emailStatus: string; sent: boolean }[]>(
      `SELECT "pushStatus"::text AS "pushStatus", "emailStatus"::text AS "emailStatus", "sentAt" IS NOT NULL AS sent FROM notifications WHERE "dedupeKey" = $1`,
      `tstart:${t.referenceId}:${m[1]!.ref}`,
    );
    assert.equal(renote.length, 1, "the rejoin wrote a new reminder row");
    assert.ok(renote[0]!.pushStatus !== "SKIPPED" || renote[0]!.emailStatus !== "SKIPPED", JSON.stringify(renote[0]));
    assert.equal(renote[0]!.sent, false);
    assert.equal((await w.tRow(slug)).joinSeq, 3, "the rejoin takes the next join order");
    const back = await w.call(w.routes.leave, "DELETE", `/api/tournaments/${slug}/participants/me`, m[1]!, P(slug));
    assert.equal(back.res.status, 204);

    // A reminder already SENT stays on leave (verify-2 tests-quality 4): a leave → rejoin inside the last 5 minutes must
    // not free its dedupe key for a second reminder.
    const key0 = `tstart:${t.referenceId}:${m[0]!.ref}`;
    const sentAt = await w.db.$executeRawUnsafe(`UPDATE notifications SET "sentAt" = now() WHERE "dedupeKey" = $1`, key0);
    assert.equal(sentAt, 1, "member 0 has its reminder row");
    const leave0 = await w.call(w.routes.leave, "DELETE", `/api/tournaments/${slug}/participants/me`, m[0]!, P(slug));
    assert.equal(leave0.res.status, 204);
    const kept = await w.db.$queryRawUnsafe<{ sent: boolean }[]>(`SELECT "sentAt" IS NOT NULL AS sent FROM notifications WHERE "dedupeKey" = $1`, key0);
    assert.deepEqual(kept, [{ sent: true }], "the sent reminder is kept on leave");
    const rejoin0 = await w.join(slug, m[0]!);
    assert.equal(rejoin0.res.status, 201, JSON.stringify(rejoin0.json));
    const after0 = await w.db.$queryRawUnsafe<{ sent: boolean }[]>(`SELECT "sentAt" IS NOT NULL AS sent FROM notifications WHERE "dedupeKey" = $1`, key0);
    assert.deepEqual(after0, [{ sent: true }], "no second reminder after the rejoin");

    await w.join(slug, m[2]!);
    const started = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...P(slug) });
    assert.equal(started.res.status, 200, JSON.stringify(started.json));
    const late = await w.call(w.routes.leave, "DELETE", `/api/tournaments/${slug}/participants/me`, m[0]!, P(slug));
    assert.equal(late.res.status, 409);
    assert.equal(late.json.error.details.reason, "already_started");
  });

  it("start: not the host → 403 not_host; one player → 409 not_enough_players; the host starts early (reminders skipped); twice → 409", async () => {
    const host = m[3]!;
    const { slug } = await w.createTournament(admin, { hostRef: host.ref });
    await w.join(slug, m[0]!);
    const one = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, host, { body: {}, ...P(slug) });
    assert.equal(one.res.status, 409);
    assert.equal(one.json.error.details.reason, "not_enough_players");
    await w.join(slug, m[1]!);
    const stranger = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, m[2]!, { body: {}, ...P(slug) });
    assert.equal(stranger.res.status, 403);
    assert.equal(stranger.json.error.details.reason, "not_host");
    const now = Date.now();
    const ok = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, host, { body: {}, ...P(slug), now });
    assert.equal(ok.res.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.data.phase, "live");
    assert.equal(Date.parse(ok.json.data.endsAt) - Date.parse(ok.json.data.startedAt), 60 * MIN);
    assert.equal(Date.parse(ok.json.data.endsAt) - Date.parse(ok.json.data.lateJoinUntil), 10 * MIN);
    await w.runAfter(ok.recorded);
    const t = await w.tRow(slug);
    const skipped = await w.db.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM notifications WHERE "dedupeKey" LIKE $1 AND "pushStatus" = 'SKIPPED' AND "emailStatus" = 'SKIPPED'`,
      `tstart:${t.referenceId}:%`,
    );
    assert.equal(skipped[0]!.n, 2, "a start 30 minutes early skips both reminders");
    assert.ok(w.rec.pushes.some((p) => (p.body.items as { slug: string; status: string }[]).some((i) => i.slug === slug && i.status === "active")), "WS-7 told the socket");
    assert.ok(w.rec.events.some((e) => e.event === "tournament_started" && e.props.slug === slug && e.props.by === "host"));
    const audit = await w.db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM audit_logs WHERE action = 'tournament.started' AND "targetId" = $1`, slug);
    assert.equal(audit.length, 1);
    const twice = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, host, { body: {}, ...P(slug) });
    assert.equal(twice.res.status, 409);
    assert.equal(twice.json.error.details.reason, "already_started");
  });

  it("end: host or admin only; pairing stops now (WS-7, audit); a second end 409 already_ended; a lobby 409", async () => {
    const host = m[4]!;
    const { slug } = await w.createTournament(admin, { hostRef: host.ref });
    const lobbyEnd = await w.call(w.routes.end, "POST", `/api/tournaments/${slug}/end`, host, { body: {}, ...P(slug) });
    assert.equal(lobbyEnd.res.status, 409, "nothing to end before the start");
    await w.join(slug, m[0]!);
    await w.join(slug, m[1]!);
    const t0 = Date.now();
    await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, host, { body: {}, ...P(slug), now: t0 });
    const stranger = await w.call(w.routes.end, "POST", `/api/tournaments/${slug}/end`, m[0]!, { body: {}, ...P(slug), now: t0 + 20 * MIN });
    assert.equal(stranger.res.status, 403);
    assert.equal(stranger.json.error.details.reason, "not_host");
    const at = t0 + 20 * MIN;
    const ended = await w.call(w.routes.end, "POST", `/api/tournaments/${slug}/end`, host, { body: {}, ...P(slug), now: at });
    assert.equal(ended.res.status, 200, JSON.stringify(ended.json));
    assert.equal(Date.parse(ended.json.data.endsAt), at);
    await w.runAfter(ended.recorded);
    const t = await w.tRow(slug);
    assert.equal(new Date(t.endsAt).getTime(), at);
    assert.ok(new Date(t.lateJoinUntil).getTime() <= at, "late entry closes with it");
    assert.ok(w.rec.pushes.some((p) => (p.body.items as { slug: string; endsAt: string }[] | undefined)?.some((i) => i.slug === slug && Date.parse(i.endsAt) === at)));
    const audit = await w.db.$queryRawUnsafe<{ actorKind: string }[]>(`SELECT "actorKind"::text AS "actorKind" FROM audit_logs WHERE action = 'tournament.ended' AND "targetId" = $1`, slug);
    assert.deepEqual(audit, [{ actorKind: "USER" }], "the host ended it");
    const twice = await w.call(w.routes.end, "POST", `/api/tournaments/${slug}/end`, admin, { body: {}, ...P(slug), now: at + MIN });
    assert.equal(twice.res.status, 409);
    assert.equal(twice.json.error.details.reason, "already_ended");
  });

  it("join limits: 503 maintenance under an `online` notice (join and start), 429 with Retry-After past 10 joins a minute", async () => {
    const { slug } = await w.createTournament(admin);
    const down = { MAINTENANCE_AFFECTS: "online" };
    const j = await w.call(w.routes.participants, "POST", `/api/tournaments/${slug}/participants`, m[0]!, { body: {}, ...P(slug), env: down });
    assert.equal(j.res.status, 503, JSON.stringify(j.json));
    assert.equal(j.json.error.code, "maintenance");
    const s = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...P(slug), env: down });
    assert.equal(s.res.status, 503);
    assert.equal((await w.tRow(slug)).participantCount, 0, "nothing was written under maintenance");
    const list = await w.call(w.routes.list, "GET", "/api/tournaments?tab=upcoming", null, { env: down });
    assert.equal(list.res.status, 200, "reads stay up");

    const spammer = await w.user("member", "Spammer");
    let limited: Awaited<ReturnType<typeof w.call>> | null = null;
    for (let i = 0; i < 12 && !limited; i += 1) {
      const r = await w.call(w.routes.leave, "DELETE", `/api/tournaments/${slug}/participants/me`, spammer, { ...P(slug), realRateLimit: true });
      if (r.res.status === 429) limited = r;
      else assert.equal(r.res.status, 204);
    }
    assert.ok(limited, "the tournament-join bucket (10 / 60 s per user) refused the 11th call");
    assert.equal(limited!.json.error.code, "rate_limited");
    assert.ok(Number(limited!.res.headers.get("retry-after")) > 0, "429 carries Retry-After");
  });

  it("late entry: 201 before lateJoinUntil (on the request clock), 409 registration_closed at it", async () => {
    const { slug } = await w.createTournament(admin);
    await w.join(slug, m[0]!);
    await w.join(slug, m[1]!);
    const t0 = Date.now();
    await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...P(slug), now: t0 });
    const purgesBefore = w.rec.purges.length;
    const early = await w.join(slug, m[2]!, { now: t0 + 49 * MIN });
    assert.equal(early.res.status, 201, JSON.stringify(early.json));
    // The live arena's count and standings are purged too (verify-1 UI finding 5), not only the list.
    const purged = w.rec.purges.slice(purgesBefore);
    for (const tag of [tournamentTag(slug), tournamentStandingsTag(slug)]) assert.ok(purged.includes(tag), `${tag} in ${purged.join(", ")}`);
    assert.equal(early.json.data.me.canLeave, false);
    assert.ok(early.json.data.me.row, "a live participant gets a standings row");
    const closed = await w.join(slug, m[3]!, { now: t0 + 50 * MIN });
    assert.equal(closed.res.status, 409);
    assert.equal(closed.json.error.details.reason, "registration_closed");
  });

  it("reads: list tabs, counts on page 1 only, the snapshot, participants by seed, standings in rank order, me in_game, same bytes for every viewer, budgets", async () => {
    const { slug } = await w.createTournament(admin, { maxParticipants: 4 });
    for (const u of m.slice(0, 4)) await w.join(slug, u);
    const { setServerMetricRecorder } = await import("@/lib/p10/metrics.server");
    const refusals: unknown[] = [];
    const restore = setServerMetricRecorder((_k, name, _v, attrs) => (name === "api.tournament.join" ? refusals.push(attrs.result) : undefined));
    const full = await w.join(slug, m[4]!);
    restore();
    assert.equal(full.res.status, 409);
    assert.equal(full.json.error.details.reason, "tournament_full");
    assert.deepEqual(refusals, ["tournament_full"], "a refused join counts under its reason");
    // Plan §4.3 `host`: the host or an admin sees Start Now in the lobby (TOU-9a lets either start); a player does not.
    const adminMe = await w.call(w.routes.me, "GET", `/api/tournaments/${slug}/me`, admin, P(slug));
    assert.equal(MyTournamentState.parse(adminMe.json.data).isHost, true, "an admin hosts every arena");
    const playerMe = await w.call(w.routes.me, "GET", `/api/tournaments/${slug}/me`, m[0]!, P(slug));
    assert.equal(MyTournamentState.parse(playerMe.json.data).isHost, false);
    const t0 = Date.now();
    await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...P(slug), now: t0 });

    // Two games through INT-10, finished by the real finish statement: m0 beats m1, m2 and m3 draw.
    const pr = await w.signed(w.routes.pairings, "POST", `/api/internal/tournaments/${slug}/pairings`, {
      v: 1,
      pairs: [
        { whiteRef: m[0]!.ref, blackRef: m[1]!.ref, clientPairId: `rd-${w.run}-1` },
        { whiteRef: m[2]!.ref, blackRef: m[3]!.ref, clientPairId: `rd-${w.run}-2` },
      ],
    }, P(slug));
    assert.equal(pr.res.status, 200, JSON.stringify(pr.json));
    const [g1, g2] = pr.json.data.results as { ok: boolean; game: { ref: string } }[];
    const meInGame = await w.call(w.routes.me, "GET", `/api/tournaments/${slug}/me`, m[0]!, P(slug));
    assert.equal(MyTournamentState.parse(meInGame.json.data).state, "in_game");
    assert.equal(meInGame.json.data.currentGameRef, g1!.game.ref);
    assert.equal(routeStatements(meInGame.recorded), 1, "TOU-7 is one statement");

    const snapWhilePlaying = await w.call(w.routes.get, "GET", `/api/tournaments/${slug}`, null, P(slug));
    const snap = TournamentSnapshot.parse(snapWhilePlaying.json.data);
    assert.equal(snap.tournament.phase, "live");
    assert.equal(snap.tournament.liveGames, 2);
    assert.ok(snap.topBoardHint, "the hint is the best-ranked live game");
    assert.ok(routeStatements(snapWhilePlaying.recorded) <= 2, "TOU-2 ≤ 2 statements");
    assert.equal(hasForbiddenKey(snapWhilePlaying.json), false);

    await w.playAndFinish(g1!.game.ref, "w");
    await w.playAndFinish(g2!.game.ref, "draw");

    const st = await w.call(w.routes.standings, "GET", `/api/tournaments/${slug}/standings?limit=50`, null, P(slug));
    assert.equal(st.res.status, 200, JSON.stringify(st.json));
    const standings = StandingsData.parse(st.json.data);
    assert.equal(routeStatements(st.recorded), 1, "TOU-6 is one statement");
    assert.equal(standings.total, 4);
    assert.equal(standings.version, 2);
    const sql = await w.db.$queryRawUnsafe<{ ref: string }[]>(
      `SELECT u."referenceId" AS ref FROM tournament_participants p JOIN users u ON u.id = p."userId" JOIN tournaments t ON t.id = p."tournamentId"
        WHERE t.slug = $1 ORDER BY p.score DESC, p."gamesPlayed", p."joinOrder"`,
      slug,
    );
    assert.deepEqual(standings.rows.map((r) => r.player.ref), sql.map((r) => r.ref), "TOU-6 order = the SQL order");
    assert.equal(standings.rows[0]!.player.ref, m[0]!.ref);
    assert.equal(standings.rows[0]!.score, 2);
    const page2 = await w.call(w.routes.standings, "GET", `/api/tournaments/${slug}/standings?after=2&limit=2`, null, P(slug));
    assert.deepEqual(page2.json.data.rows.map((r: { rank: number }) => r.rank), [3, 4]);
    assert.equal(page2.json.meta.nextCursor, null);
    const first2 = await w.call(w.routes.standings, "GET", `/api/tournaments/${slug}/standings?limit=2`, null, P(slug));
    assert.equal(first2.json.meta.nextCursor, "2");

    const parts = await w.call(w.routes.participants, "GET", `/api/tournaments/${slug}/participants?limit=50`, null, P(slug));
    assert.equal(parts.res.status, 200, JSON.stringify(parts.json));
    const rows = ParticipantsData.parse(parts.json.data);
    assert.deepEqual(rows.map((r) => r.seed), [1, 2, 3, 4]);
    assert.equal(routeStatements(parts.recorded), 1, "TOU-3 is one statement");
    const q = await w.call(w.routes.participants, "GET", `/api/tournaments/${slug}/participants?q=Member1`, null, P(slug));
    assert.deepEqual(q.json.data.map((r: { player: { ref: string } }) => r.player.ref), [m[1]!.ref]);
    const wild = await w.call(w.routes.participants, "GET", `/api/tournaments/${slug}/participants?q=%25%25`, null, P(slug));
    assert.deepEqual(wild.json.data, [], "`%` is escaped, not a wildcard");
    // verify-1 security finding 2: a member with a display name is found by it, never by the hidden account name.
    const hidden = m[2]!;
    await w.db.$executeRawUnsafe(`UPDATE users SET "displayName" = $2 WHERE id = $1`, hidden.id, `Vee${w.run.slice(-4)}`);
    try {
      const shown = await w.call(w.routes.participants, "GET", `/api/tournaments/${slug}/participants?q=Vee${w.run.slice(-4)}`, null, P(slug));
      assert.deepEqual(shown.json.data.map((r: { player: { ref: string } }) => r.player.ref), [hidden.ref]);
      const byAccount = await w.call(w.routes.participants, "GET", `/api/tournaments/${slug}/participants?q=${encodeURIComponent(hidden.name)}`, null, P(slug));
      assert.deepEqual(byAccount.json.data, [], "the account name behind a display name is not searchable");
    } finally {
      await w.db.$executeRawUnsafe(`UPDATE users SET "displayName" = NULL WHERE id = $1`, hidden.id);
    }

    const live1 = await w.call(w.routes.list, "GET", "/api/tournaments?tab=live&limit=1", null);
    const live1Data = ListTournamentsData.parse(live1.json.data);
    assert.ok(live1Data.counts, "counts on page 1");
    assert.ok(routeStatements(live1.recorded) <= 2, "TOU-1 page 1 ≤ 2 statements");
    if (live1.json.meta.nextCursor) {
      const p2 = await w.call(w.routes.list, "GET", `/api/tournaments?tab=live&limit=1&cursor=${live1.json.meta.nextCursor}`, null);
      assert.equal(p2.res.status, 200);
      assert.equal(p2.json.data.counts, undefined, "no counts on later pages");
      assert.equal(routeStatements(p2.recorded), 1);
    }
    const all = await w.call(w.routes.list, "GET", "/api/tournaments?tab=live&limit=20", null);
    assert.ok(ListTournamentsData.parse(all.json.data).items.some((c) => c.slug === slug && c.players === 4));

    // CA AP-03: a public read gives every viewer the same bytes.
    const a = await w.call(w.routes.get, "GET", `/api/tournaments/${slug}`, m[0]!, { ...P(slug), now: t0 + 5 * MIN });
    const b = await w.call(w.routes.get, "GET", `/api/tournaments/${slug}`, null, { ...P(slug), now: t0 + 5 * MIN });
    assert.deepEqual(a.json, b.json);
    assert.equal(a.recorded.viewerCalls, 0, "a public route never reads the session");

    const results = await w.call(w.routes.results, "GET", `/api/tournaments/${slug}/results`, null, P(slug));
    assert.equal(results.res.status, 409);
    assert.equal(results.json.error.details.reason, "not_finished");

    const myRes = await w.call(w.routes.resultsMe, "GET", `/api/tournaments/${slug}/results/me`, m[0]!, P(slug));
    assert.equal(myRes.res.status, 200, JSON.stringify(myRes.json));
    const mine = MyResults.parse(myRes.json.data);
    assert.equal(mine.played, true);
    assert.equal(mine.rows.length, 1);
    assert.deepEqual([mine.rows[0]!.result, mine.rows[0]!.points], ["win", 2]);
    assert.equal(mine.rows[0]!.opponent.ref, m[1]!.ref);
    assert.equal(mine.pendingAnalyses, 1, "the analysis is queued, not run, in this test");
    assert.equal(mine.coachMoments, null);
  });

  it("envelope: invalid JSON 400, over 16 KB 413, an unknown body field 400, an unknown slug 404", async () => {
    const { slug } = await w.createTournament(admin);
    const bad = await w.call(w.routes.participants, "POST", `/api/tournaments/${slug}/participants`, m[0]!, { raw: "{nope", ...P(slug) });
    assert.equal(bad.res.status, 400);
    assert.equal(bad.json.error.code, "invalid_json");
    const big = await w.call(w.routes.participants, "POST", `/api/tournaments/${slug}/participants`, m[0]!, { raw: JSON.stringify({ x: "a".repeat(17_000) }), ...P(slug) });
    assert.equal(big.res.status, 413);
    const extra = await w.call(w.routes.participants, "POST", `/api/tournaments/${slug}/participants`, m[0]!, { body: { inviteCode: null, extra: 1 }, ...P(slug) });
    assert.equal(extra.res.status, 400);
    const missing = await w.call(w.routes.get, "GET", `/api/tournaments/no-such-arena-000`, null, P("no-such-arena-000"));
    assert.equal(missing.res.status, 404);
    const meMissing = await w.call(w.routes.me, "GET", `/api/tournaments/no-such-arena-000/me`, m[0]!, P("no-such-arena-000"));
    assert.equal(meMissing.res.status, 404);
    const anonMe = await w.call(w.routes.me, "GET", `/api/tournaments/${slug}/me`, null, P(slug));
    assert.equal(anonMe.res.status, 401);
  });

  it("a blocked inviter is known to the join page (§4.2, §8.8, §11.4): viewerBlocked reads the viewer's own block only", async () => {
    const { viewerBlocked } = await import("@/lib/data/tournaments");
    assert.equal(await viewerBlocked(m[4]!.id, m[5]!.ref), false);
    await w.db.$executeRawUnsafe(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, m[4]!.id, m[5]!.id);
    try {
      assert.equal(await viewerBlocked(m[4]!.id, m[5]!.ref), true, "the viewer blocked the inviter");
      assert.equal(await viewerBlocked(m[5]!.id, m[4]!.ref), false, "the other direction is not the viewer's block");
      assert.equal(await viewerBlocked(m[4]!.id, "cnosuchmember000000000000"), false);
    } finally {
      await w.db.$executeRawUnsafe(`DELETE FROM user_blocks WHERE "blockerId" = $1 AND "blockedId" = $2`, m[4]!.id, m[5]!.id);
    }
  });
});
