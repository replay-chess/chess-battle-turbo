// Credentials and fixed targets. Values from .env.test live in this process only: never printed, logged or written.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** The deployed dev site: also the host of every link, because the apps claim no other one. */
export const SITE = "https://replay-chess-dev-replaychess007-1069.vercel.app";
/** `rig --local …`: this worktree's own build from scripts/native/dev-server.sh. Same database, same sign-in, same socket. */
export const LOCAL = process.env.RIG_TARGET === "local";
export const WEB = LOCAL ? "http://localhost:3100" : SITE;
export const SOCKET = "wss://ws-dev.80-225-200-210.sslip.io";
export const ENV_FILE = process.env.RIG_ENV_FILE ?? "/Users/rohitpandit/open_source/chess-battle-turbo/apps/web/.env.test";
/** Host of the Neon `dev` branch (packages/db/prisma/seed-guards.ts has the same rule). Nothing else is ever written. */
export const DEV_DB_HOST = /^ep-fancy-dust-b8b3dp81(-pooler)?\.c-14\.us-east-1\.aws\.neon\.tech$/;

export const DEPS_ROOT = process.env.RIG_DEPS_ROOT ?? path.resolve(import.meta.dirname, "../../../..");
/** Resolves packages the web app already has (chess.js, dotenv, sharp): the rig installs nothing. */
export const webRequire = createRequire(path.join(DEPS_ROOT, "apps/web/package.json"));

export class RigError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

let cached: Record<string, string> | null = null;
export function env(): Record<string, string> {
  if (cached) return cached;
  const { parse } = webRequire("dotenv") as { parse(s: string): Record<string, string> };
  let text: string;
  try {
    text = readFileSync(ENV_FILE, "utf8");
  } catch {
    throw new RigError(`cannot read ${ENV_FILE}`);
  }
  const values = parse(text);
  if (!values.CLERK_SECRET_KEY?.startsWith("sk_test_")) {
    throw new RigError("refusing: CLERK_SECRET_KEY in the env file is not a development (sk_test_) key");
  }
  return (cached = values);
}

/** Removes anything that came from the env file (and any JWT) from text about to be printed. */
export function scrub(text: string): string {
  let out = text.replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, "<jwt>");
  for (const [k, v] of Object.entries(cached ?? {})) {
    if (v.length >= 8 && /SECRET|PASSWORD|KEY|TOKEN|PEPPER|DATABASE_URL|DIRECT_URL/.test(k)) out = out.replaceAll(v, `<${k}>`);
  }
  return out;
}

export const log = (line: string): void => void process.stderr.write(`${scrub(line)}\n`);
export const print = (line: string): void => void process.stdout.write(`${scrub(line)}\n`);
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
