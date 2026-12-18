// P12 admin contracts (phase-12 plan §12.1 `CT/http/admin.test.ts`): the tournament form's exact field messages, the
// server-side start and cap rules, the portrait upload's square refinement (2 % tolerance), and LegendPatch's licence
// and source rules; plus the position and report schemas the editor and the table read.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { z } from "zod";
import {
  ADMIN_FORM_COPY,
  AdminHealth,
  AdminMetrics,
  AdminPositionRow,
  AdminTournamentDetail,
  LegendPatch,
  maxPlayersIssue,
  maxPlayersMessage,
  PositionCreate,
  PositionPatch,
  ReportRow,
  SuspendUserBody,
  TournamentCreate,
  TournamentPatch,
  tournamentStartIssue,
  UploadRequest,
} from "./admin";

const POS1 = "cm4k1p0s10001slzposition1";
const POS2 = "cm4k1p0s10002slzposition2";
const NOW = Date.parse("2026-11-02T18:00:00.000Z");

function messages(result: z.ZodSafeParseResult<unknown>): Record<string, string[]> {
  assert.equal(result.success, false);
  const out: Record<string, string[]> = {};
  if (result.success) return out;
  for (const issue of result.error.issues) (out[issue.path.join(".")] ??= []).push(issue.message);
  return out;
}

const validCreate = {
  name: "Sunday Fischer Cup",
  description: "Five Fischer positions, one per round.",
  clock: "5+3",
  durationMinutes: 60,
  startsAt: "2026-11-02T19:00:00.000Z",
  maxParticipants: 32,
  positionRefs: [POS1, POS2],
  visibility: "public",
} as const;

describe("TournamentCreate (§4.14)", () => {
  it("accepts the board's default form and defaults the description", () => {
    const parsed = TournamentCreate.parse({ ...validCreate, description: undefined });
    assert.equal(parsed.description, "");
    assert.equal(TournamentCreate.parse({ ...validCreate, name: "  Sunday Fischer Cup  " }).name, "Sunday Fischer Cup");
  });

  it("produces the exact field messages", () => {
    const fields = messages(
      TournamentCreate.safeParse({ ...validCreate, name: "   ", description: "x".repeat(281), positionRefs: [] }),
    );
    assert.deepEqual(fields.name, ["Give the tournament a name."]);
    assert.deepEqual(fields.description, ["Keep the description under 280 characters."]);
    assert.deepEqual(fields.positionRefs, ["Pick at least one position."]);
    assert.deepEqual(messages(TournamentCreate.safeParse({ ...validCreate, maxParticipants: 1 })).maxParticipants, ["Between 2 and 256."]);
    assert.deepEqual(messages(TournamentCreate.safeParse({ ...validCreate, maxParticipants: 257 })).maxParticipants, ["Between 2 and 256."]);
    assert.deepEqual(
      messages(TournamentCreate.safeParse({ ...validCreate, positionRefs: Array.from({ length: 11 }, () => POS1) })).positionRefs,
      ["Pick at most 10 positions."],
    );
  });

  it("allows only the three clocks, the three durations and the two visibilities; hostRef is optional", () => {
    for (const clock of ["3+2", "5+3", "10+0"]) assert.equal(TournamentCreate.safeParse({ ...validCreate, clock }).success, true);
    for (const clock of ["1+0", "15+10", "5+0"]) assert.equal(TournamentCreate.safeParse({ ...validCreate, clock }).success, false, clock);
    for (const d of [30, 60, 90]) assert.equal(TournamentCreate.safeParse({ ...validCreate, durationMinutes: d }).success, true);
    for (const d of [45, 120, "60"]) assert.equal(TournamentCreate.safeParse({ ...validCreate, durationMinutes: d }).success, false, String(d));
    assert.equal(TournamentCreate.safeParse({ ...validCreate, visibility: "private" }).success, false);
    assert.equal(TournamentCreate.safeParse({ ...validCreate, hostRef: POS1 }).success, true);
    assert.equal(TournamentCreate.safeParse({ ...validCreate, inviteCode: "7Q2KX9MD" }).success, false, "strict: no invite code");
  });

  it("the server's start window: ≥ now + 10 min and ≤ now + 60 days, with the board's copy", () => {
    assert.equal(tournamentStartIssue(new Date(NOW + 10 * 60_000).toISOString(), NOW), null);
    assert.equal(tournamentStartIssue(new Date(NOW + 60 * 86_400_000).toISOString(), NOW), null);
    assert.deepEqual(tournamentStartIssue(new Date(NOW + 10 * 60_000 - 1).toISOString(), NOW), {
      path: "startsAt",
      message: "That time has passed. Pick a start at least 10 minutes from now.",
    });
    assert.deepEqual(tournamentStartIssue(new Date(NOW - 1).toISOString(), NOW)?.message, ADMIN_FORM_COPY.tournamentStartPast);
    assert.deepEqual(tournamentStartIssue(new Date(NOW + 60 * 86_400_000 + 1).toISOString(), NOW), {
      path: "startsAt",
      message: "Pick a start within the next 60 days.",
    });
  });

  it("the cap rule reads TOURNAMENT_MAX_PLAYERS: 'Between 2 and {cap}.', and an edit never goes below the players in", () => {
    assert.equal(maxPlayersMessage(64), "Between 2 and 64.");
    assert.equal(maxPlayersIssue(64, 64), null);
    assert.equal(maxPlayersIssue(2, 64), null);
    assert.deepEqual(maxPlayersIssue(65, 64), { path: "maxParticipants", message: "Between 2 and 64." });
    assert.deepEqual(maxPlayersIssue(1, 64), { path: "maxParticipants", message: "Between 2 and 64." });
    assert.deepEqual(maxPlayersIssue(10, 64, 12), { path: "maxParticipants", message: "Between 12 and 64." });
    assert.equal(maxPlayersIssue(12, 64, 12), null);
    assert.deepEqual(maxPlayersIssue(32.5, 64), { path: "maxParticipants", message: "Between 2 and 64." });
  });

  it("TournamentPatch: every field optional, no defaults injected, rotateInviteCode and a host reset allowed", () => {
    assert.deepEqual(TournamentPatch.parse({}), {});
    assert.deepEqual(TournamentPatch.parse({ rotateInviteCode: true }), { rotateInviteCode: true });
    assert.deepEqual(TournamentPatch.parse({ hostRef: null }), { hostRef: null });
    assert.deepEqual(messages(TournamentPatch.safeParse({ name: "" })).name, ["Give the tournament a name."]);
  });
});

describe("UploadRequest (ADM-9): square within 2 %", () => {
  const base = { kind: "legend-portrait", legendRef: POS1, contentType: "image/jpeg", bytes: 412_334 } as const;
  it("accepts a square and a 2 % off-square image, refuses 2.1 %", () => {
    assert.equal(UploadRequest.safeParse({ ...base, width: 1024, height: 1024 }).success, true);
    assert.equal(UploadRequest.safeParse({ ...base, width: 1000, height: 980 }).success, true);
    assert.equal(UploadRequest.safeParse({ ...base, width: 1000, height: 1020 }).success, true);
    assert.deepEqual(messages(UploadRequest.safeParse({ ...base, width: 1000, height: 979 })).width, [
      "Use a square image at least 512 px wide.",
    ]);
  });
  it("refuses small, huge, heavy or non-image uploads", () => {
    assert.equal(UploadRequest.safeParse({ ...base, width: 511, height: 511 }).success, false);
    assert.equal(UploadRequest.safeParse({ ...base, width: 4097, height: 4097 }).success, false);
    assert.equal(UploadRequest.safeParse({ ...base, bytes: 2_000_001, width: 1024, height: 1024 }).success, false);
    assert.equal(UploadRequest.safeParse({ ...base, contentType: "image/gif", width: 1024, height: 1024 }).success, false);
  });
});

describe("LegendPatch (ADM-7): licence with a portrait, source unless own", () => {
  const url = "https://media.playchess.tech/legends/cm4k1p0s10001slzposition1/2f6c.jpg";
  it("needs a licence with a portrait", () => {
    assert.deepEqual(messages(LegendPatch.safeParse({ profilePhotoUrl: url, portraitSource: "https://commons.wikimedia.org/x" })).portraitLicence, [
      "Pick the portrait's licence.",
    ]);
  });
  it("needs a source unless the licence is own", () => {
    assert.deepEqual(messages(LegendPatch.safeParse({ profilePhotoUrl: url, portraitLicence: "cc_by" })).portraitSource, [
      "Add where the portrait came from.",
    ]);
    assert.equal(LegendPatch.safeParse({ profilePhotoUrl: url, portraitLicence: "own" }).success, true);
    assert.equal(LegendPatch.safeParse({ profilePhotoUrl: url, portraitLicence: "public_domain", portraitSource: "https://commons.wikimedia.org/x" }).success, true);
  });
  it("text edits and a portrait removal need neither", () => {
    assert.equal(LegendPatch.safeParse({ bio: "World champion 1972-1975." }).success, true);
    assert.equal(LegendPatch.safeParse({ profilePhotoUrl: null }).success, true);
    assert.equal(LegendPatch.safeParse({ portraitLicence: "copyleft" }).success, false);
  });
});

describe("positions, reports and the dashboard", () => {
  it("PositionCreate defaults to a draft and keeps the FEN as text for validateFenStrict", () => {
    assert.deepEqual(PositionCreate.parse({}), { status: "draft" });
    // The board's broken FEN reaches the server's strict check (which answers the exact message), not a regex here.
    const broken = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/1PP4PP/RNB1K1NR w KQkq - 4 4";
    assert.equal(PositionCreate.parse({ fen: broken }).fen, broken);
    assert.equal(PositionCreate.safeParse({ status: "archived" }).success, false, "archive is ADM-4b");
    assert.equal(PositionCreate.safeParse({ year: 1499 }).success, false);
    assert.deepEqual(PositionPatch.parse({ legendRef: null, year: null }), { legendRef: null, year: null });
  });

  it("rows and the dashboard parse realistic values", () => {
    assert.equal(
      AdminPositionRow.safeParse({
        ref: POS1, slug: "fischer-vs-spassky-reykjavik-1972-game-6", title: "The Sicilian that wasn't", event: "World Championship",
        legend: { ref: POS2, slug: "bobby-fischer", name: "Bobby Fischer", side: "w" }, year: 1972, status: "published",
        fen: "r1bq1rk1/p3bppp/1p2pn2/2pp4/2PP4/2N1PN2/PP3PPP/R2QKB1R w KQ - 0 9", sideToMove: "w", blurb: null, version: 1_793_563_200_000,
      }).success,
      true,
    );
    assert.equal(
      AdminMetrics.safeParse({
        users: { total: 104, week: 9 }, games: { total: 378, today: 4 }, members: { active: 41, pastDue: 2 },
        positions: { total: 3_641, drafts: 12 }, legends: { total: 51, needPortraits: 3 },
        tournaments: { total: 18, live: 1, upcoming: 2 }, asOf: "2026-11-02T18:00:00.000Z",
      }).success,
      true,
    );
    assert.equal(
      AdminHealth.safeParse({
        socket: { status: "unknown", gamesLive: null, sockets: null, loopLagP99Ms: null, outboxOldestMs: null, tournamentsActive: null, checkedAt: "2026-11-02T18:00:00.000Z" },
        analysis: { status: "normal", medianWaitSec: 12, queued: 3, oldestJobAgeSec: 40, checkedAt: "2026-11-02T18:00:00.000Z" },
      }).success,
      true,
    );
    assert.equal(
      ReportRow.safeParse({
        ref: POS1, targetType: "coach_message", targetRef: POS2, targetLabel: "Coach reply", reason: "text_wrong", note: null,
        reporter: null, status: "open", createdAt: "2026-11-02T18:00:00.000Z",
      }).success,
      true,
    );
  });

  it("an admin tournament detail may have a deleted host and a deleted position (null refs)", () => {
    assert.equal(
      AdminTournamentDetail.safeParse({
        ref: POS1, slug: "sunday-fischer-cup-7q2", name: "Sunday Fischer Cup", description: "", clock: "5+3", durationMinutes: 60,
        startsAt: "2026-11-02T19:00:00.000Z", maxParticipants: 32,
        positions: [{ ref: null, order: 0, label: "Fischer vs Spassky, Reykjavik 1972", fen: "8/8/8/8/8/8/8/K6k w - - 0 1" }],
        visibility: "invite", host: null, phase: "scheduled", players: 0, startedAt: null, endsAt: null, cancelledReason: null,
        url: "https://playchess.tech/t/sunday-fischer-cup-7q2", inviteUrl: "https://playchess.tech/join-tournament/7Q2KX9MD?i=k3m9x2.TQ4HZM",
        version: 1_793_563_200_000,
      }).success,
      true,
    );
  });

  it("suspend carries a reason of at most 200 characters", () => {
    assert.equal(SuspendUserBody.safeParse({ suspended: true, reason: "Repeated abuse in chat." }).success, true);
    assert.equal(SuspendUserBody.safeParse({ suspended: true, reason: "x".repeat(201) }).success, false);
  });
});
