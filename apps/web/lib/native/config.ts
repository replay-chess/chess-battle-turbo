// The native apps' public ids, read from the environment (docs/native R2, 10-play-tournaments-social.md §9.5, §11.2).
// None is a secret (they are in every store listing), none has a default: unset = the feature that needs it is off.
//
//   IOS_APP_ID           `<Apple team id>.<bundle id>`, e.g. ABCDE12345.tech.playchess.app (Apple association file)
//   ANDROID_PACKAGE      the applicationId (Digital Asset Links file, the Play store link)
//   ANDROID_CERT_SHA256  comma list of signing certificate SHA-256 fingerprints, `AA:BB:…` (Play's signing key, and the
//                        upload or debug key where a build signed with it must open links)
//   NATIVE_APP_IDS       comma list of the bundle ids and applicationIds whose push tokens this deployment accepts
//
// A value of the wrong shape is ignored, so a typo turns the feature off instead of publishing a broken file.
type Env = Readonly<Record<string, string | undefined>>;

const IOS_APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9][A-Za-z0-9.-]{1,150}$/;
const ANDROID_PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const APP_ID = /^[A-Za-z0-9._-]{3,120}$/;

const list = (raw: string | undefined) =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export function iosAppId(env: Env = process.env): string | null {
  const v = env.IOS_APP_ID?.trim();
  return v && IOS_APP_ID.test(v) ? v : null;
}

export function androidPackage(env: Env = process.env): string | null {
  const v = env.ANDROID_PACKAGE?.trim();
  return v && ANDROID_PACKAGE.test(v) ? v : null;
}

/** Upper-case, colon-separated fingerprints; malformed entries are dropped. */
export function androidCertFingerprints(env: Env = process.env): string[] {
  return [...new Set(list(env.ANDROID_CERT_SHA256).map((s) => s.toUpperCase()).filter((s) => FINGERPRINT.test(s)))];
}

/** The app ids whose push tokens are accepted; empty = native push is not configured here. */
export function nativeAppIds(env: Env = process.env): ReadonlySet<string> {
  return new Set(list(env.NATIVE_APP_IDS).filter((s) => APP_ID.test(s)));
}
