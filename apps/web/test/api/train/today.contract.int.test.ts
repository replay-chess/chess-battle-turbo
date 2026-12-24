/**
 * R1 `GET /api/train/today`, R4 `GET /api/train/themes` and R8 `GET /api/me/badges` on a real Postgres after
 * `prisma migrate deploy` (phase-05 plan §12.2 "R1 today"): the plan is created once and frozen across calls; two
 * concurrent first reads produce one plan (COALESCE); the training day rolls over at 04:00 local; a new member's plan;
 * GET purity (only R1's two registered `daily_plan` writes, none on the second call; R4 / R8 never write); the
 * response parses with the contract.
 *
 * Skipped unless TEST_DATABASE_URL is set (CI: the `integration` job's Docker Postgres). Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { ok } from "@repo/contracts/http/envelope";
import { Badges, ThemesResult, TrainToday } from "@repo/contracts/http/train";
import { countQueries, routeStatements } from "../../helpers/query-counter";
import { getSessionSummary } from "@/lib/train/sessions.server";
import { getTrainToday } from "@/lib/train/today.server";
import { count, trainWorld, WORLD_NOW } from "./train-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

function writesOf(recorded: { logs: { message: string; context: Record<string, unknown> }[] }): number {
  const line = [...recorded.logs].reverse().find((l) => l.message === "api");
  return Number(line?.context.dbStatements ?? -1);
}

describe("P5 R1 today, R4 themes, R8 badges (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = trainWorld(url ?? "");
  before(() => w.setup());
  after(() => w.teardown());

  it("regression staging-perfect-persona: dev-perfect's completed session left nothing due, counted today and lit today's dot", async () => {
    // The persona used to insert a COMPLETED session over the due cards by hand, leaving them due and today's
    // bankReviewed at 0: the hub said "Done for today · Nothing is due" beside "Mistake Bank 4 due" and today's streak
    // dot stayed empty (staging README §5 item 4). The writer now completes it with W2 → W1 → W4.
    const m = await w.member("perfect");
    const report = await w.persona(m, "dev-perfect");
    assert.equal(report.dueNow, 0, "the session reviewed every due card");
    const sessions = await w.db.$queryRaw<{ ref: string; status: string; total: number; firstTry: number; items: { key: string }[] }[]>(Prisma.sql`
      SELECT "referenceId" AS ref, status::text AS status, total, "firstTry", items->'items' AS items FROM training_sessions WHERE "userId" = ${m.id}`);
    assert.equal(sessions.length, 1);
    const s = sessions[0]!;
    assert.deepEqual([s.status, s.total, s.firstTry, s.items.length], ["COMPLETED", 5, 5, 5]);
    const keys = s.items.map((it) => it.key);
    assert.equal(await count(w.db, Prisma.sql`
      SELECT count(*) AS n FROM training_cards WHERE "userId" = ${m.id} AND "itemKey" = ANY(${keys}::text[])
         AND due <= ${WORLD_NOW.toISOString().replace("Z", "")}::timestamp`), 0, "no card of the session is still due");
    const [day] = await w.db.$queryRaw<{ br: number }[]>(Prisma.sql`
      SELECT "bankReviewed" AS br FROM training_days WHERE "userId" = ${m.id} AND day = '2026-11-12'::date`);
    assert.equal(day?.br, 5, "today's bankReviewed counts the session");

    const today = ok(TrainToday).parse(await (await w.call("today", "GET", "/api/train/today", m)).json()).data;
    assert.equal(today.state, "nothingdue");
    assert.ok(today.serverNow, "native 07: the server clock");
    assert.equal(today.due.shown, 0);
    assert.equal(today.allTraining.bank.due, 0, "the Mistake Bank row agrees with \"Nothing is due\"");
    assert.equal(today.streak.current, 5, "yesterday's streak of 4 plus today");
    assert.equal(today.streak.week[3], true, "today's dot (Thursday) is lit");
    const badges = ok(Badges).parse(await (await w.call("badges", "GET", "/api/me/badges", m)).json()).data;
    assert.equal(badges.bankDue, 0);

    const summary = await getSessionSummary(w.viewerOf(m), s.ref, WORLD_NOW);
    assert.equal(summary.variant, "perfect");
    assert.deepEqual(summary.stats, { solved: 5, total: 5, firstTry: 5, withHint: 0, skipped: 0 });
    assert.equal(summary.milestone?.label, "Milestone · forks 70%");
  });

  it("bank-member: the hub's numbers, the plan frozen once, a second read writes nothing", async () => {
    const m = await w.member("today");
    await w.persona(m, "bank-member");
    await w.db.$executeRaw(Prisma.sql`UPDATE training_days SET plan = NULL WHERE "userId" = ${m.id}`);
    const first = await w.call("today", "GET", "/api/train/today", m);
    assert.equal(first.res.status, 200, await first.res.clone().text());
    assert.equal(first.res.headers.get("cache-control"), "private, no-store");
    const today = ok(TrainToday).parse(await first.json()).data;
    assert.equal(today.dayKey, "2026-11-12");
    assert.equal(today.weekdayLabel, "Thursday");
    assert.equal(today.due.shown, 4);
    assert.equal(today.due.raw, 4);
    assert.equal(today.due.cap, 10);
    assert.equal(today.allTraining.bank.total, 41);
    assert.equal(today.plan.total, 2);
    assert.equal(today.plan.done, 0);
    assert.equal(today.plan.steps[0]!.kind, "bank");
    assert.equal(today.plan.steps[0]!.status, "due");
    assert.equal(today.plan.steps[1]!.kind, "puzzles");
    assert.equal(today.plan.cta.kind, "start");
    assert.match(today.plan.cta.label, /^Start Today's Plan · ~\d+ min$/);
    assert.equal(today.plannedMinutes, today.plan.steps.reduce((s, x) => s + x.estMin, 0));
    assert.equal(today.streak.current, 4);
    assert.equal(today.streak.best, 9);
    assert.ok(today.due.preview.length > 0 && today.due.preview.length <= 4);
    assert.ok(today.nextBatch && today.nextBatch.count > 0, "a next batch is scheduled");
    assert.ok(today.mastery.length > 0);
    assert.equal(await count(w.db, Prisma.sql`SELECT count(*) AS n FROM training_days WHERE "userId" = ${m.id} AND plan IS NOT NULL`), 1);

    const stored = await w.db.$queryRaw<{ plan: unknown }[]>(Prisma.sql`SELECT plan FROM training_days WHERE "userId" = ${m.id} AND day = '2026-11-12'`);
    const second = await w.call("today", "GET", "/api/train/today", m, { now: new Date(WORLD_NOW.getTime() + 60_000) });
    assert.equal(second.res.status, 200);
    assert.deepEqual(ok(TrainToday).parse(await second.json()).data.plan.steps, today.plan.steps, "the plan is frozen");
    const stored2 = await w.db.$queryRaw<{ plan: unknown }[]>(Prisma.sql`SELECT plan FROM training_days WHERE "userId" = ${m.id} AND day = '2026-11-12'`);
    assert.deepEqual(stored2, stored);
    assert.equal(second.recorded.logs.some((l) => l.message === "get_wrote"), false);
    assert.ok(writesOf(second.recorded) > 0);
  });

  it("GET purity: the first read of the day runs exactly the registered writes; R4 and R8 run none", async () => {
    const m = await w.member("purity");
    await w.persona(m, "train-plan");
    // Strict mode (NODE_ENV test): an undeclared GET write would throw GetWroteError → 500.
    const first = await w.call("today", "GET", "/api/train/today", m);
    assert.equal(first.res.status, 200, await first.res.clone().text());
    for (const [name, path] of [["themes", "/api/train/themes"], ["badges", "/api/me/badges"]] as const) {
      const r = await w.call(name, "GET", path, m);
      assert.equal(r.res.status, 200, `${name}: ${await r.res.clone().text()}`);
      assert.equal(r.recorded.logs.some((l) => l.message === "get_wrote"), false, name);
    }
    // The writes themselves, counted by the Prisma timing extension: the plan upsert and (no profile yet) the profile.
    const fresh = await w.member("purity2");
    await w.persona(fresh, "home-new");
    const once = await countQueries(() => getTrainToday(w.viewerOf(fresh), WORLD_NOW));
    assert.equal(once.writes, 2, `first read of the day: ${once.writeOps.join(", ")}`);
    const twice = await countQueries(() => getTrainToday(w.viewerOf(fresh), new Date(WORLD_NOW.getTime() + 1000)));
    assert.equal(twice.writes, 0, `second read: ${twice.writeOps.join(", ")}`);
    const themes = ok(ThemesResult).parse(await (await w.call("themes", "GET", "/api/train/themes", m)).json()).data;
    assert.ok(themes.options.length >= 6);
    assert.equal(themes.options.filter((o) => o.recommended).length <= 1, true);
    assert.equal(themes.options.find((o) => o.key === "fork")!.available > 0, true, "the committed manifest has fork puzzles near the rating");
    const badges = ok(Badges).parse(await (await w.call("badges", "GET", "/api/me/badges", m)).json()).data;
    assert.equal(badges.bankDue, 3);
    assert.equal(badges.trainDot, true);
    assert.equal(routeStatements((await w.call("badges", "GET", "/api/me/badges", m)).recorded), 1, "R8 is one statement");
  });

  it("two concurrent first reads produce one plan", async () => {
    const m = await w.member("race");
    await w.persona(m, "train-plan");
    await w.db.$executeRaw(Prisma.sql`DELETE FROM training_days WHERE "userId" = ${m.id}`);
    const [a, b] = await Promise.all([w.call("today", "GET", "/api/train/today", m), w.call("today", "GET", "/api/train/today", m)]);
    const pa = ok(TrainToday).parse(await a.json()).data;
    const pb = ok(TrainToday).parse(await b.json()).data;
    assert.deepEqual(pa.plan, pb.plan);
    assert.equal(await count(w.db, Prisma.sql`SELECT count(*) AS n FROM training_days WHERE "userId" = ${m.id}`), 1);
  });

  it("the training day rolls over at 04:00 local: 03:59 is still yesterday, 04:01 builds a new day", async () => {
    const m = await w.member("rollover");
    await w.persona(m, "day-rollover");
    assert.equal(m.timeZone, "America/New_York");
    // 2026-11-13 03:59 in New York (EST, UTC−5) = 08:59Z.
    const before4 = await w.call("today", "GET", "/api/train/today", m, { now: new Date("2026-11-13T08:59:00.000Z") });
    assert.equal(ok(TrainToday).parse(await before4.json()).data.dayKey, "2026-11-12");
    const after4 = await w.call("today", "GET", "/api/train/today", m, { now: new Date("2026-11-13T09:01:00.000Z") });
    const t = ok(TrainToday).parse(await after4.json()).data;
    assert.equal(t.dayKey, "2026-11-13");
    assert.equal(t.weekdayLabel, "Friday");
    assert.equal(await count(w.db, Prisma.sql`SELECT count(*) AS n FROM training_days WHERE "userId" = ${m.id} AND day = '2026-11-13' AND plan IS NOT NULL`), 1);
  });

  it("regression hub-pinned-day-words: a day opened in another zone keeps its key past the new zone's 04:00, and the hub's batch line counts from that day", async () => {
    // Browser pass (staging 8bc24d3, 04:07 IST Sunday 2026-11-15): the header said SATURDAY (R1 dayKey 2026-11-14) while
    // the batch line said "today at 08:00" (Sunday 08:00). Saturday's row was opened under the member's previous zone,
    // so the day stays Saturday until it ends where it began (plan §8.10, FIX-1 tz-pin: designed); the words counted
    // days from the device's natural day (Sunday) instead of the header's.
    const m = await w.member("pinned", { timeZone: "UTC" });
    const saturday = new Date("2026-11-14T10:00:00.000Z");
    await w.persona(m, "bank-member", saturday);
    m.timeZone = "UTC";
    await w.db.$executeRaw(Prisma.sql`UPDATE users SET "timeZone" = 'UTC' WHERE id = ${m.id}`);
    const opened = ok(TrainToday).parse(await (await w.call("today", "GET", "/api/train/today", m, { now: saturday })).json()).data;
    assert.equal(opened.dayKey, "2026-11-14");
    const zone = await w.call("prefs", "PATCH", "/api/train/prefs", m, { body: { timeZone: "Asia/Calcutta", dayStartHour: 4 }, now: saturday });
    assert.equal(zone.res.status, 200, await zone.res.clone().text());
    m.timeZone = "Asia/Calcutta";
    // A card for the next release (08:00 IST Sunday = 02:30Z), so the hub has a batch line.
    await w.db.$executeRaw(Prisma.sql`UPDATE training_cards SET due = '2026-11-15 02:30:00' WHERE id = (
      SELECT id FROM training_cards WHERE "userId" = ${m.id} AND deck = 'BANK' AND due > '2026-11-14 22:37:00' ORDER BY due, id LIMIT 1)`);

    const at0407 = new Date("2026-11-14T22:37:00.000Z"); // 04:07 Sunday in Asia/Calcutta
    const t = ok(TrainToday).parse(await (await w.call("today", "GET", "/api/train/today", m, { now: at0407 })).json()).data;
    assert.equal(t.prefs.timeZone, "Asia/Calcutta");
    assert.equal(t.prefs.dayStartHour, 4);
    assert.equal(t.dayKey, "2026-11-14", "designed: Saturday's day, opened in UTC, runs until 04:00 UTC (09:30 IST)");
    // FIX-5 (item B) changed this from "Saturday": at 04:07 Sunday the pinned Saturday is no longer today's date.
    assert.equal(t.weekdayLabel, "Saturday's plan");
    assert.ok(t.nextBatch, "a batch at the next release");
    assert.equal(t.nextBatch!.at, "2026-11-15T02:30:00.000Z");
    // The hub's line (TrainHubScreen) counts from the header's day. FIX-4 (D-P6-FIX4-2) changed this expectation from
    // "tomorrow": Saturday's pinned day runs until 09:30 IST, so the 08:00 IST card falls due INSIDE it and is served
    // under Saturday's cap; the batch's training day is Saturday ("today"), as the server's own words say.
    const { batchDayWord } = await import("@/components/train/hub/when");
    assert.equal(t.nextBatch!.dayKey, "2026-11-14");
    assert.equal(t.nextBatch!.whenLabel, "today at 08:00");
    // FIX-5 (item B): a clock time is worded by its calendar date (08:00 Sunday at 04:07 Sunday: "today").
    assert.equal(batchDayWord(t.nextBatch!, at0407.getTime(), t.prefs.timeZone), "today");
    // Once Saturday's pinned day has ended (04:00 UTC = 09:30 IST), the header is Sunday and the 08:00 batch is gone.
    const after = ok(TrainToday).parse(await (await w.call("today", "GET", "/api/train/today", m, { now: new Date("2026-11-15T04:01:00.000Z") })).json()).data;
    assert.equal(after.dayKey, "2026-11-15");
    assert.equal(after.weekdayLabel, "Sunday");
  });

  it("a new member: an empty bank plans 'Import games' (or the last game's review) and the puzzle step; seeded profile", async () => {
    const m = await w.member("newbie");
    await w.persona(m, "home-new");
    const r = await w.call("today", "GET", "/api/train/today", m);
    assert.equal(r.res.status, 200, await r.res.clone().text());
    const t = ok(TrainToday).parse(await r.json()).data;
    assert.equal(t.plan.basis, "new");
    assert.equal(t.plan.steps[0]!.kind, "import");
    assert.equal(t.plan.steps[1]!.kind, "puzzles");
    assert.equal(t.state, "default");
    assert.equal(t.due.preview.length, 0);
    assert.equal(t.nextBatch, null);
    assert.equal(t.puzzleRating.provisional, true);
    assert.equal(await count(w.db, Prisma.sql`SELECT count(*) AS n FROM training_profiles WHERE "userId" = ${m.id} AND "ratingSeeded"`), 1);
  });

  it("browser pass D3: 'Review your last game' is done once that game is reviewed, and links the newest analysed game (Home's)", async () => {
    const m = await w.member("reviewstep");
    const rep = await w.persona(m, "bank-empty");
    const game = rep.gameRefs.GAME!;
    const today = async (now = WORLD_NOW) => {
      const r = await w.call("today", "GET", "/api/train/today", m, { now });
      assert.equal(r.res.status, 200, await r.res.clone().text());
      return ok(TrainToday).parse(await r.json()).data;
    };
    const t0 = await today();
    assert.equal(t0.plan.steps[0]!.kind, "review");
    assert.equal(t0.plan.steps[0]!.href, `/review/${game}`);
    assert.notEqual(t0.plan.steps[0]!.status, "done");
    assert.equal(t0.plan.done, 0);

    // The frozen plan names an older game (built before this one was analysed): the open step links the newest one.
    await w.db.$executeRaw(Prisma.sql`UPDATE training_days SET plan = jsonb_set(plan, '{steps,0,href}', '"/review/cm0000000000000000000older"')
      WHERE "userId" = ${m.id} AND plan IS NOT NULL`);
    const t1 = await today(new Date(WORLD_NOW.getTime() + 60_000));
    assert.equal(t1.plan.steps[0]!.href, `/review/${game}`, "the step opens the game Home's Continue card opens");
    assert.equal(t1.plan.done, 0);

    // The member finishes that review (A7 sets completedAt): the step is done on the next read.
    await w.db.$executeRaw(Prisma.sql`UPDATE player_reviews pr SET "completedAt" = (now() AT TIME ZONE 'UTC')
      FROM games g JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${m.id}
      WHERE g."referenceId" = ${game} AND pr."gameId" = g.id AND pr.color = gp.color`);
    const t2 = await today(new Date(WORLD_NOW.getTime() + 120_000));
    assert.equal(t2.plan.steps[0]!.status, "done");
    assert.equal(t2.plan.done, 1, "was 0 of N: nothing passed reviewDone to planDoneBits");
    assert.notEqual(t2.plan.cta.label, t0.plan.cta.label, "the CTA moves past the review step");
  });

  it("browser pass D3: 'Import games' is done once an account is linked", async () => {
    const m = await w.member("importstep");
    await w.persona(m, "home-new");
    const t0 = ok(TrainToday).parse(await (await w.call("today", "GET", "/api/train/today", m)).json()).data;
    assert.equal(t0.plan.steps[0]!.kind, "import");
    assert.equal(t0.plan.done, 0);
    await w.db.$executeRaw(Prisma.sql`INSERT INTO linked_accounts ("userId", provider, "externalId", username, "usernameLower", "updatedAt")
      VALUES (${m.id}, 'LICHESS', ${`fz${m.id}`}, ${`fz${m.id}`}, ${`fz${m.id}`}, now())`);
    const t1 = ok(TrainToday).parse(await (await w.call("today", "GET", "/api/train/today", m, { now: new Date(WORLD_NOW.getTime() + 60_000) })).json()).data;
    assert.equal(t1.plan.steps[0]!.status, "done");
    assert.equal(t1.plan.done, 1);
  });

  it("caught up: the cap is used, the state is nothingdue with the waiting line, the next batch is labelled", async () => {
    const m = await w.member("caught");
    await w.persona(m, "bank-caughtup");
    const t = ok(TrainToday).parse(await (await w.call("today", "GET", "/api/train/today", m)).json()).data;
    assert.equal(t.state, "nothingdue");
    assert.equal(t.due.shown, 0);
    assert.equal(t.due.preview.length, 0);
    assert.ok(t.nextBatch);
    assert.equal(t.nextBatch!.atLabel, "08:00");
  });
});
