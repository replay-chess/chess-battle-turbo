// The native apps' client header (docs/native R10, 01-http-api.md A1):
//
//   x-rc-client: ios/1.4.2 (231)        x-rc-client: android/1.4.2 (231)
//
// The apps send it on every request from the first build. The web never does, so nothing here can change the web: no
// header, or one that is not exactly this shape, reads as "not a native client". The header is a claim, not a proof:
// use it to ask a native app for more (the minimum version, the AI permission), never to allow it more.
export const CLIENT_HEADER = "x-rc-client";

export const NATIVE_PLATFORMS = ["ios", "android"] as const;
export type NativePlatform = (typeof NATIVE_PLATFORMS)[number];

export type NativeClient = {
  platform: NativePlatform;
  /** `<major>.<minor>.<patch>`; a pre-release suffix (`1.4.0-beta.2`) is dropped. */
  version: string;
  build: number | null;
};

const HEADER = /^(ios|android)\/(\d{1,4}\.\d{1,4}\.\d{1,4})(?:[-+][0-9A-Za-z.+-]{1,40})?(?: \((\d{1,10})\))?$/;

type HeaderSource = { get(name: string): string | null };

/** The native client a request names, or null (the web, scripts, a malformed value). */
export function nativeClientOf(headers: HeaderSource): NativeClient | null {
  const raw = headers.get(CLIENT_HEADER)?.trim();
  if (!raw) return null;
  const m = HEADER.exec(raw);
  if (!m) return null;
  return { platform: m[1] as NativePlatform, version: m[2]!, build: m[3] ? Number(m[3]) : null };
}

/** -1 | 0 | 1 by major, minor, patch (numbers, so 1.10.0 is above 1.9.0). */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * A request of the native apps' kind: a Clerk token in `Authorization` and no Clerk session cookie. A browser session
 * always carries the cookie, so this is never true for the website (with or without `x-rc-client`).
 */
export function isBearerOnly(headers: HeaderSource): boolean {
  if (!/^Bearer\s+\S/i.test(headers.get("authorization") ?? "")) return false;
  const names = (headers.get("cookie") ?? "").split(";").map((part) => part.split("=", 1)[0]!.trim());
  return !names.some((name) => name === "__session" || name.startsWith("__session_"));
}
