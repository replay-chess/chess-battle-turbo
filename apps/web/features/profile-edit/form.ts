// Profile edit form rules (phase-10 plan §4.4, §5.2 "Profile edit", §8.16): the draft, its validation with the zod-free
// rules of CT/http/profile.rules.ts (AP-12: no zod in this page's bundle), the PATCH body of the changed fields only,
// and the footer note per state. Pure; no React.
import type { MyProfile, UpdateProfileInput } from "@repo/contracts/http/profile";
import { checkBio, checkDisplayName, normaliseBio, normaliseDisplayName } from "@repo/contracts/http/profile.rules";

export type AvatarDraft = { kind: "keep" } | { kind: "upload"; key: string; previewUrl: string } | { kind: "initials" };

export type EditDraft = {
  displayName: string;
  bio: string;
  countryCode: string | null;
  visibility: "public" | "private";
  avatar: AvatarDraft;
};

export type EditState = "default" | "dirty" | "invalid" | "uploading" | "upload_error" | "saving" | "saved" | "error";

export function draftOf(p: MyProfile): EditDraft {
  return { displayName: p.displayName, bio: p.bio ?? "", countryCode: p.countryCode, visibility: p.visibility, avatar: { kind: "keep" } };
}

export type FieldErrors = { displayName?: string; bio?: string };

/**
 * Field errors. With `initial`, a field is checked only once it differs from the stored value: a member whose shown name
 * is still the account name (no display name set, e.g. "knightowl_88") must not open the form already invalid.
 */
export function errorsOf(d: EditDraft, initial?: Pick<MyProfile, "displayName" | "bio">): FieldErrors {
  const out: FieldErrors = {};
  const nameChanged = !initial || normaliseDisplayName(d.displayName) !== initial.displayName;
  const bioChanged = !initial || (normaliseBio(d.bio) || null) !== initial.bio;
  const name = nameChanged ? checkDisplayName(d.displayName) : null;
  if (name) out.displayName = name;
  const bio = bioChanged ? checkBio(d.bio) : null;
  if (bio) out.bio = bio;
  return out;
}

export function hasErrors(e: FieldErrors): boolean {
  return Boolean(e.displayName || e.bio);
}

/** The changed fields as ME-6b's body, or null when nothing changed. */
export function patchOf(initial: MyProfile, d: EditDraft): UpdateProfileInput | null {
  const out: Record<string, unknown> = {};
  const name = normaliseDisplayName(d.displayName);
  if (name !== initial.displayName) out.displayName = name;
  const bio = normaliseBio(d.bio);
  if ((bio || null) !== initial.bio) out.bio = bio || null;
  if (d.countryCode !== initial.countryCode) out.countryCode = d.countryCode;
  if (d.visibility !== initial.visibility) out.visibility = d.visibility;
  if (d.avatar.kind === "upload") out.avatar = { kind: "upload", key: d.avatar.key };
  if (d.avatar.kind === "initials" && initial.avatarUrl !== null) out.avatar = { kind: "initials" };
  return Object.keys(out).length ? (out as UpdateProfileInput) : null;
}

/** The changed field names (telemetry `profile_edit_saved {fields}`: names only, never values). */
/** The analytics names of the editable fields (`PROFILE_EDIT_FIELDS`): the body's `countryCode` is `country`. */
const FIELD_EVENT_NAME: Record<keyof UpdateProfileInput, "displayName" | "bio" | "country" | "visibility" | "avatar"> = {
  displayName: "displayName",
  bio: "bio",
  countryCode: "country",
  visibility: "visibility",
  avatar: "avatar",
};

export function changedFieldNames(patch: UpdateProfileInput | null): ("displayName" | "bio" | "country" | "visibility" | "avatar")[] {
  return patch ? (Object.keys(patch) as (keyof UpdateProfileInput)[]).map((k) => FIELD_EVENT_NAME[k]) : [];
}

export const FOOTER: Record<EditState, string> = {
  default: "No changes yet.",
  dirty: "You have unsaved changes.",
  invalid: "Fix the highlighted fields to save.",
  uploading: "Uploading your photo.",
  upload_error: "You have unsaved changes.",
  saving: "Saving…",
  saved: "All changes saved.",
  error: "Couldn't save your changes. Nothing was lost.",
};

/** The state the footer shows (the upload and save phases win over the field state). */
export function stateOf(input: { dirty: boolean; errors: FieldErrors; uploading: boolean; uploadError: boolean; saving: boolean; saved: boolean; failed: boolean }): EditState {
  if (input.saving) return "saving";
  if (input.uploading) return "uploading";
  if (input.failed) return "error";
  if (input.uploadError) return "upload_error";
  if (hasErrors(input.errors)) return "invalid";
  if (input.dirty) return "dirty";
  if (input.saved) return "saved";
  return "default";
}

/** ISO 3166-1 alpha-2 codes (names come from Intl.DisplayNames at render). */
export const COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH " +
  "CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN " +
  "GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI " +
  "LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM " +
  "PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD " +
  "TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");

/** `[code, name]` sorted by name in the viewer's language (falls back to the code). */
export function countryOptions(locale = "en"): [string, string][] {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale], { type: "region" });
  } catch {
    names = null;
  }
  return COUNTRY_CODES.map((c): [string, string] => [c, names?.of(c) ?? c]).sort((a, b) => a[1].localeCompare(b[1], locale));
}
