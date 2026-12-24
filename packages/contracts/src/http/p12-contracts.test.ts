// P12 tournament contracts and registry entries (phase-12 plan §7.2-§7.4, §9.4, §11.1, D12-8, D12-9, D12-17): DTO
// shapes on realistic values (a deleted player, an invite-only card), the invite code and tag inputs, and every TOU,
// ADM and INT id with its auth, cache tier, CDN window, rate limit, maintenance area, status and body cap.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cacheTierOf, expectedErrorCodes, rateLimitsOf, successStatusOf } from "./endpoint";
import { areaOf, getEndpoint, HTTP_ENDPOINTS } from "./registry";
import { adminEndpoints } from "./registry/admin";
import { P12_MAX_BODY_BYTES, TOURNAMENT_ENDPOINT_AREAS, tournamentsEndpoints } from "./registry/tournaments";
import {
  InviteCode,
  InviteParams,
  JoinBody,
  ListTournamentsQuery,
  MyTournamentsQuery,
  normalizeInviteCode,
  ParticipantsQuery,
  PersonLite,
  StandingRow,
  StandingsQuery,
  TOURNAMENT_CDN,
  TournamentCard,
  TournamentSnapshot,
  tournamentJoinPath,
  tournamentShareLinkPath,
  tournamentStandingsTag,
  tournamentTag,
} from "./tournaments";
import * as plain from "./tournaments.plain";
import { readFileSync } from "node:fs";

const REF = "cm4t0urn10001slzarenacup1";
const ISO = "2026-11-02T19:00:00.000Z";

const deleted = { ref: null, username: null, displayName: "Deleted player", initials: "DP", avatarUrl: null, rating: null };
const vera = { ref: "cm1a7s3c10003ls8dh2m7q5yt", username: "vera_b", displayName: "Vera Bogdanova", initials: "VB", avatarUrl: null, rating: 1_847 };
const card = {
  ref: REF,
  slug: "sunday-fischer-cup-7q2",
  name: "Sunday Fischer Cup",
  description: "Five Fischer positions, one per round.",
  clock: { initialSeconds: 300, incrementSeconds: 3, label: "Blitz 5+3", pool: "blitz" },
  durationMinutes: 60,
  source: { order: 0, label: "Fischer vs Spassky, Reykjavik 1972", fen: "r1bq1rk1/p3bppp/1p2pn2/2pp4/2PP4/2N1PN2/PP3PPP/R2QKB1R w KQ - 0 9", sideToMove: "w", note: null },
  positionsCount: 5,
  players: 31,
  cap: 64,
  liveGames: 12,
  phase: "live",
  startsAt: ISO,
  lobbyOpensAt: "2026-11-02T18:00:00.000Z",
  endsAt: "2026-11-02T20:00:00.000Z",
  lateJoinUntil: "2026-11-02T19:50:00.000Z",
  finishedAt: null,
  scoring: { win: 2, draw: 1, fire: true },
  topAvatars: [vera, deleted],
  visibility: "public",
} as const;

describe("P12 tournament DTOs (§7.2)", () => {
  it("a deleted player is PersonLite { ref: null, displayName: 'Deleted player' }", () => {
    assert.equal(PersonLite.safeParse(deleted).success, true);
    assert.equal(StandingRow.safeParse({ rank: 7, prevRank: null, player: deleted, games: 6, score: 9, w: 4, d: 1, l: 1, streak: 0, fire: false }).success, true);
  });

  it("cards and snapshots never carry the invite code, and refuse unknown keys (strict)", () => {
    assert.equal(TournamentCard.safeParse(card).success, true);
    assert.equal(TournamentCard.safeParse({ ...card, inviteCode: "7Q2KX9MD" }).success, false);
    const snapshot = {
      tournament: { ...card, host: null, positions: [card.source], startedAt: ISO, cancelledReason: null },
      standingsVersion: 117,
      topBoardHint: null,
      serverNow: 1_793_563_200_000,
    };
    assert.equal(TournamentSnapshot.safeParse(snapshot).success, true);
    assert.equal(TournamentSnapshot.safeParse({ ...snapshot, tournament: { ...snapshot.tournament, inviteCode: "7Q2KX9MD" } }).success, false);
    // §9.4: a snapshot with ten positions stays ≤ 6 KB.
    const ten = { ...snapshot, tournament: { ...snapshot.tournament, positions: Array.from({ length: 10 }, (_, order) => ({ ...card.source, order })) } };
    assert.equal(TournamentSnapshot.safeParse(ten).success, true);
    assert.ok(JSON.stringify(ten).length <= 6_144, `${JSON.stringify(ten).length} B`);
  });

  it("invite codes: 8 Crockford characters, normalised from what people paste", () => {
    assert.equal(InviteCode.parse("7Q2KX9MD"), "7Q2KX9MD");
    assert.equal(InviteCode.parse("7q2k-x9md"), "7Q2KX9MD");
    assert.equal(InviteCode.parse(" 7q2k x9md "), "7Q2KX9MD");
    for (const bad of ["7Q2KX9M", "7Q2KX9MDX", "7Q2KX9MI", "7Q2KX9ML", "7Q2KX9MO", "7Q2KX9MU"]) {
      assert.equal(InviteCode.safeParse(bad).success, false, bad);
    }
    assert.equal(plain.INVITE_CODE_ALPHABET.length, 32);
    assert.equal(normalizeInviteCode("ab-cd ef"), "ABCDEF");
    assert.deepEqual(JoinBody.parse({ inviteCode: "7q2kx9md" }), { inviteCode: "7Q2KX9MD" });
    assert.deepEqual(JoinBody.parse({}), {});
    assert.equal(InviteParams.safeParse({ code: "cabcdefghijklmnopqrstuvwx" }).success, false);
  });

  it("queries: tab required, page sizes capped, q 2-32, standings cursor, my status list", () => {
    assert.equal(ListTournamentsQuery.safeParse({}).success, false);
    assert.equal(ListTournamentsQuery.parse({ tab: "live" }).limit, 20);
    assert.equal(ListTournamentsQuery.safeParse({ tab: "live", limit: "21" }).success, false);
    assert.equal(ParticipantsQuery.safeParse({ q: "v" }).success, false);
    assert.equal(ParticipantsQuery.safeParse({ q: "x".repeat(33) }).success, false);
    assert.deepEqual(StandingsQuery.parse({ after: "50", minVersion: "118" }), { after: 50, limit: 50, minVersion: 118 });
    assert.deepEqual(MyTournamentsQuery.parse({}).status, ["lobby", "active", "completed"]);
    assert.deepEqual(MyTournamentsQuery.parse({ status: "lobby,active" }).status, ["lobby", "active"]);
    assert.equal(MyTournamentsQuery.safeParse({ status: "lobby,finished" }).success, false);
  });

  it("paths and tags", () => {
    assert.equal(tournamentTag("sunday-fischer-cup-7q2"), "tournament:sunday-fischer-cup-7q2");
    assert.equal(tournamentStandingsTag("sunday-fischer-cup-7q2"), "tournament:sunday-fischer-cup-7q2:standings");
    assert.equal(tournamentJoinPath("sunday-fischer-cup-7q2", "7Q2KX9MD", "k3m9x2.TQ4HZM"), "/t/sunday-fischer-cup-7q2/join?c=7Q2KX9MD&i=k3m9x2.TQ4HZM");
    assert.equal(tournamentJoinPath("sunday-fischer-cup-7q2"), "/t/sunday-fischer-cup-7q2/join");
    assert.equal(tournamentShareLinkPath("7Q2KX9MD", "k3m9x2.TQ4HZM"), "/join-tournament/7Q2KX9MD?i=k3m9x2.TQ4HZM");
  });

  it("the plain module imports nothing (client code may import it)", () => {
    const src = readFileSync(new URL("./tournaments.plain.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /^\s*import\s/m);
  });
});

describe("P12 registry entries (§7.2-§7.4, §11.1)", () => {
  const P12 = [...Object.values(tournamentsEndpoints), ...Object.values(adminEndpoints)];

  it("every P12 entry is in the registry under its area, with a 16 KB body cap", () => {
    for (const e of P12) {
      assert.equal(getEndpoint(e.id as never), e, e.id);
      assert.equal(e.maxBodyBytes, P12_MAX_BODY_BYTES, e.id);
      assert.equal(areaOf(e.id), e.id.startsWith("admin.") ? "admin" : "tournaments", e.id);
    }
    assert.equal(
      P12.length,
      39,
      "36 of the plan + ADM-15 rename (verify-1 UI finding 13) + clear a reported profile (docs/native 11 B13) + take down a shared position (docs/native/BACKEND-COMPLIANCE.md C14)",
    );
    assert.ok(HTTP_ENDPOINTS.length >= P12.length);
  });

  it("auth per the matrix: reads public, join member, me/leave/start/end user, admin admin, INT internal", () => {
    const auth = Object.fromEntries(P12.map((e) => [e.id, e.auth]));
    for (const id of ["tournaments.list", "tournaments.get", "tournaments.participants", "tournaments.standings", "tournaments.results", "tournaments.invite"]) {
      assert.equal(auth[id], "public", id);
    }
    assert.equal(auth["tournaments.join"], "member");
    for (const id of ["tournaments.leave", "tournaments.me", "tournaments.start", "tournaments.end", "tournaments.results.me", "me.tournaments"]) {
      assert.equal(auth[id], "user", id);
    }
    for (const e of Object.values(adminEndpoints)) assert.equal(e.auth, "admin", e.id);
    for (const id of ["internal.tournaments.schedule", "internal.tournaments.pairings", "internal.tournaments.start", "internal.tournaments.finalize"]) {
      assert.equal(auth[id], "internal", id);
    }
  });

  it("cache tiers and the plan's CDN windows (D12-17)", () => {
    const t = tournamentsEndpoints;
    assert.equal(cacheTierOf(t.list), "public-short");
    assert.deepEqual(t.list.publicShort.tags, ["tournaments", "tournaments:list"]);
    assert.deepEqual(t.get.publicStatic, { ...TOURNAMENT_CDN.snapshot, tags: ["tournaments"] });
    assert.deepEqual(t.participants.publicStatic, { sMaxAge: 10, swr: 60, tags: ["tournaments"] });
    assert.deepEqual(t.standings.publicStatic, { sMaxAge: 5, swr: 30, tags: ["tournaments"] });
    assert.deepEqual(t.results.publicStatic, { sMaxAge: 86_400, swr: 604_800, tags: ["tournaments"] });
    assert.deepEqual(t.invite.publicStatic, { sMaxAge: 30, swr: 60, tags: ["tournaments"] });
    for (const e of P12) if (e.auth !== "public") assert.equal(cacheTierOf(e), "no-store", e.id);
  });

  it("rate limits: the join bucket, the public participant search, the admin search and the durable upload window", () => {
    const t = tournamentsEndpoints;
    assert.deepEqual(t.join.rateLimit, { bucket: "tournament-join", limit: 10, windowSec: 60, by: "user" });
    assert.deepEqual(t.leave.rateLimit, t.join.rateLimit);
    assert.deepEqual(t.participants.rateLimit, { bucket: "tournament-search", limit: 30, windowSec: 60, by: "ip" });
    assert.deepEqual(adminEndpoints.uploadsCreate.rateLimit, { bucket: "admin-upload", limit: 20, windowSec: 3_600, by: "user", store: "durable" });
    assert.deepEqual(rateLimitsOf(adminEndpoints.positionsList), [{ bucket: "admin-search", limit: 60, windowSec: 60, by: "user" }]);
  });

  it("statuses and domain errors", () => {
    const t = tournamentsEndpoints;
    assert.equal(successStatusOf(t.join), 201);
    assert.equal(successStatusOf(t.leave), 204);
    assert.equal(successStatusOf(adminEndpoints.positionsArchive), 204);
    assert.equal(successStatusOf(adminEndpoints.tournamentsCreate), 201);
    assert.deepEqual(expectedErrorCodes(t.join), [
      "invalid_json", "validation_failed", "unauthorized", "subscription_required", "forbidden", "not_found", "conflict",
      "payload_too_large", "rate_limited", "internal", "maintenance",
    ]);
    for (const e of [adminEndpoints.positionsUpdate, adminEndpoints.legendsUpdate, adminEndpoints.tournamentsUpdate]) {
      assert.ok(expectedErrorCodes(e).includes("precondition_failed"), e.id);
    }
    for (const e of [adminEndpoints.positionsArchive, adminEndpoints.tournamentsCancel, adminEndpoints.usersSuspend]) {
      assert.ok(expectedErrorCodes(e).includes("reverification_required"), e.id);
    }
  });

  it("maintenance areas: only join, start and INT-10 start or join play", () => {
    assert.deepEqual(Object.keys(TOURNAMENT_ENDPOINT_AREAS).sort(), Object.values(tournamentsEndpoints).map((e) => e.id).sort());
    const online = Object.entries(TOURNAMENT_ENDPOINT_AREAS).filter(([, a]) => a === "online").map(([id]) => id).sort();
    assert.deepEqual(online, ["internal.tournaments.pairings", "tournaments.join", "tournaments.start"]);
    // The zod-free list the web's maintenance gate reads: the online ids a route() wrapper gates (internal ones never).
    assert.deepEqual([...plain.TOURNAMENT_ONLINE_ROUTE_IDS].sort(), online.filter((id) => !id.startsWith("internal.")));
  });

  it("ADM-4 keeps P8's [slug] folder name and validates a position ref in it", () => {
    assert.equal(adminEndpoints.positionsUpdate.path, "/api/admin/positions/{slug}");
    assert.equal(adminEndpoints.positionsUpdate.params.safeParse({ slug: "cm4k1p0s10001slzposition1" }).success, true);
    assert.equal(adminEndpoints.positionsUpdate.params.safeParse({ slug: "fischer-vs-spassky" }).success, false);
  });
});
