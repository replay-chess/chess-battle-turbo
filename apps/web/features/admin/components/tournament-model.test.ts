// The admin tournament form model (phase-12 plan §4.13, §4.14): zone-aware start, defaults, the four validation errors
// and the note, the request bodies, the list's Starts column and row actions. Pure; node:test via tsx.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ADMIN_FORM_COPY, TournamentCreate, TournamentPatch, type AdminTournamentDetail } from "@repo/contracts/http/admin";
import {
  createBodyOf,
  defaultFormState,
  defaultStartIso,
  duplicateFormState,
  formatStartLong,
  formatStartShort,
  formStateOfDetail,
  invalidFields,
  isoToLocal,
  localToIso,
  moveItem,
  openPathOf,
  patchBodyOf,
  pickLabelOf,
  previewLine,
  rowActionsOf,
  serverFieldErrors,
  statusNote,
  validateForm,
  type TournamentFormState,
} from "./tournament-model";

const NOW = Date.parse("2026-11-02T18:52:00Z");
const LONDON = "Europe/London";
const KOLKATA = "Asia/Kolkata";
const NY = "America/New_York";

function filled(over: Partial<TournamentFormState> = {}): TournamentFormState {
  return {
    name: "Sunday Fischer Cup",
    description: "Five Fischer positions, one per round of the arena.",
    clock: "5+3",
    durationMinutes: 30,
    start: isoToLocal(NOW + 12 * 60_000, LONDON),
    maxPlayers: "8",
    positions: [
      { ref: "cposa00000000000000000001", label: "Byrne vs Fischer, 1956", fen: "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17" },
      { ref: "cposa00000000000000000002", label: "Opera Game, 1858", fen: "4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16" },
    ],
    visibility: "invite",
    ...over,
  };
}

describe("zone-aware start", () => {
  test("a datetime-local value is read in the admin's zone, not the browser's", () => {
    assert.equal(localToIso("2026-11-02T19:00", LONDON), "2026-11-02T19:00:00.000Z");
    assert.equal(localToIso("2026-11-02T19:00", KOLKATA), "2026-11-02T13:30:00.000Z");
    assert.equal(localToIso("2026-07-02T19:00", LONDON), "2026-07-02T18:00:00.000Z");
    assert.equal(isoToLocal("2026-11-02T13:30:00.000Z", KOLKATA), "2026-11-02T19:00");
  });

  test("empty, malformed and impossible values are null", () => {
    for (const v of ["", "tomorrow", "2026-13-01T10:00", "2026-11-02T25:00", "2026-11-02"]) assert.equal(localToIso(v, LONDON), null, v);
  });

  test("an unknown zone falls back to UTC", () => {
    assert.equal(localToIso("2026-11-02T19:00", "Mars/Olympus"), "2026-11-02T19:00:00.000Z");
  });

  test("the default start is the next round hour at least 10 minutes away", () => {
    assert.equal(defaultStartIso(NOW, LONDON), "2026-11-02T20:00:00.000Z"); // 18:52 → 19:00 is only 8 min away
    assert.equal(defaultStartIso(Date.parse("2026-11-02T18:40:00Z"), LONDON), "2026-11-02T19:00:00.000Z");
    assert.equal(defaultStartIso(Date.parse("2026-11-02T18:50:00Z"), LONDON), "2026-11-02T19:00:00.000Z"); // exactly 10 min
    // A half-hour zone: round in local time (19:00 IST = 13:30 UTC).
    assert.equal(defaultStartIso(Date.parse("2026-11-02T13:05:00Z"), KOLKATA), "2026-11-02T13:30:00.000Z");
  });

  test("the long and short readings", () => {
    assert.equal(formatStartLong("2026-11-02T19:00:00Z", LONDON), "Mon 2 Nov 2026 · 19:00");
    assert.equal(formatStartShort("2026-11-02T19:00:00Z", NOW, LONDON), "Today 19:00");
    assert.equal(formatStartShort("2026-11-03T19:30:00Z", NOW, LONDON), "Tomorrow 19:30");
    assert.equal(formatStartShort("2026-11-08T19:00:00Z", NOW, LONDON), "Sun 8 Nov 19:00");
    assert.equal(formatStartShort("2026-10-25T18:00:00Z", NOW, LONDON), "25 Oct");
    assert.equal(formatStartShort("2025-10-25T18:00:00Z", NOW, LONDON), "25 Oct 2025");
    // The day boundary is the admin's: 23:30 in New York on 1 Nov is 03:30 UTC on 2 Nov.
    assert.equal(formatStartShort("2026-11-02T03:30:00Z", Date.parse("2026-11-01T20:00:00Z"), NY), "Today 22:30");
  });
});

describe("defaults", () => {
  test("5+3, 60 min, max 32, next round hour, Everyone, nothing picked", () => {
    const s = defaultFormState(NOW, LONDON, 64);
    assert.deepEqual(s, { name: "", description: "", clock: "5+3", durationMinutes: 60, start: "2026-11-02T20:00", maxPlayers: "32", positions: [], visibility: "public" });
  });
  test("the default max never exceeds the cap", () => {
    assert.equal(defaultFormState(NOW, LONDON, 16).maxPlayers, "16");
  });
});

describe("validation", () => {
  const opts = { nowMs: NOW, timeZone: LONDON, cap: 64 };

  test("a filled form is valid and reads 'Ready to publish.'", () => {
    const errors = validateForm(filled(), opts);
    assert.deepEqual(errors, {});
    assert.equal(statusNote(invalidFields(errors).length, false), "Ready to publish.");
    assert.equal(statusNote(0, true), "Published.");
  });

  test("the empty submit: four errors with the plan's copy and '4 fields need attention.'", () => {
    const errors = validateForm(filled({ name: "  ", start: "", maxPlayers: "", positions: [] }), opts);
    assert.deepEqual(errors, {
      name: "Give the tournament a name.",
      startsAt: "That time has passed. Pick a start at least 10 minutes from now.",
      maxParticipants: "Between 2 and 64.",
      positionRefs: "Pick at least one position.",
    });
    assert.deepEqual(invalidFields(errors), ["name", "startsAt", "maxParticipants", "positionRefs"]);
    assert.equal(statusNote(4, false), "4 fields need attention.");
    assert.equal(statusNote(1, false), "1 field needs attention.");
  });

  test("start: past, under 10 minutes, and beyond 60 days", () => {
    assert.equal(validateForm(filled({ start: isoToLocal(NOW + 9 * 60_000, LONDON) }), opts).startsAt, ADMIN_FORM_COPY.tournamentStartPast);
    assert.equal(validateForm(filled({ start: isoToLocal(NOW - 60_000, LONDON) }), opts).startsAt, ADMIN_FORM_COPY.tournamentStartPast);
    assert.equal(validateForm(filled({ start: isoToLocal(NOW + 61 * 86_400_000, LONDON) }), opts).startsAt, ADMIN_FORM_COPY.tournamentStartTooFar);
  });

  test("max players: 2…cap, integers only; on an edit, at least the players already in", () => {
    for (const v of ["1", "65", "2.5", "abc", "-3"]) assert.equal(validateForm(filled({ maxPlayers: v }), opts).maxParticipants, "Between 2 and 64.", v);
    assert.equal(validateForm(filled({ maxPlayers: "64" }), opts).maxParticipants, undefined);
    assert.equal(validateForm(filled({ maxPlayers: "4" }), { ...opts, players: 6 }).maxParticipants, "Between 6 and 64.");
  });

  test("name and description limits", () => {
    assert.equal(validateForm(filled({ name: "x".repeat(101) }), opts).name, ADMIN_FORM_COPY.tournamentNameLong);
    assert.equal(validateForm(filled({ description: "x".repeat(281) }), opts).description, ADMIN_FORM_COPY.tournamentDescription);
  });

  test("at most 10 positions", () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ ref: `cpos${String(i).padStart(21, "0")}`, label: `P${i}`, fen: "8/8/8/8/8/8/8/8 w - - 0 1" }));
    assert.equal(validateForm(filled({ positions: many }), opts).positionRefs, ADMIN_FORM_COPY.tournamentPositionsMax);
  });

  test("server field errors land on the same fields", () => {
    assert.deepEqual(serverFieldErrors({ startsAt: "That time has passed.", "positionRefs.0": "Pick published positions only.", cursor: "x" }), {
      startsAt: "That time has passed.",
      positionRefs: "Pick published positions only.",
    });
  });
});

describe("request bodies", () => {
  test("ADM-8b body passes the contract schema", () => {
    const body = createBodyOf(filled(), LONDON);
    const parsed = TournamentCreate.safeParse(body);
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
    assert.deepEqual(body.positionRefs, ["cposa00000000000000000001", "cposa00000000000000000002"]);
    assert.equal(body.startsAt, new Date(NOW + 12 * 60_000 - (NOW % 60_000)).toISOString());
    assert.equal(body.visibility, "invite");
  });

  const detail: AdminTournamentDetail = {
    ref: "ctour000000000000000000001",
    slug: "sunday-fischer-cup-4yp",
    name: "Sunday Fischer Cup",
    description: "",
    clock: "5+3",
    durationMinutes: 60,
    startsAt: "2026-11-08T19:00:00.000Z",
    maxParticipants: 32,
    positions: [
      { ref: "cposa00000000000000000002", order: 1, label: "Opera Game, 1858", fen: "8/8/8/8/8/8/8/8 w - - 0 1" },
      { ref: "cposa00000000000000000001", order: 0, label: "Byrne vs Fischer, 1956", fen: "8/8/8/8/8/8/8/8 w - - 0 1" },
      { ref: null, order: 2, label: "Removed, 1900", fen: "8/8/8/8/8/8/8/8 w - - 0 1" },
    ],
    visibility: "public",
    host: null,
    phase: "scheduled",
    players: 3,
    startedAt: null,
    endsAt: null,
    cancelledReason: null,
    url: "https://example.test/t/sunday-fischer-cup-4yp",
    inviteUrl: "https://example.test/join-tournament/ABCDEFGH",
    version: 1_793_000_000_000,
  };

  test("the edit state keeps the position order; an unchanged form patches nothing", () => {
    const s = formStateOfDetail(detail, LONDON);
    assert.deepEqual(s.positions.map((p) => p.label), ["Byrne vs Fischer, 1956", "Opera Game, 1858", "Removed, 1900"]);
    assert.equal(s.start, "2026-11-08T19:00");
    assert.deepEqual(patchBodyOf(s, s, LONDON), {});
  });

  test("the patch carries only what changed and passes the contract schema", () => {
    const before = formStateOfDetail(detail, LONDON);
    const after = { ...before, name: "Sunday Fischer Cup II", start: "2026-11-08T20:30", positions: moveItem(before.positions, 1, -1) };
    const patch = patchBodyOf(before, after, LONDON);
    assert.deepEqual(patch, {
      name: "Sunday Fischer Cup II",
      startsAt: "2026-11-08T20:30:00.000Z",
      positionRefs: ["cposa00000000000000000002", "cposa00000000000000000001"],
    });
    assert.ok(TournamentPatch.safeParse(patch).success);
  });

  test("a duplicate keeps the source, takes a new start and drops removed positions", () => {
    const d = duplicateFormState(detail, NOW, LONDON, 16);
    assert.equal(d.start, "2026-11-02T20:00");
    assert.equal(d.maxPlayers, "16");
    assert.equal(d.positions.length, 2);
    assert.equal(d.name, detail.name);
  });
});

describe("list helpers", () => {
  test("preview line", () => {
    assert.equal(previewLine(filled({ durationMinutes: 60, maxPlayers: "32" })), "Blitz 5+3 · 60-minute arena · up to 32 players · 2 positions");
    assert.equal(previewLine(filled({ clock: "10+0", positions: [filled().positions[0]!] })).split(" · ")[0], "Rapid 10+0");
    assert.match(previewLine(filled({ clock: "10+0", positions: [filled().positions[0]!] })), /1 position$/);
  });

  test("pick label", () => {
    assert.equal(pickLabelOf({ title: "Byrne vs Fischer", event: "New York", year: 1956, legend: null }), "Byrne vs Fischer");
    assert.equal(pickLabelOf({ title: null, event: "Rosenwald", year: 1956, legend: { name: "Bobby Fischer" } }), "Bobby Fischer, Rosenwald 1956");
    assert.equal(pickLabelOf({ title: " ", event: null, year: null, legend: null }), "Untitled position");
  });

  test("moveItem", () => {
    assert.deepEqual(moveItem([1, 2, 3], 0, -1), [1, 2, 3]);
    assert.deepEqual(moveItem([1, 2, 3], 2, 1), [1, 2, 3]);
    assert.deepEqual(moveItem([1, 2, 3], 1, 1), [1, 3, 2]);
  });

  test("open path and row actions per phase", () => {
    assert.equal(openPathOf({ slug: "october-kasparov-open-6tt", phase: "completed" }), "/t/october-kasparov-open-6tt/results");
    assert.equal(openPathOf({ slug: "friday-opera-arena-txc", phase: "live" }), "/t/friday-opera-arena-txc");
    assert.deepEqual(rowActionsOf({ phase: "scheduled", players: 0 }), { edit: true, start: false, end: false, cancel: true, cancelNeedsVerification: false });
    assert.deepEqual(rowActionsOf({ phase: "lobby", players: 3 }), { edit: true, start: true, end: false, cancel: true, cancelNeedsVerification: true });
    assert.deepEqual(rowActionsOf({ phase: "live", players: 9 }), { edit: false, start: false, end: true, cancel: true, cancelNeedsVerification: true });
    for (const phase of ["completed", "cancelled"]) {
      const a = rowActionsOf({ phase, players: 4 });
      assert.equal(a.edit || a.start || a.end || a.cancel, false, phase);
    }
  });
});
