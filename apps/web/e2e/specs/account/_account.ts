// Shared helpers of the Settings › Account specs (phase-10 plan §12.5 account rows, §13 WP5). The `account-v3` flag is
// on in every P10 e2e env; the members are pool users leased to P10 personas (never shared letters: these specs change
// usernames, request exports and delete accounts). Postgres is rc-p10-dev-pg (fixtures/db.ts refuses anything else).
import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { inflateRawSync } from "node:zlib";
import { p10Username } from "@repo/db/seed/p10-persona-states";
import { withE2eDb } from "../../fixtures/db";
import { TOKEN_HEADER } from "../../fixtures/time";
import { openSettings } from "./_settings";

export const P10 = "@p10";

/** The handle the persona writer gives a pool user (`p10u_03`, `p10e_04`, `p10d_06`, `p10r_05`, `p10a_05`). */
export function personaHandle(prefix: "p10u" | "p10e" | "p10d" | "p10r" | "p10a", pool: number): string {
  return p10Username(prefix, pool);
}

/** Opens Settings › Account and waits for the section and its synced preferences root. */
export async function openAccount(page: Page, query = ""): Promise<void> {
  await openSettings(page, `/settings/account${query}`);
  await expect(page.getByTestId("account-section")).toBeVisible({ timeout: 60_000 });
}

export function e2eToken(): string {
  const t = process.env.E2E_TEST_TOKEN;
  if (!t) throw new Error("E2E_TEST_TOKEN is not set (the account test hooks need it)");
  return t;
}

/** DEV-6: a game between the signed-in caller and `opponent` from a CC0 fixture (`live` stops it IN_PROGRESS). */
export async function fixtureGame(request: APIRequestContext, opponent: string, opts: { fixture?: string; live?: boolean } = {}): Promise<string> {
  const res = await request.post("/api/dev/fixtures/game", {
    headers: { [TOKEN_HEADER]: e2eToken() },
    data: { opponent, fixture: opts.fixture ?? "1500-blitz-01", ...(opts.live ? { live: true } : {}) },
  });
  expect(res.status(), await res.text()).toBeLessThan(300);
  return ((await res.json()) as { data: { gameRef: string } }).data.gameRef;
}

export type DeletionSteps = Record<string, { status: string; attempts: number }>;

/** DEV-5: the newest account deletion (hash prefixes and step states only), of the member whose old ref is `ref`. */
export async function latestDeletion(request: APIRequestContext, ref?: string): Promise<{ id: string; source: string; steps: DeletionSteps; completedAt: string | null } | null> {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const res = await request.get(`/api/dev/account-deletions/latest${q}`, { headers: { [TOKEN_HEADER]: e2eToken() } });
  if (res.status() === 404) return null;
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { data: { id: string; source: string; steps: DeletionSteps; completedAt: string | null } }).data;
}

/** The users row of a login (null once deleted). */
export function userRow(email: string): Promise<{ id: string; ref: string; username: string | null; usernameChangedAt: Date | null } | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ id: string; ref: string; username: string | null; usernameChangedAt: Date | null }[]>(
      `SELECT id::text AS id, "referenceId" AS ref, username, "usernameChangedAt" FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      email,
    );
    return rows[0] ?? null;
  });
}

/**
 * Empties the member's account-area windows (`account-danger` 5 / h, shared by ME-7 username, ME-13 export and ME-14
 * delete; `username` availability; per user, durable): a pool user leased again within the hour (a re-run, the phone
 * project after the desktop one, another account spec on the same slot) would otherwise start at the limit and get 429.
 * Same approach as _notify.ts `resetPushWindow`.
 */
export async function resetAccountWindows(email: string): Promise<void> {
  await withE2eDb(async (db) => {
    const rows = await db.$queryRaw<{ clerk: string | null }[]>`SELECT "googleId" AS clerk FROM users WHERE lower(email) = lower(${email})`;
    const clerk = rows[0]?.clerk;
    if (!clerk) return;
    const keys = [`rl:account-danger:c:${clerk}`, `rl:username:c:${clerk}`];
    await db.$executeRaw`DELETE FROM rate_limit_windows WHERE key = ANY(${keys})`;
    await db.$executeRaw`DELETE FROM rate_limit_buckets WHERE key = ANY(${keys})`;
  });
}

/** A fresh handle no persona uses (≤ 20 characters, the §8.6 regex). */
export function freshHandle(stem: string): string {
  const tail = Math.random().toString(36).slice(2, 7);
  return `${stem}_${tail}`.slice(0, 20);
}

/** The entry names of a ZIP, read from its central directory (no ZIP reader dependency). */
export function zipEntryNames(buf: Buffer): string[] {
  // End of central directory: signature 0x06054b50, searched from the end (a comment may follow it).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a ZIP (no end of central directory)");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error("bad central directory entry");
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    names.push(buf.toString("utf8", at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

/** One entry's bytes (stored or deflated), located through the central directory. */
export function zipEntry(buf: Buffer, name: string): Buffer {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    const method = buf.readUInt16LE(at + 10);
    const compressed = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    if (buf.toString("utf8", at + 46, at + 46 + nameLen) === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + compressed);
      return method === 8 ? inflateRawSync(data) : Buffer.from(data);
    }
    at += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`no entry ${name}`);
}
