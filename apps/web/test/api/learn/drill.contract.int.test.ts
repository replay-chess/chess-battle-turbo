/**
 * Phase-08 plan §12.2 row LRN-3 and the OPENINGS session (§8.8, D8-10, S15), through the real route() handlers and
 * services on a real Postgres: the opening catalogue built by the product's pipelines (the seeded ECO openings, J8's
 * enrich step for the Italian Game's drill line and notes, B3's slugs), members created as `@test.invalid` users and
 * put into P5's `dev-member` training state by the real persona writer (games, mistakes, BANK cards, the profile).
 * Every OPENING card and attempt row here is written by LRN-3 or W1 themselves. Time is pinned (`ctx.now`, as the
 * `x-rc-now` header pins it in e2e).
 *
 *   clean run → GOOD, a new card due no earlier than tomorrow's 08:00 local; a hint → HARD; the same clientAttemptId
 *   twice → one attempt row and the same answer; not due → `rescheduled: false` (logged as practice); due → a review;
 *   non-member → 402; < 4 plies → 409 drill_not_available; `learn-v3` off → 404 and nothing written; the bank cap
 *   untouched; the OPENINGS session (≤ 10 due cards by due, flag-gated) and its W1 grade.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only (a template copy on rc-p8-int1-pg).
 */
import "../../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { DrillCompleteOut } from "@repo/contracts/http/learn";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { AttemptsResult, SessionPayload, SessionSummary, type AttemptIn } from "@repo/contracts/http/train";
import { addDaysToKey, dayKey, dayStart } from "@repo/chess-training/day";
import { openingItemKey } from "@repo/chess-training/items";
import type { Viewer } from "@/lib/auth/viewer";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, jsonOf, noParams, request } from "../../helpers/route-harness";
import { count, nonMember, trainWorld, WORLD_NOW, type Member } from "../train/train-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const ITALIAN = "italian-game";
/** 1.e4 c6: two plies, below DRILL_MIN_PLIES (the drill page 404s, LRN-3 answers 409). */
const SHORT = "caro-kann-defense";
const FLAGS_ON = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: "learn-v3:on,train:on" };
const FLAGS_OFF = "learn-v3:off,train:on";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("P8 opening deck: LRN-3 and the OPENINGS session (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = trainWorld(url ?? "");
  const saved: Record<string, string | undefined> = {};
  let drillPost: RouteHandler;
  const events: { event: string; props: Record<string, unknown>; who: string }[] = [];
  let restoreSink: () => void = () => undefined;
  let italianId: bigint;

  before(async () => {
    for (const k of Object.keys(FLAGS_ON)) saved[k] = process.env[k];
    Object.assign(process.env, FLAGS_ON);
    await w.setup();
    drillPost = (await import("@/app/api/learn/openings/[slug]/drill/route")).POST as RouteHandler;
    const { setOpeningEventSink } = await import("@/lib/train/opening-cards.server");
    restoreSink = setOpeningEventSink((event, props, who) => void events.push({ event, props, who }));
    const rows = await w.db.$queryRaw<{ id: bigint; drill: string | null }[]>(
      Prisma.sql`SELECT id, "drillLine" AS drill FROM openings WHERE slug = ${ITALIAN} AND "isActive"`,
    );
    assert.ok(rows[0]?.drill, "the Italian Game has its drill line (J8 enrich ran on the test database)");
    italianId = rows[0]!.id;
  });
  after(async () => {
    restoreSink();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await w.teardown();
  });
  beforeEach(() => {
    events.length = 0;
    process.env.FLAGS_OVERRIDE = FLAGS_ON.FLAGS_OVERRIDE;
  });

  const body = (o: { id?: string; mistakes?: number; hintsUsed?: number; at?: Date } = {}) => ({
    clientAttemptId: o.id ?? w.uuid(),
    mistakes: o.mistakes ?? 0,
    hintsUsed: o.hintsUsed ?? 0,
    timeMs: 41_000,
    reviewedAt: (o.at ?? WORLD_NOW).toISOString(),
  });

  async function post(m: Member, b: unknown, o: { viewer?: Viewer; now?: Date; slug?: string } = {}) {
    const t = installTestDeps({
      userId: `user_${m.ref}`,
      viewer: o.viewer ?? w.viewerOf(m),
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: (o.now ?? WORLD_NOW).getTime(),
    });
    try {
      const slug = o.slug ?? ITALIAN;
      const res = await drillPost(
        request(`/api/learn/openings/${slug}/drill`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }),
        noParams({ slug }),
      );
      for (const task of t.recorded.afterTasks.splice(0)) await task();
      const line = [...t.recorded.logs].reverse().find((l) => l.message === "api");
      return { res, json: await jsonOf(res), statements: Number(line?.context.dbStatements ?? NaN), spans: [...t.recorded.spans] };
    } finally {
      t.restore();
    }
  }
  const cardOf = (r: { json: Record<string, unknown> }) => DrillCompleteOut.parse(ok(DrillCompleteOut).parse(r.json).data).card;

  type CardRow = { itemKey: string; deck: string; kind: string; openingId: bigint | null; fen: string; solution: string; orient: string; theme: string; due: Date; reps: number; state: string; lastReview: Date | null };
  const openingCard = async (m: Member) =>
    (
      await w.db.$queryRaw<CardRow[]>(Prisma.sql`SELECT "itemKey", deck::text, kind::text, "openingId", fen, solution, orient, theme, due, reps,
        state::text, "lastReview" FROM training_cards WHERE "userId" = ${m.id} AND deck = 'OPENING'`)
    );
  type AttemptRow = { clientAttemptId: string; deck: string; kind: string; theme: string; grade: string | null; suggestedGrade: string; firstTry: boolean; hintsUsed: number; wrongTries: number; solutionShown: boolean; timeMs: number; cardKey: string | null };
  const openingAttempts = async (m: Member) =>
    w.db.$queryRaw<AttemptRow[]>(Prisma.sql`SELECT a."clientAttemptId"::text AS "clientAttemptId", a.deck::text, a.kind::text, a.theme, a.grade::text,
        a."suggestedGrade"::text AS "suggestedGrade", a."firstTry", a."hintsUsed", a."wrongTries", a."solutionShown", a."timeMs", c."itemKey" AS "cardKey"
      FROM training_attempts a LEFT JOIN training_cards c ON c.id = a."cardId" WHERE a."userId" = ${m.id} AND a.deck = 'OPENING' ORDER BY a.id`);
  const bankCounters = (m: Member) =>
    count(w.db, Prisma.sql`SELECT COALESCE(sum("bankReviewed" + "newIntroduced"), 0) AS n FROM training_days WHERE "userId" = ${m.id}`);
  const themeRow = (m: Member) => count(w.db, Prisma.sql`SELECT count(*) AS n FROM theme_mastery WHERE "userId" = ${m.id} AND theme = 'opening'`);

  /** A member in P5's `dev-member` state: real games, mistakes and BANK cards written by the persona writer. */
  async function trainedMember(label: string, timeZone?: string): Promise<Member> {
    const m = await w.member(label, timeZone ? { timeZone } : {});
    await w.persona(m, "dev-member");
    if (timeZone) {
      await w.db.$executeRaw(Prisma.sql`UPDATE users SET "timeZone" = ${timeZone} WHERE id = ${m.id}`);
      m.timeZone = timeZone;
    }
    return m;
  }

  /** The release of the next training day: 08:00 local on the day after the member's current training day. */
  const tomorrowRelease = (now: Date, tz: string) => dayStart(addDaysToKey(dayKey(now, tz, 4), 1), tz, 8);
  const localHm = (d: Date, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

  it("a clean run → GOOD: a new OPENING card due no earlier than tomorrow 08:00 local, one attempt, the event", async () => {
    const m = await trainedMember("clean", "Europe/Berlin");
    const capBefore = await bankCounters(m);
    const r = await post(m, body());
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
    assert.ok(r.spans.includes("learn.drill.schedule"), `the schedule span (§10.2): ${r.spans.join(",")}`);
    const card = cardOf(r);
    assert.equal(card.ref, openingItemKey(italianId));
    assert.equal(card.created, true);
    assert.equal(card.rescheduled, true);
    const due = new Date(card.due);
    assert.ok(due.getTime() >= tomorrowRelease(WORLD_NOW, m.timeZone).getTime(), `due ${card.due} is at or after tomorrow's 08:00 in ${m.timeZone}`);
    assert.equal(localHm(due, m.timeZone), "08:00", "an interval of a day or more lands on the release hour");
    assert.match(card.dueLabel, /^(Tomorrow|Mon|Tue|Wed|Thu|Fri|Sat|Sun) 08:00$|^[A-Z][a-z]{2} \d{1,2}$/);
    assert.ok(r.statements <= 6, `≤ 6 statements (§9.1), got ${r.statements}`);

    const rows = await openingCard(m);
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.kind, "OPENING_LINE");
    assert.equal(row.openingId, italianId);
    assert.equal(row.orient, "w", "the Italian is White's line (the last ply of its pgn, 3.Bc4)");
    assert.equal(row.theme, "opening");
    assert.equal(row.fen, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    assert.ok(row.solution.startsWith("e2e4 e7e5 g1f3 b8c6 f1c4"), row.solution);
    assert.ok(row.solution.length <= 120);
    assert.equal(row.reps, 1);
    assert.equal(row.due.getTime(), due.getTime());

    const attempts = await openingAttempts(m);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0]!.grade, "GOOD");
    assert.equal(attempts[0]!.suggestedGrade, "GOOD");
    assert.equal(attempts[0]!.firstTry, true);
    assert.equal(attempts[0]!.theme, "opening");
    assert.equal(attempts[0]!.timeMs, 41_000);
    assert.equal(attempts[0]!.cardKey, card.ref);
    assert.equal(await bankCounters(m), capBefore, "the bank cap counters are untouched (rct-b D6)");
    assert.equal(await themeRow(m), 0, "no theme mastery for opening lines");
    assert.deepEqual(events, [{ event: "opening_card_saved", props: { slug: ITALIAN, created: true, rescheduled: true, grade: "good", app_env: "test" }, who: m.ref }]);
  });

  it("a hint (or a mistake) → HARD", async () => {
    const m = await trainedMember("hint");
    const r = await post(m, body({ hintsUsed: 1, mistakes: 2 }));
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal(cardOf(r).created, true);
    const attempts = await openingAttempts(m);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0]!.grade, "HARD");
    assert.equal(attempts[0]!.firstTry, false);
    assert.equal(attempts[0]!.hintsUsed, 1);
    assert.equal(attempts[0]!.wrongTries, 2);
    assert.equal(attempts[0]!.solutionShown, true);
    assert.equal(events[0]?.props.grade, "hard");

    const clean = await trainedMember("clean2");
    await post(clean, body());
    const hard = (await openingCard(m))[0]!.due.getTime();
    const good = (await openingCard(clean))[0]!.due.getTime();
    assert.ok(hard < good, "HARD comes back sooner than GOOD");
  });

  it("the same clientAttemptId twice → one attempt row, the same card and the same answer", async () => {
    const m = await trainedMember("dup");
    const b = body();
    const first = await post(m, b);
    const second = await post(m, b, { now: new Date(WORLD_NOW.getTime() + 5 * 60_000) });
    assert.equal(second.res.status, 200, JSON.stringify(second.json));
    const a = cardOf(first);
    const c = cardOf(second);
    assert.equal(c.ref, a.ref);
    assert.equal(c.due, a.due);
    assert.equal(c.created, true, "the replay answers the first send's flags");
    assert.equal(c.rescheduled, true);
    assert.equal((await openingAttempts(m)).length, 1);
    assert.equal((await openingCard(m)).length, 1);
    assert.equal((await openingCard(m))[0]!.reps, 1);
  });

  it("a card that is not due → rescheduled: false, logged as practice, the card unchanged", async () => {
    const m = await trainedMember("notdue");
    const first = cardOf(await post(m, body()));
    const before = (await openingCard(m))[0]!;
    const later = new Date(WORLD_NOW.getTime() + 2 * HOUR);
    const r = await post(m, body({ at: later, mistakes: 1 }), { now: later });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const card = cardOf(r);
    assert.equal(card.rescheduled, false);
    assert.equal(card.created, false);
    assert.equal(card.due, first.due);
    const after = (await openingCard(m))[0]!;
    assert.equal(after.reps, before.reps);
    assert.equal(after.due.getTime(), before.due.getTime());
    const attempts = await openingAttempts(m);
    assert.equal(attempts.length, 2, "the practice run is still logged");
    assert.equal(attempts[1]!.grade, null);
    assert.equal(attempts[1]!.suggestedGrade, "HARD");
    assert.equal(events.length, 2);
    assert.deepEqual(events[1]?.props, { slug: ITALIAN, created: false, rescheduled: false, grade: "hard", app_env: "test" });
  });

  it("a due card → a normal review (rescheduled, not created)", async () => {
    const m = await trainedMember("due");
    const first = cardOf(await post(m, body()));
    const later = new Date(new Date(first.due).getTime() + HOUR);
    const r = await post(m, body({ at: later }), { now: later });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const card = cardOf(r);
    assert.equal(card.created, false);
    assert.equal(card.rescheduled, true);
    assert.ok(new Date(card.due).getTime() > new Date(first.due).getTime() + DAY);
    assert.equal((await openingCard(m))[0]!.reps, 2);
  });

  it("a non-member (R) → 402, nothing written", async () => {
    const m = await trainedMember("nonmember");
    const r = await post(m, body(), { viewer: nonMember(w, m) });
    assert.equal(r.res.status, 402);
    assert.equal(ErrorEnvelope.parse(r.json).error.code, "subscription_required");
    assert.equal((await openingCard(m)).length, 0);
    assert.equal((await openingAttempts(m)).length, 0);
  });

  it("a line under 4 plies → 409 conflict drill_not_available; an unknown opening → 404", async () => {
    const m = await trainedMember("short");
    const r = await post(m, body(), { slug: SHORT });
    assert.equal(r.res.status, 409, JSON.stringify(r.json));
    const e = ErrorEnvelope.parse(r.json).error;
    assert.equal(e.code, "conflict");
    assert.equal((e.details as { reason?: string } | undefined)?.reason, "drill_not_available");
    const missing = await post(m, body(), { slug: "no-such-opening-wp8" });
    assert.equal(missing.res.status, 404);
    assert.equal((await openingAttempts(m)).length, 0);
  });

  it("learn-v3 off → LRN-3 404 and W2 {kind: openings} 404; nothing written", async () => {
    const m = await trainedMember("flagoff");
    process.env.FLAGS_OVERRIDE = FLAGS_OFF;
    const r = await post(m, body());
    assert.equal(r.res.status, 404);
    const s = await w.call("sessions", "POST", "/api/train/sessions", m, { body: { kind: "openings", source: "hub" }, headers: { "idempotency-key": w.uuid() } });
    assert.equal(s.res.status, 404, JSON.stringify(await s.json()));
    assert.equal((await openingCard(m)).length, 0);
    assert.equal(await count(w.db, Prisma.sql`SELECT count(*) AS n FROM training_sessions WHERE "userId" = ${m.id} AND kind::text = 'OPENINGS'`), 0);
  });

  it("the OPENINGS session: the due cards only, never the bank cap; the runner's W1 grade reviews the card", async () => {
    const m = await trainedMember("session");
    const made = cardOf(await post(m, body()));
    // Before it is due: an empty session, caught up.
    const early = await w.call("sessions", "POST", "/api/train/sessions", m, { body: { kind: "openings", source: "hub" }, headers: { "idempotency-key": w.uuid() } });
    const earlyJson = await early.json();
    assert.ok(early.res.status === 200 || early.res.status === 201, JSON.stringify(earlyJson));
    const emptyPayload = SessionPayload.parse(ok(SessionPayload).parse(earlyJson).data);
    assert.equal(emptyPayload.kind, "openings");
    assert.deepEqual(emptyPayload.items, []);
    assert.equal(emptyPayload.empty, "caughtup");

    const later = new Date(new Date(made.due).getTime() + 2 * HOUR);
    const capBefore = await bankCounters(m);
    const s = await w.call("sessions", "POST", "/api/train/sessions", m, { now: later, body: { kind: "openings", source: "hub" }, headers: { "idempotency-key": w.uuid() } });
    const sJson = await s.json();
    assert.equal(s.res.status, 201, JSON.stringify(sJson));
    const payload = SessionPayload.parse(ok(SessionPayload).parse(sJson).data);
    assert.equal(payload.kind, "openings");
    assert.equal(payload.header.title, "Opening lines");
    assert.equal(payload.countsTowardCap, false);
    assert.equal(payload.capRemaining, null);
    assert.equal(payload.items.length, 1);
    const item = payload.items[0]!;
    assert.equal(item.kind, "opening_line");
    assert.equal(item.cardRef, made.ref);
    assert.equal(item.orient, "w");
    assert.equal(item.sourceLabel, "Opening line · Italian Game · C50");
    assert.equal(item.opening?.slug, ITALIAN);
    assert.equal(item.opening?.plies.uci.slice(0, 5).join(" "), "e2e4 e7e5 g1f3 b8c6 f1c4");
    assert.ok(item.preview, "a due card carries its four intervals");
    assert.equal(payload.queueLabels[0]?.label, "Opening line · Italian Game · C50");

    const attempt: AttemptIn = {
      clientAttemptId: w.uuid(),
      sessionRef: payload.ref,
      itemId: item.itemId,
      cardRef: item.cardRef,
      puzzleId: null,
      kind: "opening_line",
      solved: true,
      firstTry: true,
      hintsUsed: 0,
      wrongMovesUci: [],
      solutionShown: false,
      timeMs: 30_000,
      grade: "good",
      suggestedGrade: "good",
      cardReps: item.cardReps,
      reviewedAt: new Date(later.getTime() + 60_000).toISOString(),
    };
    const g = await w.call("attempts", "POST", "/api/train/attempts", m, { now: new Date(later.getTime() + 61_000), body: { attempts: [attempt] } });
    const gJson = await g.json();
    assert.equal(g.res.status, 200, JSON.stringify(gJson));
    const result = ok(AttemptsResult).parse(gJson);
    assert.equal(result.data.results[0]?.status, "ok");
    assert.equal(result.data.results[0]?.card?.ref, made.ref);
    const after = (await openingCard(m))[0]!;
    assert.equal(after.reps, 2);
    assert.ok(after.due.getTime() > later.getTime() + DAY);
    assert.equal(await bankCounters(m), capBefore, "a graded opening line adds nothing to the bank counters");
    assert.equal(await themeRow(m), 0);

    const sum = await w.call("end", "POST", `/api/train/sessions/${payload.ref}/end`, m, { now: new Date(later.getTime() + 120_000), params: { ref: payload.ref }, body: { reason: "done" } });
    const sumJson = await sum.json();
    assert.equal(sum.res.status, 200, JSON.stringify(sumJson));
    const summary = SessionSummary.parse(ok(SessionSummary).parse(sumJson).data);
    assert.equal(summary.kind, "openings");
    assert.equal(summary.eyebrow, "Session summary · Opening lines");
    assert.equal(summary.stats.total, 1);
    assert.equal(summary.stats.solved, 1);
  });

  it("the OPENINGS session holds at most 10 lines, the oldest due first", async () => {
    const m = await trainedMember("ten");
    const slugs = await w.db.$queryRaw<{ slug: string }[]>(
      Prisma.sql`SELECT slug FROM openings WHERE "isActive" AND "isMainline" AND slug IS NOT NULL AND eco LIKE 'C%'
        AND array_length(regexp_split_to_array(trim(pgn), '\\s+'), 1) >= 9 ORDER BY popularity DESC, slug LIMIT 12`,
    );
    assert.equal(slugs.length, 12, "twelve drillable C-family mainlines in the catalogue");
    for (const [i, { slug }] of slugs.entries()) {
      const r = await post(m, body({ at: new Date(WORLD_NOW.getTime() + i * 60_000) }), { slug, now: new Date(WORLD_NOW.getTime() + i * 60_000) });
      assert.equal(r.res.status, 200, `${slug}: ${JSON.stringify(r.json)}`);
    }
    const cards = await openingCard(m);
    assert.equal(cards.length, 12);
    const latest = Math.max(...cards.map((c) => c.due.getTime()));
    const s = await w.call("sessions", "POST", "/api/train/sessions", m, { now: new Date(latest + HOUR), body: { kind: "openings", source: "hub" }, headers: { "idempotency-key": w.uuid() } });
    const sJson = await s.json();
    assert.equal(s.res.status, 201, JSON.stringify(sJson));
    const payload = SessionPayload.parse(ok(SessionPayload).parse(sJson).data);
    assert.equal(payload.items.length, 10);
    const byDue = [...cards].sort((a, b) => a.due.getTime() - b.due.getTime() || (a.itemKey < b.itemKey ? -1 : 1)).slice(0, 10).map((c) => c.itemKey);
    assert.deepEqual(
      payload.items.map((i) => i.cardRef),
      byDue,
    );
  });
});
