// Settings › Account and the Delete account modal, pure rules (phase-10 plan §4.12, §4.13, §5.2, §5.5): the zod-free
// constants pinned to the contract, every export row state, the username hint for each availability answer, the
// modal's state machine and confirm hints, the step-up mapping, the email mask, and the plan copy.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DELETION_BLOCKERS, EXPORT_POLL_MS, type DeletionPreview, type ExportStatusDTO } from "@repo/contracts/http/account";
import { ACCOUNT_COPY as C, DELETE_COPY as D, DELETE_REFUND_NOTE, shortDate } from "./copy";
import {
  DELETE_BLOCKERS,
  EXPORT_FALLBACK,
  EXPORT_POLL,
  REVERIFICATION_HINT,
  canDelete,
  confirmHint,
  confirmMatch,
  cooldownUntil,
  deleteState,
  exportInFlight,
  exportRowView,
  isReverificationRequired,
  knownBlockers,
  maskAddress,
  nextAllowedFromError,
  queuedStatus,
  readyStatus,
  sameKey,
  usernameHint,
  passwordDescription,
} from "./model";

const NOW = new Date("2026-11-02T10:00:00.000Z");
const FMT = { timeZone: "UTC" };
const dto = (over: Partial<ExportStatusDTO>): ExportStatusDTO => ({
  ref: "cexport000000000000000001",
  status: "none",
  requestedAt: null,
  readyAt: null,
  expiresAt: null,
  nextAllowedAt: null,
  ...over,
});
const preview = (over: Partial<DeletionPreview> = {}): DeletionPreview => ({
  username: "Knight_Owl",
  emailMasked: "r••••@gmail.com",
  counts: { games: 412, mistakes: 41, linkedAccounts: 2 },
  membership: { active: false, inTrial: false, periodEnd: null, managedBy: null },
  blockers: [],
  ...over,
});

describe("contract pins (the client copies carry no zod)", () => {
  it("EXPORT_POLL equals EXPORT_POLL_MS and the blockers keep the contract's order", () => {
    assert.deepEqual({ ...EXPORT_POLL }, { ...EXPORT_POLL_MS });
    assert.deepEqual([...DELETE_BLOCKERS], [...DELETION_BLOCKERS]);
  });
  it("the poll schedule: 10 s first, 6 × 10 s, then 30 s, stopping after 30 min", () => {
    assert.equal(EXPORT_FALLBACK.delayMs, 10_000);
    assert.deepEqual(EXPORT_FALLBACK.stepsMs, [10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 30_000]);
    assert.equal(EXPORT_FALLBACK.stopAfterMs, 1_800_000);
  });
});

describe("export row", () => {
  it("none → Request export with the plan note, enabled", () => {
    const v = exportRowView(dto({ ref: null }), NOW, FMT);
    assert.deepEqual(v, { phase: "idle", label: C.requestExport, note: C.downloadNote, disabled: false, download: false });
  });
  it("queued and running → Preparing… disabled with the email note", () => {
    for (const status of ["queued", "running"] as const) {
      const v = exportRowView(dto({ status }), NOW, FMT);
      assert.equal(v.phase, "busy");
      assert.equal(v.label, "Preparing…");
      assert.equal(v.note, "Preparing a ZIP of your games (PGN) and settings. We will email a link within an hour.");
      assert.equal(v.disabled, true);
      assert.equal(exportInFlight(dto({ status })), true);
    }
    assert.equal(exportInFlight(dto({ status: "ready" })), false);
    assert.equal(exportInFlight(null), false);
  });
  it("ready → Download with the expiry date", () => {
    const v = exportRowView(dto({ status: "ready", expiresAt: "2026-11-09T10:00:00.000Z", nextAllowedAt: "2026-11-03T09:00:00.000Z" }), NOW, FMT);
    assert.equal(v.phase, "ready");
    assert.equal(v.download, true);
    assert.equal(v.note, "Your export is ready · Download (expires 9 Nov)");
  });
  it("a 429 or the row's next-allowed instant → disabled with the date; a past instant is ignored", () => {
    const limited = exportRowView(dto({ status: "expired" }), NOW, FMT, "2026-11-03T08:00:00.000Z");
    assert.equal(limited.phase, "cooldown");
    assert.equal(limited.disabled, true);
    assert.equal(limited.note, "Your last export expired. You can request another export on 3 Nov");
    const failed = exportRowView(dto({ status: "failed", nextAllowedAt: "2026-11-03T08:00:00.000Z" }), NOW, FMT);
    assert.equal(failed.note, "Your last export didn't finish. You can request another export on 3 Nov");
    const past = exportRowView(dto({ status: "failed", nextAllowedAt: "2026-11-01T08:00:00.000Z" }), NOW, FMT);
    assert.equal(past.phase, "idle");
    assert.equal(past.note, `Your last export didn't finish. ${C.downloadNote}`);
  });
  it("nextAllowedFromError prefers details, then Retry-After", () => {
    assert.equal(nextAllowedFromError({ nextAllowedAt: "2026-11-03T08:00:00.000Z" }, 10, NOW), "2026-11-03T08:00:00.000Z");
    assert.equal(nextAllowedFromError({}, 3600, NOW), "2026-11-02T11:00:00.000Z");
    assert.equal(nextAllowedFromError(undefined, undefined, NOW), null);
  });
  it("queued and ready transitions keep the export's ref; another export's frame is ignored", () => {
    assert.equal(queuedStatus(null, NOW).status, "queued");
    const q = dto({ status: "queued", requestedAt: NOW.toISOString() });
    const r = readyStatus(q, { jobRef: q.ref!, expiresAt: "2026-11-09T10:00:00.000Z" }, NOW)!;
    assert.equal(r.status, "ready");
    assert.equal(r.expiresAt, "2026-11-09T10:00:00.000Z");
    assert.equal(r.requestedAt, q.requestedAt);
    assert.equal(readyStatus(q, { jobRef: "cother0000000000000000001", expiresAt: "2026-11-09T10:00:00.000Z" }, NOW), null);
    assert.equal(readyStatus(undefined, { jobRef: "cx00000000000000000000001", expiresAt: "2026-11-09T10:00:00.000Z" }, NOW)!.status, "ready");
  });
});

describe("username hint", () => {
  it("format first (no request), then the availability answer in the plan's words", () => {
    assert.deepEqual(usernameHint("_x", "owl", undefined, FMT), { tone: "bad", text: "3–20 letters, numbers or underscores", canSave: false, check: false });
    assert.equal(usernameHint("", "owl", undefined, FMT).check, false);
    assert.equal(usernameHint("@owl", "owl", undefined, FMT).text, C.usernameSameAsNow);
    assert.deepEqual(usernameHint("new_owl", "owl", undefined, FMT), { tone: "neutral", text: "Checking…", canSave: false, check: true });
    assert.deepEqual(usernameHint("new_owl", "owl", { available: true }, FMT), { tone: "good", text: "Available", canSave: true, check: true });
    assert.equal(usernameHint("new_owl", "owl", { available: false, reason: "taken" }, FMT).text, "Taken");
    assert.equal(usernameHint("new_owl", "owl", { available: false, reason: "taken", suggestion: "new_owl_2" }, FMT).text, "Taken. Try new_owl_2.");
    assert.equal(usernameHint("admin", "owl", { available: false, reason: "reserved" }, FMT).text, "Reserved");
    assert.equal(
      usernameHint("new_owl", "owl", { available: false, reason: "cooldown", nextChangeAt: "2026-12-02T09:00:00.000Z" }, FMT).text,
      "You can change it again on 2 Dec",
    );
  });
  it("a case-only change keeps the key; the cooldown end only while in the future", () => {
    assert.equal(sameKey("OWL", "owl"), true);
    assert.equal(sameKey("owl2", "owl"), false);
    assert.equal(cooldownUntil("2026-12-02T09:00:00.000Z", NOW), "2026-12-02T09:00:00.000Z");
    assert.equal(cooldownUntil("2026-10-02T09:00:00.000Z", NOW), null);
    assert.equal(cooldownUntil(null, NOW), null);
  });
});

describe("delete modal", () => {
  it("confirm match is exact and case-sensitive, with the plan's three hints", () => {
    assert.equal(confirmMatch("", "Knight_Owl"), "empty");
    assert.equal(confirmMatch("knight_owl", "Knight_Owl"), "mismatch");
    assert.equal(confirmMatch("Knight_Owl", "Knight_Owl"), "match");
    assert.equal(confirmHint("empty"), "Case-sensitive, exactly as shown.");
    assert.equal(confirmHint("mismatch"), "Doesn't match yet. It is case-sensitive.");
    assert.equal(confirmHint("match"), "Matches. The button is now active.");
  });
  it("state machine: loading → default/active_sub → typed → deleting → deleted, error and load_error", () => {
    const base = { preview: preview(), previewError: false, match: "empty" as const, submitting: false, failed: false, deleted: false };
    assert.equal(deleteState({ ...base, preview: undefined }), "loading");
    assert.equal(deleteState({ ...base, preview: undefined, previewError: true }), "load_error");
    assert.equal(deleteState(base), "default");
    assert.equal(deleteState({ ...base, preview: preview({ membership: { active: true, inTrial: false, periodEnd: null, managedBy: "web" } }) }), "active_sub");
    assert.equal(deleteState({ ...base, match: "match" }), "typed");
    assert.equal(deleteState({ ...base, match: "match", preview: preview({ blockers: ["in_game"] }) }), "default");
    assert.equal(deleteState({ ...base, match: "match", submitting: true }), "deleting");
    assert.equal(deleteState({ ...base, match: "match", failed: true }), "error");
    assert.equal(deleteState({ ...base, deleted: true, submitting: true }), "deleted");
  });
  it("Delete is enabled only for an exact match without blockers, never while running", () => {
    assert.equal(canDelete("typed", preview(), "match"), true);
    assert.equal(canDelete("error", preview(), "match"), true);
    assert.equal(canDelete("default", preview(), "mismatch"), false);
    assert.equal(canDelete("default", preview({ blockers: ["last_admin"] }), "match"), false);
    assert.equal(canDelete("deleting", preview(), "match"), false);
    assert.equal(canDelete("loading", null, "match"), false);
  });
  it("known blockers in order; unknown reasons dropped; each has its banner copy", () => {
    assert.deepEqual(knownBlockers(["hosting_tournament", "in_game", "nope"]), ["in_game", "hosting_tournament"]);
    assert.equal(D.blocker.in_game, "Finish or resign your game first.");
    assert.equal(D.blocker.last_admin, "You are the last admin. Make someone else an admin first.");
    assert.equal(D.blocker.hosting_tournament, "You host an upcoming tournament. Cancel it or hand it over first.");
  });
  it("the server's 403 reverification_required maps to Clerk's step-up hint", () => {
    assert.equal(isReverificationRequired({ code: "reverification_required" }), true);
    assert.equal(isReverificationRequired({ code: "forbidden" }), false);
    assert.equal(REVERIFICATION_HINT.clerk_error.type, "forbidden");
    assert.equal(REVERIFICATION_HINT.clerk_error.reason, "reverification-error");
  });
});

describe("copy", () => {
  it("counts, the masked address, the deleted text and the refund note in one place", () => {
    assert.equal(D.games(412), "412 games and their coach reviews");
    assert.equal(D.games(1), "1 game and their coach reviews");
    assert.equal(D.mistakes(41_234), "41,234 positions in your Mistake Bank and your weakness profile");
    assert.equal(maskAddress("rohit.p@gmail.com"), "r••••@gmail.com");
    assert.equal(maskAddress(null), "");
    assert.equal(D.deleted("r••••@gmail.com"), "Your account is deleted. We have emailed a confirmation to r••••@gmail.com. Backups clear within 30 days.");
    assert.match(D.deleted(""), /^Your account is deleted\. We have emailed you a confirmation\./);
    assert.equal(D.activeSubNote, DELETE_REFUND_NOTE);
    assert.match(DELETE_REFUND_NOTE, /in the last 15 days\? Ask .+ for a refund first\.$/, "the Terms' money-back guarantee (verify-1 m18)");
    // Short enough for the delete dialog at 1280 × 800 @125 % (verify-2 M7: the longer note overflowed by 1 px).
    assert.ok(DELETE_REFUND_NOTE.length <= 100, `${DELETE_REFUND_NOTE.length} characters`);
    assert.doesNotMatch(DELETE_REFUND_NOTE, /no refund/i);
    assert.equal(C.usernameRow("knightowl_88"), "playchess.tech/@knightowl_88 · you can change it once every 30 days");
    assert.equal(C.resendIn(45), "Resend in 0:45");
    assert.equal(shortDate("2026-11-09T10:00:00.000Z", FMT), "9 Nov");
    assert.equal(shortDate("not a date", FMT), "");
  });

  it("the Password row says how the member signs in (verify-1 UI 6): Google only when there is a Google account", () => {
    assert.equal(passwordDescription(null), C.loadingClerk);
    assert.equal(passwordDescription({ passwordEnabled: true, googleMasked: null }), C.passwordSet);
    assert.equal(passwordDescription({ passwordEnabled: false, googleMasked: "r••••@gmail.com" }), "Not set. You sign in with Google.");
    assert.equal(passwordDescription({ passwordEnabled: false, googleMasked: null }), "Not set. You sign in with a code we email you.");
  });
});
