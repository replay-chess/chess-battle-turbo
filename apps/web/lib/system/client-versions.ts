// The native app versions this server serves (docs/native R10, 01-http-api.md A1; contract ClientVersions). Per
// platform and field, the Edge Config store `replay-ops` key `clients` wins over the environment:
//
//   Edge Config  clients: { "ios": { "min": "1.2.0", "latest": "1.4.0" }, "android": { … } }   (no deploy needed)
//   env          NATIVE_IOS_MIN_VERSION, NATIVE_IOS_LATEST_VERSION, NATIVE_ANDROID_MIN_VERSION, NATIVE_ANDROID_LATEST_VERSION
//
// A `null` in the store clears the env value. Anything that is not `<major>.<minor>.<patch>` is ignored, so a typo never
// locks an app out. Nothing set (the default) = no check and nothing offered. The store page comes from
// IOS_APP_STORE_ID (the numeric App Store id) and ANDROID_PACKAGE.
import { ClientVersion, type ClientVersionInfo, type ClientVersions } from "@repo/contracts/http/system";
import type { NativePlatform } from "@/lib/api/native-client";
import { getOps, type Ops } from "./ops";

type Env = Readonly<Record<string, string | undefined>>;

const versionOf = (raw: unknown): string | null => {
  const parsed = ClientVersion.safeParse(typeof raw === "string" ? raw.trim() : raw);
  return parsed.success ? parsed.data : null;
};

/** The store page of a platform, or null while its id is not configured. */
export function storeUrlOf(platform: NativePlatform, env: Env): string | null {
  if (platform === "ios") {
    const id = env.IOS_APP_STORE_ID?.trim();
    return id && /^\d{6,12}$/.test(id) ? `https://apps.apple.com/app/id${id}` : null;
  }
  const pkg = env.ANDROID_PACKAGE?.trim();
  return pkg && /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)
    ? `https://play.google.com/store/apps/details?id=${pkg}`
    : null;
}

/** One field: the store's value when it names the field (null clears it), else the env value. */
function pick(store: unknown, platform: NativePlatform, field: "min" | "latest", envValue: string | undefined): string | null {
  const row = store && typeof store === "object" ? (store as Record<string, unknown>)[platform] : undefined;
  if (row && typeof row === "object" && field in row) {
    const raw = (row as Record<string, unknown>)[field];
    if (raw === null) return null;
    const version = versionOf(raw);
    if (version) return version;
  }
  return versionOf(envValue);
}

/** The versions from the store's `clients` value and the environment (pure). */
export function clientVersionsOf(store: unknown, env: Env): ClientVersions {
  const info = (platform: NativePlatform, min: string | undefined, latest: string | undefined): ClientVersionInfo => ({
    min: pick(store, platform, "min", min),
    latest: pick(store, platform, "latest", latest),
    storeUrl: storeUrlOf(platform, env),
  });
  return {
    ios: info("ios", env.NATIVE_IOS_MIN_VERSION, env.NATIVE_IOS_LATEST_VERSION),
    android: info("android", env.NATIVE_ANDROID_MIN_VERSION, env.NATIVE_ANDROID_LATEST_VERSION),
  };
}

export type ClientVersionDeps = { ops: () => Promise<Pick<Ops, "clients">>; env: () => Env };

const defaultDeps: ClientVersionDeps = { ops: getOps, env: () => process.env };

/** The current versions. Never throws: a failed ops read leaves the env values. */
export async function getClientVersions(deps: ClientVersionDeps = defaultDeps): Promise<ClientVersions> {
  let store: unknown;
  try {
    store = (await deps.ops()).clients;
  } catch {
    store = undefined;
  }
  return clientVersionsOf(store, deps.env());
}
