/**
 * announce.ts on a real Postgres (phase-13 plan §8.8, §12.1 `announce` row): the recipient query (system and inactive
 * users excluded, the suppression list, members first then by createdAt), at most 70 a run and a UTC day through P10's
 * budget SQL (`@repo/domain/notify/email-budget`, the real `email_budget_days` table), a full budget stopping the run
 * with nothing sent, the cursor resume, and the transport: P11's `sendEmail` with an injected fetch that records the
 * Resend request (never the network). Each test runs in ONE interactive transaction that is rolled back at the end, so
 * the shared database (the harness' p13reg / replay) keeps neither the users nor today's budget row; the test's users
 * are passed as `scope` (the P10 backfill pattern) because the database holds other suites' users too.
 * Skipped unless TEST_DATABASE_URL is set (loopback hosts only).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { PrismaClient } from "@repo/db";
import { trialLedgerEmailHash } from "../../lib/billing/trial-ledger";
import { RESEND_ENDPOINT } from "../../lib/email/send";
import { listRecipients, main, readCursor, reserveOne, sendBatch, loadTemplate, type Io, type RawDb, type Recipient } from "./announce";

const URL_ = process.env.TEST_DATABASE_URL;
const skip = !URL_ ? "TEST_DATABASE_URL not set" : false;
const PEPPER = "p13h-int-pepper-0123456789abcdef0123456789abcdef";
const SEND_ENV = { HASH_PEPPER: PEPPER, RESEND_API_KEY: "re_test_never_sent", EMAIL_FROM: "ReplayChess <hello@playchess.tech>" };

let prisma: PrismaClient;
let dir: string;

class Rollback extends Error {}

/** Runs `fn` in a transaction that is always rolled back. */
async function inRollback(fn: (tx: RawDb) => Promise<void>): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        await fn(tx as unknown as RawDb);
        throw new Rollback();
      },
      { timeout: 120_000, maxWait: 30_000 },
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

const tag = randomBytes(4).toString("hex");
let seq = 0;

/** One user row (the columns without a database default, plus what the test varies). */
async function user(tx: RawDb, o: { member?: boolean; active?: boolean; system?: boolean; createdAt: string; name?: string; email?: string }): Promise<{ id: string; email: string }> {
  const n = ++seq;
  const email = o.email ?? `p13h-${tag}-${n}@example.test`;
  const rows = await tx.$queryRawUnsafe<{ id: string }[]>(
    `INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt", "createdAt", "isActive", "subscriptionStatus", "currentPeriodEnd")
     VALUES ($1, $2, $3, $4, $5, now(), $6::timestamp, $7, $8, $9::timestamp) RETURNING id::text AS id`,
    `cp13h${tag}${n}`,
    `P13H${tag}${n}`.toUpperCase(),
    o.system ? `system:p13h-${tag}-${n}` : `google-p13h-${tag}-${n}`,
    email,
    o.name ?? `Player${n} Test`,
    o.createdAt,
    o.active ?? true,
    o.member ? "active" : null,
    o.member ? "2099-01-01T00:00:00" : null,
  );
  return { id: rows[0]!.id, email };
}

async function setBudget(tx: RawDb, total: number | null): Promise<void> {
  await tx.$executeRawUnsafe(`DELETE FROM email_budget_days WHERE day = (now() AT TIME ZONE 'UTC')::date`);
  if (total !== null) await tx.$executeRawUnsafe(`INSERT INTO email_budget_days (day, total, bulk) VALUES ((now() AT TIME ZONE 'UTC')::date, $1, 0)`, total);
}

async function todayTotal(tx: RawDb): Promise<number> {
  const r = await tx.$queryRawUnsafe<{ total: number }[]>(`SELECT total FROM email_budget_days WHERE day = (now() AT TIME ZONE 'UTC')::date`);
  return r[0] ? Number(r[0].total) : 0;
}

type Sent = { to: string; subject: string; text: string; replyTo?: string; from: string };

/** A fetch that answers Resend's endpoint like Resend and records the request; anything else fails the test. */
function resendFake(status = 200): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    assert.equal(href, RESEND_ENDPOINT);
    const b = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; reply_to?: string; from: string };
    sent.push({ to: b.to[0]!, subject: b.subject, text: b.text, replyTo: b.reply_to, from: b.from });
    return new Response(status === 200 ? JSON.stringify({ id: `email_${sent.length}` }) : "{}", { status });
  }) as typeof fetch;
  return { fetch: f, sent };
}

const sink = () => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l) };
  return { io, out, err };
};

const noWait = async () => {};

before(async () => {
  if (skip) return;
  const host = new URL(URL_!).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error(`refusing to run against ${host}: use the local Postgres`);
  const { createPrismaClient } = await import("@repo/db");
  prisma = createPrismaClient({ datasourceUrl: URL_! });
  dir = mkdtempSync(path.join(tmpdir(), "p13h-announce-"));
});
after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

describe("recipients", { skip }, () => {
  it("system and inactive users are excluded; members first, then by createdAt; the suppression list removes a hashed address", async () => {
    await inRollback(async (tx) => {
      const a = await user(tx, { createdAt: "2025-01-01T00:00:00" });
      const m2 = await user(tx, { member: true, createdAt: "2025-06-01T00:00:00" });
      const b = await user(tx, { createdAt: "2025-02-01T00:00:00" });
      const m1 = await user(tx, { member: true, createdAt: "2025-03-01T00:00:00" });
      const inactive = await user(tx, { active: false, createdAt: "2024-01-01T00:00:00" });
      const system = await user(tx, { system: true, createdAt: "2024-01-01T00:00:00" });
      const suppressed = await user(tx, { createdAt: "2024-06-01T00:00:00", email: `Opt.Out+x-${tag}@Example.test` });
      const scope = [a, m2, b, m1, inactive, system, suppressed].map((u) => u.id);
      const listed = await listRecipients(tx, scope);
      assert.deepEqual(listed.map((r) => r.id), [m1.id, m2.id, suppressed.id, a.id, b.id]);
      assert.deepEqual(listed.map((r) => r.member), [true, true, false, false, false]);

      const { io, out } = sink();
      const cursor = path.join(dir, "dry.json");
      const code = await main(["--campaign", "b", "--cursor", cursor, "--show-emails"], {
        env: { HASH_PEPPER: PEPPER },
        io,
        scope,
        suppressText: `# test\n${trialLedgerEmailHash("someone-else@example.test", PEPPER)}\n${trialLedgerEmailHash(suppressed.email, PEPPER)}\n`,
        openDb: async () => ({ db: tx, close: async () => {} }),
      });
      assert.equal(code, 0, out.join("\n"));
      assert.ok(out.includes("campaign b: 5 recipients, 1 suppressed, 0 already sent, 4 remaining"), out.join("\n"));
      const listedLines = out.filter((l) => /^\s+\d+\s+(member|account)/.test(l));
      assert.deepEqual(listedLines.map((l) => l.trim().split(/\s+/)[0]), [m1.id, m2.id, a.id, b.id]);
      assert.ok(!out.join("\n").includes(suppressed.email));
      assert.match(out.at(-1)!, /dry run \(pass --send to send\); nothing was sent, reserved or written/);
      assert.equal(existsSync(cursor), false);
      assert.equal(await todayTotal(tx), 0);
    });
  });
});

describe("budget, transport and cursor", { skip }, () => {
  it("at most 70 a run: 75 recipients and a fresh day → 70 sent through P10's budget, 5 left for the next run", async () => {
    await inRollback(async (tx) => {
      await setBudget(tx, null);
      const users: string[] = [];
      for (let i = 0; i < 75; i++) users.push((await user(tx, { member: i < 10, createdAt: `2025-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}` })).id);
      const t = resendFake();
      const cursor = path.join(dir, "limit.json");
      const { io, out } = sink();
      const code = await main(["--campaign", "b", "--cursor", cursor, "--send", "--yes"], { env: SEND_ENV, io, scope: users, fetchImpl: t.fetch, wait: noWait, openDb: async () => ({ db: tx, close: async () => {} }) });
      assert.equal(code, 0, out.join("\n"));
      assert.equal(t.sent.length, 70);
      assert.equal(await todayTotal(tx), 70);
      assert.ok(out.some((l) => l.startsWith("batch 2 (a later run, one per UTC day): 5")));
      const c = readCursor(cursor, "b");
      assert.equal(c.sentIds.length, 70);
      assert.equal(c.lastSentId, users[69]);
      assert.equal(c.runs.at(-1)!.stoppedBy, "budget");
      for (const s of t.sent) {
        assert.ok(!/[\r\n]/.test(s.subject));
        assert.equal(s.replyTo, "hello@playchess.tech");
        assert.equal(s.from, "ReplayChess <hello@playchess.tech>");
        assert.ok(!/<\/?[a-z][^>]*>/i.test(s.text));
      }
    });
  });

  it("the budget is shared with P10: 65 already used today → 5 sent; a full budget → nothing sent, exit 0; the next UTC day resumes after the cursor", async () => {
    await inRollback(async (tx) => {
      await setBudget(tx, 65);
      const users: string[] = [];
      for (let i = 0; i < 8; i++) users.push((await user(tx, { createdAt: `2025-02-0${i + 1}T00:00:00` })).id);
      const cursor = path.join(dir, "resume.json");
      const run = async (fetchImpl: typeof fetch) => {
        const { io, out } = sink();
        const code = await main(["--campaign", "a", "--date", "Sunday 15 March", "--cursor", cursor, "--send", "--yes"], { env: SEND_ENV, io, scope: users, fetchImpl, wait: noWait, openDb: async () => ({ db: tx, close: async () => {} }) });
        return { code, out };
      };
      const first = resendFake();
      const r1 = await run(first.fetch);
      assert.equal(r1.code, 0, r1.out.join("\n"));
      assert.deepEqual(first.sent.map((s) => s.to), (await listRecipients(tx, users)).slice(0, 5).map((r) => r.email));
      assert.equal(await todayTotal(tx), 70);

      const second = resendFake();
      const r2 = await run(second.fetch);
      assert.equal(r2.code, 0);
      assert.equal(second.sent.length, 0);
      assert.ok(r2.out.includes("the budget admits nothing today; run again tomorrow (UTC)"));

      // The next UTC day: today's row is gone (a new day has none yet).
      await setBudget(tx, null);
      const third = resendFake();
      const r3 = await run(third.fetch);
      assert.equal(r3.code, 0);
      assert.deepEqual(third.sent.map((s) => s.to), (await listRecipients(tx, users)).slice(5).map((r) => r.email));
      const c = readCursor(cursor, "a");
      assert.deepEqual([...c.sentIds].sort(), [...users].sort());
      assert.equal(new Set(c.sentIds).size, 8);
      assert.match(third.sent[0]!.text, /Sunday 15 March/);
      const fourth = resendFake();
      const r4 = await run(fourth.fetch);
      assert.equal(fourth.sent.length, 0);
      assert.ok(r4.out.includes("nothing left to send"));
    });
  });

  it("a budget that fills up during the run stops it: nothing more is sent", async () => {
    await inRollback(async (tx) => {
      await setBudget(tx, 67);
      const users: Recipient[] = [];
      for (let i = 0; i < 6; i++) {
        const u = await user(tx, { createdAt: `2025-03-0${i + 1}T00:00:00` });
        users.push({ id: u.id, email: u.email, name: "Pat", member: false });
      }
      const t = resendFake();
      const logs: string[] = [];
      const cursorFile = path.join(dir, "mid.json");
      const out = await sendBatch({
        db: tx,
        campaign: "b",
        template: loadTemplate("b"),
        values: { launchDate: "", siteUrl: "https://www.playchess.tech", privacyUrl: "https://www.playchess.tech/privacy", connectUrl: "https://www.playchess.tech/settings/connected" },
        batch: users,
        cursor: readCursor(cursorFile, "b"),
        cursorFile,
        deps: { send: async (m) => ((await t.fetch(RESEND_ENDPOINT, { method: "POST", body: JSON.stringify({ to: [m.to], subject: m.subject, text: m.text, reply_to: m.replyTo, from: "x" }) })).ok ? { ok: true, id: "e" } : { ok: false, code: "http" }), wait: noWait },
        log: (l) => logs.push(l),
      });
      assert.equal(out.sent, 3);
      assert.equal(out.stoppedBy, "budget");
      assert.equal(t.sent.length, 3);
      assert.equal(await reserveOne(tx), false);
    });
  });

  it("RESEND_API_KEY blank: --send is a dry run (nothing reserved, sent or written)", async () => {
    await inRollback(async (tx) => {
      await setBudget(tx, null);
      const u = await user(tx, { createdAt: "2025-04-01T00:00:00" });
      const t = resendFake();
      const cursor = path.join(dir, "blank.json");
      const { io, out } = sink();
      const code = await main(["--campaign", "b", "--cursor", cursor, "--send", "--yes"], { env: { ...SEND_ENV, RESEND_API_KEY: "" }, io, scope: [u.id], fetchImpl: t.fetch, wait: noWait, openDb: async () => ({ db: tx, close: async () => {} }) });
      assert.equal(code, 0);
      assert.match(out.at(-1)!, /RESEND_API_KEY or EMAIL_FROM is blank/);
      assert.equal(t.sent.length, 0);
      assert.equal(await todayTotal(tx), 0);
      assert.equal(existsSync(cursor), false);
    });
  });

  it("a send needs the typed confirmation; three failures in a row stop the run (exit 1), failed users stay unsent", async () => {
    await inRollback(async (tx) => {
      await setBudget(tx, null);
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) ids.push((await user(tx, { createdAt: `2025-05-0${i + 1}T00:00:00` })).id);
      const cursor = path.join(dir, "fail.json");
      const wrong = sink();
      const refused = await main(["--campaign", "b", "--cursor", cursor, "--send"], { env: SEND_ENV, io: { ...wrong.io, ask: async () => "yes" }, scope: ids, fetchImpl: resendFake().fetch, wait: noWait, openDb: async () => ({ db: tx, close: async () => {} }) });
      assert.equal(refused, 2);
      assert.equal(await todayTotal(tx), 0);

      const t = resendFake(500);
      const asked: string[] = [];
      const { io, out } = sink();
      const code = await main(["--campaign", "b", "--cursor", cursor, "--send"], {
        env: SEND_ENV,
        io: { ...io, ask: async (p) => (asked.push(p), "send 5 launch emails (campaign b)") },
        scope: ids,
        fetchImpl: t.fetch,
        wait: noWait,
        openDb: async () => ({ db: tx, close: async () => {} }),
      });
      assert.equal(code, 1, out.join("\n"));
      assert.match(asked[0]!, /Type exactly "send 5 launch emails \(campaign b\)"/);
      assert.equal(t.sent.length, 3);
      const c = readCursor(cursor, "b");
      assert.deepEqual(c.sentIds, []);
      assert.equal(c.runs.at(-1)!.stoppedBy, "failures");
      assert.ok(JSON.stringify(c).indexOf("@") < 0, "the cursor holds ids only");
      assert.ok(readFileSync(cursor, "utf8").length > 0);
    });
  });
});
