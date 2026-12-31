/**
 * Phase-08 plan §12.2 "Lesson slots (int)" and §4 S13 L1–L5, on P5's own payloads through the real route() handlers
 * on a real Postgres: the catalogue built by the product's pipelines (seeds, B3/B11, J7's Opera Game lesson published
 * with `build.ts --publish`), members created as `@test.invalid` users and put into their state by the real persona
 * writers (P5's `bank-member` / `bank-caughtup` with games, mistakes and cards; P8's `learn-opening-due` and
 * `learn-caughtup-fork`), today's plan frozen by P5's own R1, a bank session created, graded and ended through W2, W1
 * and the end route. Time is pinned (`ctx.now`).
 *
 *   R1 /api/train/today   plan step 3 (L2), `lessons` (L1), `openingLines` (L5); absent with `learn-v3` off
 *   R2 /api/train/bank    `lesson` only in `caughtup` (L4, C-06); fork is untagged → the Opera Game, theme_matched false
 *   summary               `summaryLessonCard` on a real session summary (L3, C-05)
 *   learn_lesson_slot_shown once per member, slot and day
 *
 * Skipped unless TEST_DATABASE_URL is set (a throwaway copy: `run/int2/int.sh`).
 */
import "@/test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { ok } from "@repo/contracts/http/envelope";
import { BankPage, SessionPayload, SessionSummary, TrainToday, type AttemptIn, type TrainItem } from "@repo/contracts/http/train";
import { Prisma } from "@repo/db";
import type { LessonEvent } from "@repo/contracts/http/learn";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, noParams, request } from "@/test/helpers/route-harness";
import { trainWorld, WORLD_NOW, type Member } from "@/test/api/train/train-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const SLUG = "morphy-opera-game";
const FLAGS = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" };
const ON = "learn-v3:on,train:on";
const OFF = "learn-v3:off,train:on";
const MIN = 60_000;

describe("P8 lights up: the lesson slots and Learn rows in P5's payloads (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = trainWorld(url ?? "");
  const saved: Record<string, string | undefined> = {};
  const events: { props: Record<string, unknown>; who: string }[] = [];
  let restoreSink: () => void = () => undefined;
  let lesson: { themes: string[]; durationSec: number; title: string; idea: string };

  before(async () => {
    for (const k of [...Object.keys(FLAGS), "FLAGS_OVERRIDE"]) saved[k] = process.env[k];
    Object.assign(process.env, FLAGS);
    await w.setup();
    const { setSlotEventSink } = await import("./slot-common.server");
    restoreSink = setSlotEventSink((props, who) => void events.push({ props, who }));
    const rows = await w.db.$queryRaw<{ themes: string[]; durationSec: number; title: string; idea: string; pub: boolean }[]>(
      Prisma.sql`SELECT themes, "durationSec", title, idea, "isPublished" AS pub FROM lessons WHERE slug = ${SLUG}`,
    );
    assert.ok(rows[0]?.pub, "the Opera Game lesson is published on the test database (J7 --publish)");
    lesson = rows[0]!;
    assert.ok(!lesson.themes.includes("fork"), "no published lesson is tagged fork (owner content): the fork slots fall back");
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
    process.env.FLAGS_OVERRIDE = ON;
  });

  /** Lets the sampled event's after()-task run (setImmediate, then the sink). */
  const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
  };
  const minutes = () => Math.min(60, Math.max(1, Math.round(lesson.durationSec / 60)));
  const slotEvents = (slot: string) => events.filter((e) => e.props.slot === slot);
  /** A provider called directly (outside a route): the route deps' Data Cache stand-in, the pinned clock. */
  async function direct<T>(fn: () => Promise<T>): Promise<T> {
    const t = installTestDeps({ clock: WORLD_NOW.getTime() });
    try {
      return await fn();
    } finally {
      t.restore();
    }
  }

  async function today(m: Member, now = WORLD_NOW): Promise<TrainToday> {
    const r = await w.call("today", "GET", "/api/train/today", m, { now });
    assert.equal(r.res.status, 200, await r.res.clone().text());
    return ok(TrainToday).parse(await r.json()).data;
  }
  async function bank(m: Member): Promise<BankPage> {
    const r = await w.call("bank", "GET", "/api/train/bank", m);
    assert.equal(r.res.status, 200, await r.res.clone().text());
    return ok(BankPage).parse(await r.json()).data as BankPage;
  }
  async function p08(m: Member, name: string) {
    const [{ writeP08Persona }, { loadP08Deps }] = await Promise.all([import("@repo/db/seed/p08-personas"), import("@/scripts/dev/p08-deps")]);
    return writeP08Persona(w.db, m.email, name, { now: WORLD_NOW, deps: await loadP08Deps() });
  }

  it("R1, learn-v3 on: plan step 3 is the Opera Game lesson, the legends row and the (empty) opening lines", async () => {
    const m = await w.member("lu-today");
    await w.persona(m, "bank-member");
    const t = await today(m);
    const kinds = t.plan.steps.map((s) => s.kind);
    assert.equal(kinds[kinds.length - 1], "lesson", `plan ${kinds.join(",")}`);
    const step = t.plan.steps[t.plan.steps.length - 1]!;
    assert.equal(step.title, "Legend lesson: Morphy's Opera Game");
    assert.equal(step.subtitle, `${lesson.idea} · ~${minutes()} min`);
    assert.equal(step.href, `/learn/lessons/${SLUG}?from=plan`);
    assert.equal(step.estMin, minutes());
    assert.equal(t.plan.total, t.plan.steps.length);
    assert.deepEqual(t.lessons, [{ legendSlug: "paul-morphy", legendShort: "Morphy", done: 0, total: 1, nextSlug: SLUG }]);
    assert.deepEqual(t.openingLines, { due: 0, total: 0, nextDueLabel: null });
    await settle();
    assert.deepEqual(
      slotEvents("plan_step").map((e) => e.props),
      [{ slot: "plan_step", slug: SLUG, theme_matched: lesson.themes.includes(t.plan.steps.find((s) => s.kind === "puzzles")?.href.match(/theme=([a-zA-Z]+)/)?.[1] ?? ""), app_env: "test" }],
    );
    assert.deepEqual(slotEvents("hub_row").map((e) => [e.props.slug, e.who]), [[SLUG, m.ref]]);

    // The plan is frozen: a second read keeps step 3 and samples no new event the same day.
    const again = await today(m, new Date(WORLD_NOW.getTime() + 5 * MIN));
    assert.deepEqual(again.plan.steps, t.plan.steps);
    await settle();
    assert.equal(slotEvents("plan_step").length, 1);
    assert.equal(slotEvents("hub_row").length, 1, "1 per member, slot and day");
  });

  it("R1, learn-v3 off: P5's payload (two steps, no Learn fields), nothing sampled", async () => {
    process.env.FLAGS_OVERRIDE = OFF;
    const m = await w.member("lu-off");
    await w.persona(m, "bank-member");
    const t = await today(m);
    assert.ok(!t.plan.steps.some((s) => s.kind === "lesson"), "no lesson step");
    assert.equal(t.plan.steps.length, 2);
    assert.equal("lessons" in t, false);
    assert.equal("openingLines" in t, false);
    await settle();
    assert.equal(events.length, 0);
  });

  it("R1 opening lines (D8-10): Q-T1 over the member's OPENING card, due and next due", async () => {
    const m = await w.member("lu-open");
    await w.persona(m, "bank-member");
    const report = await p08(m, "learn-opening-due");
    assert.equal(report.cards, 1);
    const t = await today(m);
    assert.deepEqual(t.openingLines, { due: 1, total: 1, nextDueLabel: null });
    // Two hours earlier the card (due an hour before WORLD_NOW) is still to come: "Today 18:00" (UTC member).
    const m2 = await w.member("lu-open-next");
    await w.persona(m2, "bank-member");
    await p08(m2, "learn-opening-due");
    const early = await today(m2, new Date(WORLD_NOW.getTime() - 2 * 60 * MIN));
    assert.deepEqual(early.openingLines, { due: 0, total: 1, nextDueLabel: "Today 18:00" });
    // The bank cap never counts the opening card (D8-10).
    assert.equal(t.allTraining.bank.total, (await bank(m)).counts.all);
  });

  it("R2 caught up (learn-caughtup-fork): the Opera Game card on the fork focus, theme_matched false; off → null", async () => {
    const m = await w.member("lu-caught");
    await w.persona(m, "bank-caughtup");
    await p08(m, "learn-caughtup-fork");
    const page = await bank(m);
    assert.equal(page.state, "caughtup");
    assert.equal(page.focusTheme.key, "fork");
    assert.deepEqual(page.lesson, { slug: SLUG, title: "Morphy's Opera Game", minutes: minutes(), href: `/learn/lessons/${SLUG}?from=bank` });
    await settle();
    assert.deepEqual(
      slotEvents("bank_caughtup").map((e) => e.props),
      [{ slot: "bank_caughtup", slug: SLUG, theme_matched: false, app_env: "test" }],
    );

    process.env.FLAGS_OVERRIDE = OFF;
    assert.equal((await bank(m)).lesson, null, "hidden with learn-v3 off");
  });

  it("R2 not caught up: no lesson card (only the caughtup state carries one)", async () => {
    const m = await w.member("lu-bankdef");
    await w.persona(m, "bank-member");
    const page = await bank(m);
    assert.equal(page.state, "default");
    assert.equal(page.lesson, null);
    await settle();
    assert.equal(slotEvents("bank_caughtup").length, 0);
  });

  it("summary (C-05): a real bank session's summary gets the lesson card for its top theme", async () => {
    const m = await w.member("lu-summary");
    await w.persona(m, "bank-member");
    const created = await w.call("sessions", "POST", "/api/train/sessions", m, { body: { kind: "bank", source: "hub" }, headers: { "Idempotency-Key": w.uuid() } });
    assert.equal(created.res.status, 201, await created.res.clone().text());
    const p = ok(SessionPayload).parse(await created.json()).data;
    const at = new Date(WORLD_NOW.getTime() + MIN);
    const attempts: AttemptIn[] = p.items.map((it: TrainItem, i) => ({
      clientAttemptId: w.uuid(),
      sessionRef: p.ref,
      itemId: it.itemId,
      cardRef: it.cardRef,
      puzzleId: it.puzzleId,
      kind: it.kind,
      solved: true,
      firstTry: true,
      hintsUsed: 0,
      wrongMovesUci: [],
      solutionShown: false,
      timeMs: 9_000,
      grade: "good",
      suggestedGrade: "good",
      cardReps: it.cardReps,
      reviewedAt: new Date(at.getTime() + i * MIN).toISOString(),
    }));
    const a = await w.call("attempts", "POST", "/api/train/attempts", m, { body: { attempts }, now: new Date(at.getTime() + 10 * MIN) });
    assert.equal(a.res.status, 200, await a.res.clone().text());
    const end = await w.call("end", "POST", `/api/train/sessions/${p.ref}/end`, m, { params: { ref: p.ref }, body: { reason: "done" }, now: new Date(at.getTime() + 11 * MIN) });
    assert.equal(end.res.status, 200, await end.res.clone().text());
    const summary = ok(SessionSummary).parse(await end.json()).data;
    assert.ok(summary.themes.length > 0, "the graded session has themes");
    const top = summary.themes[0]!;

    const { summaryLessonCard } = await import("./lesson-card.server");
    const card = await direct(() => summaryLessonCard(w.viewerOf(m), summary));
    const matched = lesson.themes.includes(top.key);
    const { themePluralLabel } = await import("@repo/chess-training/themes");
    assert.deepEqual(card, {
      slug: SLUG,
      title: matched ? `${themePluralLabel(top.key).toLowerCase()} in Morphy's Opera Game` : "Morphy's Opera Game",
      minutes: minutes(),
      href: `/learn/lessons/${SLUG}?from=summary`,
    });
    // A fork session (the board's example) falls back to the Opera Game, unmatched (no lesson is tagged fork).
    const fork = await direct(() => summaryLessonCard(w.viewerOf(m), { themes: [{ key: "fork", label: "Forks", n: 3 }] }));
    assert.equal(fork?.title, "Morphy's Opera Game");
    await settle();
    assert.deepEqual(
      slotEvents("summary").map((e) => e.props.theme_matched),
      [matched],
      "sampled once a day: the second card is not sent",
    );
    // The route's own `next.lesson` (the hook line in sessions.server.ts calls this provider): the same card.
    assert.deepEqual(summary.next.lesson, card);

    process.env.FLAGS_OVERRIDE = OFF;
    assert.equal(await direct(() => summaryLessonCard(w.viewerOf(m), summary)), null, "hidden with learn-v3 off");
  });

  it("every lesson completed: no plan step, the legends row links nowhere next, the card stays the theme's", async () => {
    const m = await w.member("lu-done");
    await w.persona(m, "bank-member");
    // The lesson is completed by LRN-2 itself (the board's run: 13.Rxd7 first try, 16.Qb8+ after a hint, 17.Rd8#).
    const v = (await w.db.$queryRaw<{ v: number }[]>(Prisma.sql`SELECT "contentVersion" AS v FROM lessons WHERE slug = ${SLUG}`))[0]!.v;
    const run: LessonEvent[] = [
      { type: "start", seq: 1, resume: false, contentVersion: v },
      { type: "position", seq: 2, ply: 20 },
      { type: "position", seq: 3, ply: 24 },
      { type: "checkpoint", seq: 4, ply: 25, result: "first_try" },
      { type: "position", seq: 5, ply: 30 },
      { type: "checkpoint", seq: 6, ply: 31, result: "hint" },
      { type: "checkpoint", seq: 7, ply: 33, result: "first_try" },
      { type: "complete", seq: 8, hints: 1, shown: 0, firstTry: 2, durationMs: 95_000 },
    ];
    const post = (await import("@/app/api/learn/lessons/[slug]/progress/route")).POST as RouteHandler;
    const h = installTestDeps({ userId: `user_${m.ref}`, viewer: w.viewerOf(m), env: { ROUTE_VALIDATE_RESPONSES: "1" }, clock: WORLD_NOW.getTime() - 30 * MIN });
    try {
      const res = await post(
        request(`/api/learn/lessons/${SLUG}/progress`, {
          method: "POST",
          headers: { "content-type": "application/json", referer: `http://localhost:3000/learn/lessons/${SLUG}?from=legend` },
          body: JSON.stringify({ runId: w.uuid(), events: run }),
        }),
        noParams({ slug: SLUG }),
      );
      assert.equal(res.status, 200, await res.clone().text());
    } finally {
      h.restore();
    }
    const status = await w.db.$queryRaw<{ s: string }[]>(Prisma.sql`SELECT status::text AS s FROM lesson_progress WHERE "userId" = ${m.id}`);
    assert.deepEqual(status.map((r) => r.s), ["COMPLETED"]);
    const t = await today(m);
    assert.ok(!t.plan.steps.some((s) => s.kind === "lesson"), "nothing left for the plan");
    assert.deepEqual(t.lessons, [{ legendSlug: "paul-morphy", legendShort: "Morphy", done: 1, total: 1, nextSlug: null }]);
    const { summaryLessonCard } = await import("./lesson-card.server");
    assert.equal(await direct(() => summaryLessonCard(w.viewerOf(m), { themes: [{ key: "fork", label: "Forks", n: 2 }] })), null, "fork: no tagged lesson and no plan lesson left");
    assert.equal((await direct(() => summaryLessonCard(w.viewerOf(m), { themes: [{ key: lesson.themes[0]!, label: "x", n: 2 }] })))?.slug, SLUG, "a tagged lesson stays the theme's card");
  });
});
