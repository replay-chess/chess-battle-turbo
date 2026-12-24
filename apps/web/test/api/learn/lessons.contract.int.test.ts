/**
 * Phase-08 plan §12.2 rows LRN-1, LRN-2 and "Lesson slots (int)", through the real route() handlers on a real Postgres:
 * the catalogue built by the product's pipelines (seeds, B3/B11, J7's Opera Game lesson, published with
 * `build.ts --reviewed-by=stage-a-local --publish`), members created as `@test.invalid` users and put into P5's
 * `member` training state by the real persona writer (games, mistakes, cards, the training profile), today's plan
 * frozen by P5's own R1 (`getTrainToday`). Every lesson row is written by LRN-2 itself. Time is pinned (`ctx.now`).
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only (stage A: rc-p8-wp7-pg, a clone of rc-p8-dev-pg):
 * the unpublish case flips `lessons."isPublished"` and restores it in `finally`.
 */
import "../../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { LessonDetail, LessonProgressOut, LessonProgressSummary } from "@repo/contracts/http/learn";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { Prisma } from "@repo/db";
import { buildDailyPlan, parseDailyPlan } from "@repo/db/json";
import type { LessonEvent } from "@repo/contracts/http/learn";
import type { Viewer } from "@/lib/auth/viewer";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, jsonOf, noParams, request } from "../../helpers/route-harness";
import { count, nonMember, trainWorld, WORLD_NOW, type Member } from "../train/train-world";
import { withCatalogLock } from "../../helpers/catalog-lock";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const SLUG = "morphy-opera-game";
const FLAGS_ON = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: "learn-v3:on,train:on" };

const start = (seq: number, o: { resume?: boolean; contentVersion?: number } = {}): LessonEvent => ({
  type: "start",
  seq,
  resume: o.resume ?? false,
  contentVersion: o.contentVersion ?? 1,
});
const cp = (seq: number, ply: number, result: "first_try" | "after_wrong" | "hint" | "shown"): LessonEvent => ({ type: "checkpoint", seq, ply, result });
const pos = (seq: number, ply: number): LessonEvent => ({ type: "position", seq, ply });
const complete = (seq: number, c: { hints?: number; shown?: number; firstTry?: number } = {}): LessonEvent => ({
  type: "complete",
  seq,
  hints: c.hints ?? 0,
  shown: c.shown ?? 0,
  firstTry: c.firstTry ?? 0,
  durationMs: 95_000,
});
/** The board's run (V3LessonComplete): 13.Rxd7 first try, 16.Qb8+ after a hint, 17.Rd8# first try → 2 stars. */
const designRun = (): LessonEvent[] => [start(1), pos(2, 20), pos(3, 24), cp(4, 25, "first_try"), pos(5, 30), cp(6, 31, "hint"), cp(7, 33, "first_try"), complete(8, { hints: 1, firstTry: 2 })];

describe("P8 lessons: LRN-1, LRN-2 and the lesson slot resolvers (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = trainWorld(url ?? "");
  const saved: Record<string, string | undefined> = {};
  let progressGet: RouteHandler;
  let progressPost: RouteHandler;
  let lessonGet: RouteHandler;
  const events: { event: string; props: Record<string, unknown>; who: string }[] = [];
  let restoreSink: () => void = () => undefined;
  let lessonId: bigint;

  before(async () => {
    for (const k of Object.keys(FLAGS_ON)) saved[k] = process.env[k];
    Object.assign(process.env, FLAGS_ON);
    await w.setup();
    progressGet = (await import("@/app/api/learn/progress/route")).GET as RouteHandler;
    progressPost = (await import("@/app/api/learn/lessons/[slug]/progress/route")).POST as RouteHandler;
    lessonGet = (await import("@/app/api/learn/lessons/[slug]/route")).GET as RouteHandler;
    const { setLearnEventSink } = await import("@/lib/learn/events.server");
    restoreSink = setLearnEventSink((event, props, who) => void events.push({ event, props, who }));
    const rows = await w.db.$queryRaw<{ id: bigint; pub: boolean }[]>(Prisma.sql`SELECT id, "isPublished" AS pub FROM lessons WHERE slug = ${SLUG}`);
    assert.ok(rows[0]?.pub, "the Opera Game lesson is published on the test database (J7 --publish)");
    lessonId = rows[0]!.id;
  });
  after(async () => {
    restoreSink();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await w.teardown();
  });
  /** Next's Data Cache stand-in (JSON round trip, keyed by the key parts), so statement counts are production's. */
  const store = new Map<string, string>();
  const dataCache = <T>(fn: () => Promise<T>, keyParts: string[]) => async (): Promise<T> => {
    const key = keyParts.join("|");
    if (!store.has(key)) store.set(key, JSON.stringify(await fn()));
    return JSON.parse(store.get(key)!) as T;
  };
  const deps = (o: Parameters<typeof installTestDeps>[0] = {}) => installTestDeps({ ...o, overrides: { dataCache: dataCache as never, ...o.overrides } });

  beforeEach(() => {
    store.clear();
    events.length = 0;
    process.env.FLAGS_OVERRIDE = FLAGS_ON.FLAGS_OVERRIDE;
  });

  async function post(m: Member, body: unknown, o: { viewer?: Viewer; now?: Date; raw?: string; contentType?: string; slug?: string; referer?: string } = {}) {
    const t = deps({
      userId: `user_${m.ref}`,
      viewer: o.viewer ?? w.viewerOf(m),
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: (o.now ?? WORLD_NOW).getTime(),
    });
    try {
      const slug = o.slug ?? SLUG;
      const res = await progressPost(
        request(`/api/learn/lessons/${slug}/progress`, {
          method: "POST",
          headers: {
            "content-type": o.contentType ?? "application/json",
            referer: o.referer ?? `http://localhost:3000/learn/lessons/${slug}?from=legend`,
          },
          body: o.raw ?? JSON.stringify(body),
        }),
        noParams({ slug }),
      );
      for (const task of t.recorded.afterTasks.splice(0)) await task();
      const line = [...t.recorded.logs].reverse().find((l) => l.message === "api");
      return {
        res,
        json: await jsonOf(res),
        statements: Number(line?.context.dbStatements ?? NaN),
        spans: [...t.recorded.spans],
        messages: t.recorded.messages.map((x) => ({ message: x.message, context: x.context as { tags?: Record<string, string>; extra?: Record<string, unknown> } })),
      };
    } finally {
      t.restore();
    }
  }

  async function get(m: Member, query: string, o: { viewer?: Viewer } = {}) {
    const t = deps({ userId: `user_${m.ref}`, viewer: o.viewer ?? w.viewerOf(m), env: { ROUTE_VALIDATE_RESPONSES: "1" }, clock: WORLD_NOW.getTime() });
    try {
      const res = await progressGet(request(`/api/learn/progress?${query}`), noParams());
      const line = [...t.recorded.logs].reverse().find((l) => l.message === "api");
      return { res, json: await jsonOf(res), statements: Number(line?.context.dbStatements ?? NaN) };
    } finally {
      t.restore();
    }
  }

  /** Native N3: the lesson and the viewer's progress in it. */
  async function lesson(m: Member, o: { viewer?: Viewer; slug?: string } = {}) {
    const slug = o.slug ?? SLUG;
    const t = deps({ userId: `user_${m.ref}`, viewer: o.viewer ?? w.viewerOf(m), env: { ROUTE_VALIDATE_RESPONSES: "1" }, clock: WORLD_NOW.getTime() });
    try {
      const res = await lessonGet(request(`/api/learn/lessons/${slug}`), noParams({ slug }));
      const line = [...t.recorded.logs].reverse().find((l) => l.message === "api");
      return { res, json: await jsonOf(res), statements: Number(line?.context.dbStatements ?? NaN) };
    } finally {
      t.restore();
    }
  }

  const progressRow = async (m: Member) =>
    (
      await w.db.$queryRaw<{ status: string; attempts: number; bestStars: number; lastStars: number; lastPly: number | null; checkpoints: unknown; lastSeq: number }[]>(
        Prisma.sql`SELECT status::text, attempts, "bestStars", "lastStars", "lastPly", checkpoints, "lastSeq" FROM lesson_progress WHERE "userId" = ${m.id} AND "lessonId" = ${lessonId}`,
      )
    )[0];
  const lessonsDone = (m: Member) => count(w.db, Prisma.sql`SELECT COALESCE(sum("lessonsDone"), 0) AS n FROM training_days WHERE "userId" = ${m.id}`);

  /** A member in P5's `dev-member` state (real games, mistakes, cards, profile) with today's plan frozen by P5's R1. */
  async function trainedMember(label: string): Promise<Member> {
    const m = await w.member(label);
    await w.persona(m, "dev-member");
    const { getTrainToday } = await import("@/lib/train/today.server");
    const t = installTestDeps({ clock: WORLD_NOW.getTime() });
    try {
      await getTrainToday(w.viewerOf(m), WORLD_NOW);
    } finally {
      t.restore();
    }
    return m;
  }

  it("LRN-2: start → 3 checkpoints → complete answers 2 stars; the row, the day and the events are written once", async () => {
    const m = await trainedMember("lrn2");
    const before = await lessonsDone(m);
    const r = await post(m, { runId: w.uuid(), events: designRun() });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const out = LessonProgressOut.parse(ok(LessonProgressOut).parse(r.json).data);
    assert.equal(out.status, "completed");
    assert.equal(out.stars, 2);
    assert.equal(out.bestStars, 2);
    assert.equal(out.attempts, 1);
    assert.equal(out.lastPly, null);
    assert.equal(out.milestone, "first_lesson");
    assert.equal(out.next, null, "from=legend: the Opera Game is Morphy's only published lesson");
    assert.ok(r.statements <= 6, `≤ 6 statements (§9.1), got ${r.statements}`);
    assert.ok(r.spans.includes("learn.progress.apply"), `the apply span (§10.2): ${r.spans.join(",")}`);
    assert.equal(r.messages.length, 0, "no warning on a clean batch");
    const row = await progressRow(m);
    assert.deepEqual(row?.checkpoints, { "25": "first_try", "31": "hint", "33": "first_try" });
    assert.equal(row?.status, "COMPLETED");
    assert.equal((await lessonsDone(m)) - before, 1);
    assert.deepEqual(
      events.map((e) => e.event),
      ["learn_lesson_started", "learn_lesson_checkpoint", "learn_lesson_checkpoint", "learn_lesson_checkpoint", "learn_lesson_completed"],
    );
    assert.deepEqual(events[0]!.props, { slug: SLUG, resume: false, from: "legend", attempt_no: 1, app_env: "test" });
    assert.equal(events[4]!.props.stars, 2);
    assert.equal(events[4]!.props.duration_s, 95);
    assert.equal(events[4]!.who, m.ref);
  });

  it("LRN-2: the same batch twice → the identical answer, attempts and lessonsDone unchanged, no second event", async () => {
    const m = await trainedMember("dup");
    const body = { runId: w.uuid(), events: designRun() };
    const first = await post(m, body);
    const done1 = await lessonsDone(m);
    events.length = 0;
    const second = await post(m, body);
    assert.equal(second.res.status, 200);
    assert.deepEqual(second.json, first.json);
    assert.equal(await lessonsDone(m), done1, "lessonsDone +1 exactly once");
    assert.equal((await progressRow(m))?.attempts, 1);
    assert.deepEqual(events, []);
  });

  it("LRN-2: a text/plain beacon body is accepted; out-of-order events apply in seq order", async () => {
    const m = await trainedMember("beacon");
    const runId = w.uuid();
    const r = await post(m, null, { raw: JSON.stringify({ runId, events: [pos(3, 24), start(1), pos(2, 21)] }), contentType: "text/plain;charset=UTF-8" });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const out = ok(LessonProgressOut).parse(r.json).data;
    assert.equal(out.status, "in_progress");
    assert.equal(out.lastPly, 24);
    assert.equal(out.stars, null);
    assert.equal((await progressRow(m))?.lastSeq, 3);
  });

  it("LRN-2: a content mismatch → 409 conflict {reason: content_version_mismatch, contentVersion}; nothing written", async () => {
    const m = await trainedMember("mismatch");
    const r = await post(m, { runId: w.uuid(), events: [start(1, { contentVersion: 7 }), pos(2, 20)] });
    assert.equal(r.res.status, 409);
    const env = ErrorEnvelope.parse(r.json);
    assert.equal(env.error.code, "conflict");
    assert.deepEqual(env.error.details, { reason: "content_version_mismatch", contentVersion: 1 });
    assert.equal(await progressRow(m), undefined, "the transaction rolled back the row it created");
    // plan §10.2: the 409 is reported as `lesson.content_mismatch {slug, client, server}` inside the apply span.
    assert.ok(r.spans.includes("learn.progress.apply"), r.spans.join(","));
    const msg = r.messages.find((x) => x.message === "lesson.content_mismatch");
    assert.ok(msg, "lesson.content_mismatch captured");
    assert.deepEqual([msg.context.tags?.slug, msg.context.extra?.client, msg.context.extra?.server], [SLUG, 7, 1]);
  });

  it("LRN-2: an invalid checkpoint ply → 400 validation_failed; an unknown or unpublished lesson → 404", () => withCatalogLock(w.db, async () => {
      const m = await trainedMember("invalid");
      const bad = await post(m, { runId: w.uuid(), events: [start(1), cp(2, 24, "first_try")] });
      assert.equal(bad.res.status, 400);
      assert.equal(ErrorEnvelope.parse(bad.json).error.code, "validation_failed");
      const unknown = await post(m, { runId: w.uuid(), events: [start(1)] }, { slug: "no-such-lesson" });
      assert.equal(unknown.res.status, 404);
      await w.db.$executeRaw(Prisma.sql`UPDATE lessons SET "isPublished" = false WHERE id = ${lessonId}`);
      store.clear(); // what INT-R's revalidateTag("lessons") does after an unpublish
      try {
        const hidden = await post(m, { runId: w.uuid(), events: [start(1)] });
        assert.equal(hidden.res.status, 404);
        const { resolveLessonForPattern } = await import("@/lib/learn/slots.server");
        const t = deps({});
        try {
          assert.equal(await resolveLessonForPattern("sacrifice"), null, "the P6 resolver never returns an unpublished lesson");
        } finally {
          t.restore();
        }
      } finally {
        await w.db.$executeRaw(Prisma.sql`UPDATE lessons SET "isPublished" = true WHERE id = ${lessonId}`);
        store.clear();
      }
  }));

  it("LRN-1/LRN-2: a non-member (R) → 402 subscription_required; with learn-v3 off → 404", async () => {
    const m = await w.member("nonmember");
    const r2 = await post(m, { runId: w.uuid(), events: [start(1)] }, { viewer: nonMember(w, m) });
    assert.equal(r2.res.status, 402);
    assert.equal(ErrorEnvelope.parse(r2.json).error.code, "subscription_required");
    const r1 = await get(m, "scope=all", { viewer: nonMember(w, m) });
    assert.equal(r1.res.status, 402);
    process.env.FLAGS_OVERRIDE = "learn-v3:off";
    const off2 = await post(m, { runId: w.uuid(), events: [start(1)] });
    const off1 = await get(m, "scope=all");
    assert.equal(off2.res.status, 404);
    assert.equal(off1.res.status, 404);
  });

  it("LRN-2: the plan's lesson step bit is set when the lesson completes on the plan's day", async () => {
    const m = await trainedMember("planbit");
    // Today's plan, frozen by P5's R1, plus the lesson step P8's resolver gives it (WP-9 wires the same call into
    // P5's plan builder: `nextLessonForPlan(viewer, {focusTheme})`).
    const { nextLessonForPlan } = await import("@/lib/learn/slots.server");
    const t = deps({});
    let card;
    try {
      card = await nextLessonForPlan(w.viewerOf(m), { focusTheme: "fork" });
    } finally {
      t.restore();
    }
    assert.equal(card?.slug, SLUG);
    assert.equal(card?.href, `/learn/lessons/${SLUG}?from=plan`);
    const day = await w.db.$queryRaw<{ day: string; plan: unknown; planDone: number }[]>(
      Prisma.sql`SELECT to_char(day, 'YYYY-MM-DD') AS day, plan, "planDone" FROM training_days WHERE "userId" = ${m.id} AND plan IS NOT NULL ORDER BY day DESC LIMIT 1`,
    );
    const plan = parseDailyPlan(day[0]!.plan)!;
    const withLesson = buildDailyPlan({ ...plan, steps: [...plan.steps.slice(0, 2), { kind: "lesson", title: card!.title, subtitle: `Legend lesson · ${card!.minutes} min`, estMin: card!.minutes, href: card!.href }] });
    const bit = 1 << (withLesson.steps.length - 1);
    await w.db.$executeRaw(Prisma.sql`UPDATE training_days SET plan = ${JSON.stringify(withLesson)}::jsonb WHERE "userId" = ${m.id} AND day = ${day[0]!.day}::date`);
    const r = await post(m, { runId: w.uuid(), events: designRun() }, { referer: `http://localhost:3000/learn/lessons/${SLUG}?from=plan` });
    assert.equal(r.res.status, 200);
    const out = ok(LessonProgressOut).parse(r.json).data;
    assert.equal(out.planDone & bit, bit, "the lesson step's bit");
    const stored = await count(w.db, Prisma.sql`SELECT "planDone" AS n FROM training_days WHERE "userId" = ${m.id} AND day = ${day[0]!.day}::date`);
    assert.equal(stored & bit, bit);
    assert.equal(events[0]!.props.from, "plan");
  });

  it("LRN-2: the milestone only the first time; a replay keeps Best; a resumed run counts no attempt", async () => {
    const m = await trainedMember("milestone");
    const first = ok(LessonProgressOut).parse((await post(m, { runId: w.uuid(), events: [start(1), cp(2, 25, "first_try"), cp(3, 31, "first_try"), cp(4, 33, "first_try"), complete(5, { firstTry: 3 })] })).json).data;
    assert.equal(first.milestone, "first_lesson");
    assert.equal(first.stars, 3);
    const later = new Date(WORLD_NOW.getTime() + 10 * 60_000);
    const replay = ok(LessonProgressOut).parse((await post(m, { runId: w.uuid(), events: [start(1), cp(2, 25, "shown"), cp(3, 31, "shown"), cp(4, 33, "hint"), complete(5, { shown: 2, hints: 1 })] }, { now: later })).json).data;
    assert.equal(replay.milestone, null);
    assert.equal(replay.stars, 1);
    assert.equal(replay.bestStars, 3, "Best: 3 stars kept after a 1-star replay");
    assert.equal(replay.attempts, 2);
    const resume = ok(LessonProgressOut).parse((await post(m, { runId: w.uuid(), events: [start(1, { resume: true }), pos(2, 22)] }, { now: later })).json).data;
    assert.equal(resume.attempts, 2);
    assert.equal(resume.status, "completed");
  });

  it("LRN-1: per legend and scope=all; an unknown legend → 404; one statement", async () => {
    const m = await trainedMember("lrn1");
    const before = LessonProgressSummary.parse(ok(LessonProgressSummary).parse((await get(m, "legend=paul-morphy")).json).data);
    assert.deepEqual(before.legends, [{ legendSlug: "paul-morphy", legendShort: "Morphy", done: 0, total: 1, nextSlug: SLUG, lessons: [{ slug: SLUG, status: "not_started", bestStars: 0 }] }]);
    await post(m, { runId: w.uuid(), events: [start(1), pos(2, 22)] });
    const mid = ok(LessonProgressSummary).parse((await get(m, "scope=all")).json).data;
    assert.equal(mid.legends.find((l) => l.legendSlug === "paul-morphy")?.lessons[0]?.status, "in_progress");
    await post(m, { runId: w.uuid(), events: designRun() });
    const all = await get(m, "scope=all");
    const after = ok(LessonProgressSummary).parse(all.json).data;
    assert.deepEqual(after.legends.find((l) => l.legendSlug === "paul-morphy"), {
      legendSlug: "paul-morphy",
      legendShort: "Morphy",
      done: 1,
      total: 1,
      nextSlug: null,
      lessons: [{ slug: SLUG, status: "completed", bestStars: 2 }],
    });
    assert.equal(all.statements, 1, "Q-L3 only (the lessons index and the legends volume come from the cache)");
    const noLessons = ok(LessonProgressSummary).parse((await get(m, "legend=garry-kasparov")).json).data;
    assert.deepEqual(noLessons.legends, [{ legendSlug: "garry-kasparov", legendShort: "Kasparov", done: 0, total: 0, nextSlug: null, lessons: [] }]);
    const unknown = await get(m, "legend=no-such-legend");
    assert.equal(unknown.res.status, 404);
    const both = await get(m, "legend=paul-morphy&scope=all");
    assert.equal(both.res.status, 400, "the query is one of the two forms (strict)");
  });

  it("native N3: GET /api/learn/lessons/{slug}: the whole lesson and the viewer's own progress; one statement warm; nothing written", async () => {
    const m = await trainedMember("n3");
    const first = await lesson(m);
    assert.equal(first.res.status, 200, JSON.stringify(first.json));
    assert.equal(first.res.headers.get("cache-control"), "private, no-store");
    const data = ok(LessonDetail).parse(first.json).data;
    assert.equal(data.progress, null, "never started");
    const { getLessonPayload } = await import("@/lib/data/catalog/lessons");
    const t = deps({});
    try {
      assert.deepEqual(data.lesson, await getLessonPayload(SLUG), "what the web player gets as a prop");
    } finally {
      t.restore();
    }
    assert.equal(data.lesson.steps.length, data.lesson.endPly - data.lesson.startPly);
    assert.equal(await progressRow(m), undefined, "the read writes no progress row");

    await post(m, { runId: w.uuid(), events: [start(1), pos(2, 24), cp(3, 25, "hint")] });
    const mid = await lesson(m);
    assert.deepEqual(ok(LessonDetail).parse(mid.json).data.progress, {
      status: "in_progress", lastPly: 24, contentVersion: 1, bestStars: 0, lastStars: 0, attempts: 1, checkpoints: { "25": "hint" },
    });
    assert.equal(mid.statements, 1, "the progress read only (the lesson comes from the cache)");
    const other = await trainedMember("n3other");
    assert.equal(ok(LessonDetail).parse((await lesson(other)).json).data.progress, null, "another member's progress is never shown");
  });

  it("native N3: unknown lesson → 404; a non-member → 402; learn-v3 off → 404", async () => {
    const m = await w.member("n3gate");
    assert.equal((await lesson(m, { slug: "no-such-lesson" })).res.status, 404);
    const lapsed = await lesson(m, { viewer: nonMember(w, m) });
    assert.equal(lapsed.res.status, 402);
    assert.ok(!JSON.stringify(lapsed.json).includes("steps"));
    process.env.FLAGS_OVERRIDE = "learn-v3:off";
    assert.equal((await lesson(m)).res.status, 404);
  });

  it("native N4: `from` in the body wins over the Referer (an app sends none) and is recorded as the entry", async () => {
    const m = await trainedMember("n4");
    const r = await post(m, { runId: w.uuid(), from: "guide", events: [start(1)] }, { referer: `http://localhost:3000/learn/lessons/${SLUG}?from=legend` });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal(events[0]!.props.from, "guide");
    const bad = await post(m, { runId: w.uuid(), from: "ads", events: [start(1)] });
    assert.equal(bad.res.status, 400);
  });

  it("Lesson slots (int): the resolvers on the published catalogue and the member's rows", async () => {
    const m = await trainedMember("slots");
    const slots = await import("@/lib/learn/slots.server");
    const t = deps({});
    try {
      assert.deepEqual(await slots.resolveLessonForPattern("sacrifice"), {
        slug: SLUG,
        title: "The Opera Game",
        sub: "Paul Morphy vs Duke of Brunswick & Count Isouard, 1858",
      });
      assert.equal(await slots.resolveLessonForPattern("fork"), null, "no published lesson is tagged fork yet (WP-0 §4.4: owner content)");
      assert.equal(await slots.resolveLessonForPattern("rc:timePressure"), null);
      const fork = await slots.lessonCardFor(w.viewerOf(m), { theme: "fork", from: "summary" });
      assert.deepEqual(fork, { slug: SLUG, title: "Morphy's Opera Game", sub: "Paul Morphy vs Duke of Brunswick & Count Isouard, 1858", minutes: 4, href: `/learn/lessons/${SLUG}?from=summary` });
      const pin = await slots.lessonCardMatchFor(w.viewerOf(m), { theme: "pin", from: "bank" });
      assert.equal(pin?.themeMatched, true);
      assert.equal(pin?.card.title, "pins in Morphy's Opera Game");
    } finally {
      t.restore();
    }
    await post(m, { runId: w.uuid(), events: designRun() });
    const t2 = deps({});
    try {
      assert.equal(await slots.nextLessonForPlan(w.viewerOf(m), { focusTheme: "pin" }), null, "every published lesson is completed");
      assert.equal((await slots.lessonCardFor(w.viewerOf(m), { theme: "pin", from: "summary" }))?.slug, SLUG, "a completed tagged lesson is still the theme's card");
      assert.equal(await slots.lessonCardFor(w.viewerOf(m), { theme: "fork", from: "summary" }), null);
      const summary = await slots.getLessonProgressSummary(w.viewerOf(m));
      assert.equal(summary.legends.find((l) => l.legendSlug === "paul-morphy")?.done, 1);
    } finally {
      t2.restore();
    }
  });
});
