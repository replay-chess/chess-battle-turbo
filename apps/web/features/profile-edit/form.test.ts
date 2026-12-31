// Profile edit form rules (phase-10 plan §4.4, §8.16): validation messages, the changed-fields PATCH, the footer state.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MSG } from "@repo/contracts/http/profile.rules";
import { demoMyProfile } from "../profile/fixtures";
import { checkPicked, coverCrop } from "./avatar";
import { changedFieldNames, COUNTRY_CODES, countryOptions, draftOf, errorsOf, FOOTER, patchOf, stateOf } from "./form";

describe("profile edit form", () => {
  it("field errors use the board copy", () => {
    const d = draftOf(demoMyProfile());
    assert.deepEqual(errorsOf({ ...d, displayName: "Al" }), { displayName: MSG.nameShort });
    assert.deepEqual(errorsOf({ ...d, displayName: "A".repeat(25) }), { displayName: MSG.nameLong });
    assert.deepEqual(errorsOf({ ...d, displayName: "Owl <3" }), { displayName: MSG.nameChars });
    assert.deepEqual(errorsOf({ ...d, bio: "x".repeat(161) }), { bio: MSG.bioLong });
    assert.deepEqual(errorsOf({ ...d, bio: "see https://example.com" }), { bio: MSG.bioLink });
    assert.deepEqual(errorsOf(d), {});
    const stored = { ...demoMyProfile(), displayName: "knightowl_88" };
    assert.deepEqual(errorsOf(draftOf(stored), stored), {}, "an unchanged account name is not re-validated");
    assert.deepEqual(errorsOf({ ...draftOf(stored), displayName: "kn" }, stored), { displayName: MSG.nameShort });
  });

  it("the PATCH carries only what changed (normalised), and null when nothing did", () => {
    const p = demoMyProfile();
    const d = draftOf(p);
    assert.equal(patchOf(p, d), null);
    assert.deepEqual(patchOf(p, { ...d, displayName: "  Knight   Owl  " }), null, "normalising to the same name is no change");
    assert.deepEqual(patchOf(p, { ...d, bio: "", visibility: "private" }), { bio: null, visibility: "private" });
    assert.deepEqual(patchOf(p, { ...d, avatar: { kind: "upload", key: "avatars/cx/1.webp", previewUrl: "u" } }), { avatar: { kind: "upload", key: "avatars/cx/1.webp" } });
    assert.equal(patchOf(p, { ...d, avatar: { kind: "initials" } }), null, "already initials");
    assert.deepEqual(patchOf({ ...p, avatarUrl: "https://m/x.webp" }, { ...d, avatar: { kind: "initials" } }), { avatar: { kind: "initials" } });
    assert.deepEqual(changedFieldNames({ bio: null, visibility: "private" }), ["bio", "visibility"]);
    // regression: profile-edit-country-event (QA): the body's countryCode is reported as the registry's `country`.
    assert.deepEqual(changedFieldNames({ countryCode: "IN", displayName: "Patient Owl" }), ["country", "displayName"]);
  });

  it("the footer state: saving and uploading win; invalid beats dirty", () => {
    const base = { dirty: false, errors: {}, uploading: false, uploadError: false, saving: false, saved: false, failed: false };
    assert.equal(stateOf(base), "default");
    assert.equal(stateOf({ ...base, dirty: true }), "dirty");
    assert.equal(stateOf({ ...base, dirty: true, errors: { bio: "x" } }), "invalid");
    assert.equal(stateOf({ ...base, dirty: true, uploading: true }), "uploading");
    assert.equal(stateOf({ ...base, saving: true, uploading: true }), "saving");
    assert.equal(stateOf({ ...base, saved: true }), "saved");
    assert.equal(stateOf({ ...base, failed: true, dirty: true }), "error");
    assert.equal(FOOTER.default, "No changes yet.");
    assert.equal(FOOTER.invalid, "Fix the highlighted fields to save.");
  });

  it("avatar checks and the cover crop", () => {
    assert.equal(checkPicked({ type: "image/heic", size: 100 })?.message, MSG.avatarType);
    assert.equal(checkPicked({ type: "image/png", size: 4.2 * 1_048_576 })?.message, "That file is 4.2 MB. Use a PNG or JPG under 2 MB.");
    assert.equal(checkPicked({ type: "image/jpeg", size: 300_000 }), null);
    assert.deepEqual(coverCrop(800, 600), { sx: 100, sy: 0, side: 600 });
    assert.deepEqual(coverCrop(600, 900), { sx: 0, sy: 150, side: 600 });
  });

  it("the country list is ISO 3166-1 alpha-2 and sorted by name", () => {
    assert.ok(COUNTRY_CODES.every((c) => /^[A-Z]{2}$/.test(c)));
    assert.equal(new Set(COUNTRY_CODES).size, COUNTRY_CODES.length);
    const opts = countryOptions("en");
    assert.equal(opts.length, COUNTRY_CODES.length);
    assert.ok(opts.some(([c, n]) => c === "IN" && n === "India"));
    for (let i = 1; i < opts.length; i++) assert.ok(opts[i - 1]![1].localeCompare(opts[i]![1], "en") <= 0);
  });
});
