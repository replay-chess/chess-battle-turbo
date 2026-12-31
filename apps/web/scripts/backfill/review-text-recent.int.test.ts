/**
 * The REVIEW_TEXT recent-games backfill (phase-07 plan 7.8 (c), 13 B2) on a real Postgres after `prisma migrate deploy`,
 * on rows the product's writers produce: P3's review seed writers (`writePersonaFixtures`: the analysed design GAME and
 * CLEAN games, an unanalysed game and a terminally failed one) and the P7 persona writer (coach-member, whose G-01 text
 * is READY; this file moves it to the current prompt version, REVIEW_TEXT_PROMPT_VERSION, with the product's writer).
 *   - the dry run writes nothing and counts the entitled members' analysed sides without text of this prompt version;
 *   - the apply inserts one REVIEW_TEXT job per side (the contract's dedupe key, ReviewTextPayloadV1 with the id as a
 *     decimal string, priority BACKLOG, JOB_MAX_ATTEMPTS.REVIEW_TEXT, fairSeq per member, userId and gameId);
 *   - a second apply inserts nothing (idempotent), and the dry run then finds nothing;
 *   - left out: unanalysed and failed games, a lapsed member, games older than the window, a side already at the
 *     prompt version; a newer prompt version picks the READY side up again;
 *   - an applied run writes one audit_logs row; the kick is skipped without a worker URL and an `opswk` key, and with
 *     them it reaches a worker endpoint that verifies it as the worker does (HMAC, kid opswk, WORKER_POLICY).
 * The members are this file's own users (the script's member scope), so other integration files writing at the same
 * time cannot change the counts. Skipped unless TEST_DATABASE_URL is set (a local Docker Postgres or the CI service).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { parseKeyRing, verifyInternal, workerKidMayCall } from "@repo/contracts/internal/auth";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, ReviewTextPayloadV1, reviewTextDedupeKey } from "@repo/contracts/internal/jobs";
import { KICK_PATH, KickBodyV1 } from "@repo/contracts/internal/kick";
import { writeP07Persona } from "@repo/db/seed/p07-personas";
import { writePersonaFixtures } from "@repo/db/seed/review";
import { writeReviewText } from "@repo/db/review-text";
import type { BackfillDb } from "./p04-common";
import { countCandidates, kickReviewText, recordReviewTextBackfill, REVIEW_TEXT_PROMPT_VERSION_DEFAULT, runEnqueueReviewText, scopeOf, splitValuedArgs } from "./review-text-recent";

// The backfill's default prompt version (the web's REVIEW_TEXT_PROMPT_VERSION) and the next one: the fixture follows the
// constant, so a prompt bump does not break this file (fix-r8: it assumed version 1 when the constant was 7).
const V = REVIEW_TEXT_PROMPT_VERSION_DEFAULT;
const NEXT = V + 1;

const url = process.env.TEST_DATABASE_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "postgres"]);
const RUN = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const NOW = new Date("2026-11-12T19:00:00.000Z");
const DAY = 86_400_000;

describe("review-text-recent backfill (Postgres)", { skip: url && LOCAL.has(new URL(url).hostname) ? false : "TEST_DATABASE_URL (local) not set" }, () => {
  let prisma: PrismaClient;
  let n = 0;
  const q = <T = Record<string, unknown>>(sql: Prisma.Sql) => prisma.$queryRaw<T[]>(sql);
  const db = () => prisma as unknown as BackfillDb;

  /** A users row with a member's (or a lapsed member's) billing columns. */
  async function user(label: string, entitled: boolean): Promise<{ id: bigint; email: string }> {
    n++;
    const email = `${label}-${RUN}-${n}@test.invalid`;
    const [r] = await q<{ id: bigint }>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, plan, "planInterval", "subscriptionId", "subscriptionStatus",
                         "subscriptionProductId", "currentPeriodEnd", "cancelAtPeriodEnd", "updatedAt")
      VALUES (${`crt${RUN}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(21, "0")}, ${`code-rt-${RUN}-${n}`}, ${`g-rt-${RUN}-${n}`}, ${email},
              ${`${label}_${n}`}, ${entitled ? "player" : null}, 'month', ${`e2e_persona_${email}`}, ${entitled ? "active" : "expired"},
              'e2e-fixture', ${new Date(NOW.getTime() + (entitled ? 20 : -10) * DAY).toISOString().replace("Z", "")}::timestamp, false, now())
      RETURNING id`);
    return { id: r!.id, email };
  }

  async function jobsOf(userIds: bigint[]) {
    return q<{ dedupeKey: string; priority: number; payload: unknown; userId: bigint; gameId: bigint; maxAttempts: number; fairSeq: number; status: string }>(Prisma.sql`
      SELECT "dedupeKey", priority::int AS priority, payload, "userId", "gameId", "maxAttempts"::int AS "maxAttempts", "fairSeq", status::text AS status
        FROM jobs WHERE kind = 'REVIEW_TEXT' AND "userId" = ANY(${userIds.map(String)}::bigint[]) ORDER BY "gameId"`);
  }

  let member: { id: bigint; email: string };
  let lapsed: { id: bigint; email: string };
  let ready: { id: bigint; email: string };
  let refs: Record<string, string>;

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    member = await user("rtmember", true);
    lapsed = await user("rtlapsed", false);
    ready = await user("rtready", true);
    refs = await writePersonaFixtures(prisma, member.email, ["GAME", "CLEAN", "UNANALYSED", "TERMINAL"]);
    await writePersonaFixtures(prisma, lapsed.email, ["GAME"]);
    await writeP07Persona(prisma, ready.email, "coach-member", { now: NOW });
    // The persona's READY text is written at its own fixed version; bring it to the current one with the product's
    // writer (a READY write of a newer version), so "the READY side" is up to date at V whatever V is.
    const sides = await q<{ gameId: bigint; color: "w" | "b" }>(Prisma.sql`
      SELECT r."gameId", r.color FROM player_reviews r JOIN game_players gp ON gp."gameId" = r."gameId" AND gp.color = r.color
       WHERE gp."userId" = ${ready.id} AND r."textStatus" = 'READY'`);
    assert.ok(sides.length > 0, "the coach-member persona has a READY side");
    for (const s of sides) {
      const out = await writeReviewText(prisma, { gameId: s.gameId, color: s.color, promptVersion: V, model: "vendor/m", source: "llm", textStatus: "READY", patch: {} });
      assert.equal(out.written, true);
    }
  });
  after(async () => {
    await prisma.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE kind = 'REVIEW_TEXT' AND "userId" = ANY(${[member.id, lapsed.id, ready.id].map(String)}::bigint[])`);
    await prisma.$disconnect();
  });

  it("dry run counts the entitled members' analysed sides without current text; apply enqueues exactly those; a second apply adds nothing", async () => {
    const ids = [member.id, lapsed.id, ready.id];
    const scope = scopeOf({ at: NOW, days: 14, userIds: ids });
    const before = await countCandidates(db(), scope);
    assert.deepEqual(before, { sides: 2, members: 1 }, "GAME and CLEAN of the member; not the lapsed member, not the READY side");
    assert.equal((await jobsOf(ids)).length, 0, "the dry run wrote nothing");

    const first = await runEnqueueReviewText(db(), scope, { limit: 1 });
    assert.deepEqual(first, { batches: 2, seen: 2, inserted: 2 }, "two keyset batches of one");
    const jobs = await jobsOf(ids);
    assert.equal(jobs.length, 2);
    const games = await q<{ id: bigint; ref: string }>(Prisma.sql`SELECT id, "referenceId" AS ref FROM games WHERE "referenceId" = ANY(${[refs.GAME!, refs.CLEAN!]}::text[]) ORDER BY id`);
    assert.deepEqual(jobs.map((j) => j.gameId), games.map((g) => g.id));
    for (const j of jobs) {
      assert.equal(j.dedupeKey, reviewTextDedupeKey(j.gameId, "w", V));
      assert.deepEqual(ReviewTextPayloadV1.parse(j.payload), { v: 1, gameId: String(j.gameId), color: "w", promptVersion: V, llm: true });
      assert.equal(j.priority, JOB_PRIORITY.BACKLOG);
      assert.equal(j.maxAttempts, JOB_MAX_ATTEMPTS.REVIEW_TEXT);
      assert.equal(j.userId, member.id);
      assert.equal(j.status, "QUEUED");
    }
    assert.deepEqual(jobs.map((j) => j.fairSeq).sort(), [1, 1], "fairSeq restarts per batch and member");

    const second = await runEnqueueReviewText(db(), scope);
    assert.equal(second.inserted, 0, "idempotent: no new job");
    assert.deepEqual(await countCandidates(db(), scope), { sides: 0, members: 0 });
    assert.equal((await jobsOf(ids)).length, 2);
  });

  it("the window, a newer prompt version, and the audit row", async () => {
    const ids = [member.id, lapsed.id, ready.id];
    // GAME ended 2026-11-09 18:42 UTC: a one-day window ending NOW holds no side of these members.
    assert.deepEqual(await countCandidates(db(), scopeOf({ at: NOW, days: 1, userIds: ids })), { sides: 0, members: 0 });
    // The next prompt version: the READY side is behind again, and the member's jobs of V do not block NEXT ones.
    const v2 = scopeOf({ at: NOW, days: 14, userIds: ids, promptVersion: NEXT });
    assert.deepEqual(await countCandidates(db(), v2), { sides: 3, members: 2 });
    const r = await runEnqueueReviewText(db(), v2);
    assert.equal(r.inserted, 3);
    assert.equal((await runEnqueueReviewText(db(), v2)).inserted, 0);
    const keys = (await jobsOf([ready.id])).map((j) => j.dedupeKey);
    assert.ok(keys.length === 1 && keys[0]!.endsWith(`:w:v${NEXT}`));

    const before = await q<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'backfill.review_text_recent'`);
    await recordReviewTextBackfill(db(), { sides: r.seen, inserted: r.inserted, batches: r.batches, promptVersion: NEXT, days: 14 });
    const afterRows = await q<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'backfill.review_text_recent'`);
    assert.equal(afterRows[0]!.n, before[0]!.n + 1);
  });

  it("the kick is skipped without a worker URL and an opswk key; arguments are checked", async () => {
    assert.match(await kickReviewText({}), /no kick/);
    assert.match(await kickReviewText({ ANALYSIS_WORKER_URL: "http://127.0.0.1:1", INTERNAL_API_SECRET: `web:${randomBytes(32).toString("base64")}` }), /no kick/);
    assert.deepEqual(splitValuedArgs(["--apply", "--days", "7", "--prompt-version", "2"]), { rest: ["--apply"], days: 7, promptVersion: 2 });
    assert.throws(() => splitValuedArgs(["--days"]), /needs a value/);
    assert.throws(() => scopeOf({ days: 0 }), /--days/);
    assert.throws(() => scopeOf({ promptVersion: 0 }), /--prompt-version/);
  });

  it("the kick reaches the worker signed with opswk, reason review_text, kinds [REVIEW_TEXT] (verified as the worker does)", async () => {
    const secret = `opswk:${randomBytes(32).toString("base64")}`;
    const seen: { kid: string; body: unknown }[] = [];
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c: Buffer) => (raw += c.toString("utf8")));
      req.on("end", () => {
        const v = verifyInternal({ headers: req.headers, method: req.method ?? "", path: req.url ?? "", body: raw, keys: parseKeyRing(secret), nowMs: Date.now() });
        if (!v.ok || !workerKidMayCall(v.kid, req.url ?? "")) {
          res.writeHead(401).end();
          return;
        }
        seen.push({ kid: v.kid, body: JSON.parse(raw) });
        res.writeHead(202, { "content-type": "application/json" }).end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = (server.address() as AddressInfo).port;
      const out = await kickReviewText({ ANALYSIS_WORKER_URL: `http://127.0.0.1:${port}`, INTERNAL_API_SECRET: secret });
      assert.equal(out, `kick → 127.0.0.1:${port}: HTTP 202`);
      assert.equal(seen.length, 1);
      assert.equal(seen[0]!.kid, "opswk");
      assert.deepEqual(KickBodyV1.parse(seen[0]!.body), { v: 1, reason: "review_text", kinds: ["REVIEW_TEXT"] });
      assert.ok(KICK_PATH.startsWith("/internal/"));
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
