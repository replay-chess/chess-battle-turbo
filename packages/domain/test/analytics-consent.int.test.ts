/**
 * The consent lookup of server-side analytics (docs/native/BACKEND-COMPLIANCE.md C1) against a real Postgres, as every
 * role that sends events: replay_app (web), replay_realtime (socket.p14.sql), replay_worker (replay_worker.p14.sql).
 * Skipped unless TEST_DATABASE_URL is set; local Postgres only.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { analyticsConsentLookup } from "../src/consent/analytics";

const TEST_URL = process.env.TEST_DATABASE_URL;
const ROLES = {
  replay_app: process.env.TEST_APP_DATABASE_URL,
  replay_realtime: process.env.TEST_REALTIME_DATABASE_URL,
  replay_worker: process.env.TEST_WORKER_DATABASE_URL,
};

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const consent = (analytics: boolean, v = 1) => ({ v, analytics, replay: false, marketing: false, at: "2026-12-25T00:00:00.000Z", source: "app" });

describe("analyticsConsentLookup (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let owner: PrismaClient;
  const refs: Record<string, string> = {};

  before(async () => {
    assertLocal(TEST_URL!);
    owner = new PrismaClient({ datasourceUrl: TEST_URL });
    const accounts: Record<string, unknown> = {
      yes: consent(true),
      no: consent(false),
      // The Replay switch alone is not analytics; a document of another version is not an answer to today's question.
      replayOnly: { ...consent(false), replay: true },
      oldVersion: consent(true, 0),
      prefsOnly: null,
      neverAsked: undefined,
    };
    for (const [label, doc] of Object.entries(accounts)) {
      const u = await owner.user.create({
        data: { googleId: `g_ac_${label}_${run}`, email: `ac-${label}-${run}@example.test`, name: `ac_${label}`, code: `AC${label.slice(0, 3)}${run}`.toUpperCase() },
        select: { id: true, referenceId: true },
      });
      refs[label] = u.referenceId;
      if (doc !== undefined) {
        await owner.$executeRaw(Prisma.sql`INSERT INTO user_settings ("userId", consent, "updatedAt") VALUES (${u.id}, ${doc === null ? null : JSON.stringify(doc)}::jsonb, now())`);
      }
    }
  });
  after(async () => {
    await owner.user.deleteMany({ where: { referenceId: { in: Object.values(refs) } } });
    await owner.$disconnect();
  });

  for (const [role, url] of Object.entries({ owner: TEST_URL, ...ROLES })) {
    it(`as ${role}: only the account whose stored choice allows analytics`, { skip: url ? false : `no URL for ${role}` }, async () => {
      assertLocal(url!);
      const db = new PrismaClient({ datasourceUrl: url });
      try {
        const allowed = await analyticsConsentLookup(db)([...Object.values(refs), "cunknownaccount000000000"]);
        assert.deepEqual(allowed, new Set([refs.yes!]));
      } finally {
        await db.$disconnect();
      }
    });
  }
});
