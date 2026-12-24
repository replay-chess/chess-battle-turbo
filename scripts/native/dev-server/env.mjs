// The environment of the local native backend. Secrets come from the main checkout's .env.development.local and stay in
// this process and its children: never printed, logged or written.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../../..");
export const WEB_DIR = path.join(ROOT, "apps/web");
export const PORT = 3100;
export const NEXT_PORT = 3101;
export const DEV_SITE = "https://replay-chess-dev-replaychess007-1069.vercel.app";
export const DEV_SOCKET = "wss://ws-dev.80-225-200-210.sslip.io";
const ENV_FILE = "/Users/rohitpandit/open_source/chess-battle-turbo/apps/web/.env.development.local";
/** Host of the Neon `dev` branch, the rule of packages/db/prisma/seed-guards.ts and of the rig. */
const DEV_DB_HOST = /^ep-fancy-dust-b8b3dp81(-pooler)?\.c-14\.us-east-1\.aws\.neon\.tech$/;

const APP_ID = "tech.playchess.app";

/** Every key of lib/flags/registry, on. The deployed dev site has the same ones on, except account-v3 and launch-edge. */
function allFlagsOn() {
  const dir = path.join(WEB_DIR, "lib/flags/registry");
  const keys = readdirSync(dir)
    .filter((f) => /^p\d+\.ts$/.test(f))
    .flatMap((f) => [...readFileSync(path.join(dir, f), "utf8").matchAll(/^\s+"?([a-z][a-z0-9-]*)"?: \{ default:/gm)].map((m) => m[1]));
  if (!keys.includes("account-v3") || !keys.includes("launch-edge")) throw new Error("cannot read the flags registry");
  return keys.map((k) => `${k}:on`).join(",");
}

/** SHA-256 of this Mac's Android debug key (public, password "android"), so /.well-known/assetlinks.json answers. */
function debugCertSha256() {
  try {
    const out = execFileSync(
      "/opt/homebrew/opt/openjdk@21/bin/keytool",
      ["-list", "-v", "-keystore", path.join(homedir(), ".android/debug.keystore"), "-alias", "androiddebugkey", "-storepass", "android"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return /SHA256: ([0-9A-F:]{95})/.exec(out)?.[1] ?? "";
  } catch {
    return "";
  }
}

export function loadEnv(distDir) {
  const { parse } = createRequire(path.join(WEB_DIR, "package.json"))("dotenv");
  const file = parse(readFileSync(ENV_FILE, "utf8"));
  for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
    let host = "";
    try {
      host = new URL(file[name]).hostname;
    } catch {
      // reported below, without the value
    }
    if (!DEV_DB_HOST.test(host)) throw new Error(`refusing: ${name} is not the Neon dev branch`);
  }
  if (!file.CLERK_SECRET_KEY?.startsWith("sk_test_")) throw new Error("refusing: CLERK_SECRET_KEY is not a development key");

  // Nothing of the caller's shell reaches the server, except what a process needs to run.
  const base = Object.fromEntries(["PATH", "HOME", "USER", "SHELL", "TMPDIR", "LANG"].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
  return {
    ...base,
    ...file,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_DIST_DIR: distDir,
    APP_ENV: "dev",
    NEXT_PUBLIC_APP_ENV: "dev",
    ALLOW_TEST_HOOKS: "1",
    // Links in answers (challenges, shares) must open the apps, and those claim the dev host. The database is shared.
    NEXT_PUBLIC_SITE_URL: DEV_SITE,
    NEXT_PUBLIC_WEBSOCKET_URL: DEV_SOCKET,
    // This server has no key of the dev box, so it cannot wake the worker (front.mjs sends such calls to the dev site).
    ANALYSIS_WORKER_URL: "",
    PUZZLE_SHARD_BASE_URL: `http://127.0.0.1:${PORT}/puzzles`,
    CHESSCOM_API_BASE: "https://api.chess.com",
    LICHESS_BASE_URL: "https://lichess.org",

    FLAGS_OVERRIDE: allFlagsOn(),
    BILLING_PAYWALL: "on",
    LEARN_PUBLIC_V3: "on",
    NEXT_PUBLIC_PUBLIC_V3: "on",
    NEXT_PUBLIC_CONSENT_BAR: "on",
    NEXT_PUBLIC_PWA_V3: "off",
    NEXT_PUBLIC_LAUNCH_EDGE: "on",
    OPS_OVERRIDE: JSON.stringify({ flags: { auth_custom_flows: true } }),
    // CLAUDE.md: local runs never call a model. The mock streams scripted answers with the real wire format.
    COACH_LLM_PROVIDER: "mock",

    NATIVE_APP_IDS: APP_ID,
    IOS_APP_ID: `LOCALTEAM0.${APP_ID}`, // the owner's team id is not known yet; iOS only reads this file over https
    ANDROID_PACKAGE: APP_ID,
    ANDROID_CERT_SHA256: debugCertSha256(),
    // `x-rc-client: ios/0.0.1 (1)` gets the 426 answer; real builds are 1.0.0.
    NATIVE_IOS_MIN_VERSION: "0.1.0",
    NATIVE_IOS_LATEST_VERSION: "1.0.0",
    NATIVE_ANDROID_MIN_VERSION: "0.1.0",
    NATIVE_ANDROID_LATEST_VERSION: "1.0.0",

    BILLING_STORE_PURCHASES: "on",
    APP_STORE_BUNDLE_ID: APP_ID,
    APP_STORE_PRODUCT_ID_MONTHLY: `${APP_ID}.coaching.monthly`,
    APP_STORE_PRODUCT_ID_YEARLY: `${APP_ID}.coaching.yearly`,
    APP_STORE_PRODUCT_ID_LIFETIME: `${APP_ID}.coaching.lifetime`,
  };
}
