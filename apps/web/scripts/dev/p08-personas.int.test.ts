/**
 * The P8 persona writer (phase-08 plan 6.6) on a real Postgres with the product-built catalogue (B11 practice
 * positions, J8 Italian drill line, J7 Opera lesson — each pipeline is run first, idempotently): every persona is
 * written onto this file's own member (an `@test.invalid` user, so no Clerk user and no shared e2e user is touched),
 * through the same domain functions the persona tool wires (./p08-deps.ts: the TRN card key and FSRS schedule, the
 * web's bot checkpoint), and read back:
 *   - learn-fresh: no lesson row, no opening card, no legend game;
 *   - learn-lesson-progress: the Opera lesson IN_PROGRESS at ply 22 on the lesson's current contentVersion;
 *   - learn-opening-due: one OPENING / OPENING_LINE card `o_…` for italian-game, due an hour ago, orient w;
 *   - learn-legend-unfinished: one IN_PROGRESS LEGEND_BOT game on kasparov-topalov-1999, 4 plies of the real game;
 *   - learn-caughtup-fork: P5's bank-caughtup state, with fork as the plan's focus theme (TRN focusTheme()).
 * Skipped unless TEST_DATABASE_URL is a local Postgres (never Neon).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { createPrismaClient, Prisma, type PrismaClient } from "@repo/db";
import { clearP08State, writeP08Persona } from "@repo/db/seed/p08-personas";
import { writeP05Persona } from "@repo/db/seed/p05-personas";
import { focusTheme } from "@repo/chess-training/plan";
import { runPracticeSeed } from "../backfill/legend-practice-seed";
import { runCatalogKeys } from "../backfill/catalog-keys";
import { runEnrich } from "../openings/enrich";
import { buildLesson, readLessonFiles, writeLesson } from "../lessons/build";
import { loadP08Deps } from "./p08-deps";
import { loadTrainingDeps } from "./p05-deps";

const url = process.env.TEST_DATABASE_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "postgres"]);
const RUN = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const NOW = new Date("2026-11-18T09:30:00.000Z");

describe("P8 personas (Postgres)", { skip: url && LOCAL.has(new URL(url).hostname) ? false : "TEST_DATABASE_URL (local) not set" }, () => {
  let prisma: PrismaClient;
  let userId: bigint;
  const email = `p8persona-${RUN}@test.invalid`;

  before(async () => {
    prisma = createPrismaClient({ datasourceUrl: url! });
    await runPracticeSeed(prisma, { apply: true });
    await runCatalogKeys(prisma, { apply: true });
    await runEnrich(prisma, { apply: true });
    const opera = readLessonFiles().find((f) => f.file === "morphy-opera-game.json")!;
    await writeLesson(prisma, buildLesson(opera.raw, opera.pgn), { apply: true });
    const [u] = await prisma.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "updatedAt")
      VALUES (${`cp8p${RUN}`.padEnd(25, "0").slice(0, 25)}, ${`code-p8-${RUN}`}, ${`g-p8-${RUN}`}, ${email}, ${"Learn Persona"}, 'UTC', now())
      RETURNING id`);
    userId = u!.id;
  });
  after(async () => {
    if (prisma && userId !== undefined) {
      await prisma.$executeRaw(Prisma.sql`DELETE FROM game_players WHERE "userId" = ${userId}`);
      await prisma.$executeRaw(Prisma.sql`DELETE FROM games WHERE "creatorId" = ${userId} OR "whitePlayerId" = ${userId} OR "blackPlayerId" = ${userId}`);
      await prisma.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ${userId}`);
    }
    await prisma?.$disconnect();
  });

  const state = async () => {
    const lessons = await prisma.lessonProgress.findMany({ where: { userId }, select: { status: true, lastPly: true, contentVersion: true, lesson: { select: { slug: true, contentVersion: true } } } });
    const cards = await prisma.trainingCard.findMany({ where: { userId, deck: "OPENING" }, select: { itemKey: true, kind: true, due: true, orient: true, theme: true, openingId: true, solution: true } });
    const games = await prisma.game.findMany({ where: { creatorId: userId, mode: "LEGEND_BOT" }, select: { status: true, plyCount: true, moves: true, chessPositionId: true, meta: true } });
    return { lessons, cards, games };
  };
  const reset = async (name: string) => {
    await prisma.$executeRaw(Prisma.sql`DELETE FROM games WHERE "creatorId" = ${userId}`);
    await prisma.$executeRaw(Prisma.sql`DELETE FROM training_cards WHERE "userId" = ${userId}`);
    await clearP08State(prisma, email);
    return writeP08Persona(prisma, email, name, { now: NOW, deps: await loadP08Deps() });
  };

  it("learn-fresh: nothing", async () => {
    await reset("learn-fresh");
    const s = await state();
    assert.deepEqual([s.lessons.length, s.cards.length, s.games.length], [0, 0, 0]);
  });

  it("learn-lesson-progress: the Opera lesson in progress at ply 22", async () => {
    const r = await reset("learn-lesson-progress");
    assert.equal(r.lessons, 1);
    const [l] = (await state()).lessons;
    assert.deepEqual([l!.lesson.slug, l!.status, l!.lastPly, l!.contentVersion], ["morphy-opera-game", "IN_PROGRESS", 22, l!.lesson.contentVersion]);
    // A reset twice writes the same row (no duplicates).
    await reset("learn-lesson-progress");
    assert.equal((await state()).lessons.length, 1);
  });

  it("learn-opening-due: one Italian Game card due an hour ago", async () => {
    await reset("learn-opening-due");
    const italian = await prisma.opening.findUnique({ where: { slug: "italian-game" }, select: { id: true } });
    const [c] = (await state()).cards;
    assert.equal(c!.kind, "OPENING_LINE");
    assert.match(c!.itemKey, /^o_[A-Za-z0-9]+$/);
    assert.equal(c!.openingId, italian!.id);
    assert.equal(c!.due.getTime(), NOW.getTime() - 3_600_000);
    assert.deepEqual([c!.orient, c!.theme, c!.solution], ["w", "opening", "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d4 e5d4"]);
  });

  it("learn-legend-unfinished: an in-progress legend game on KT, four plies of the real game", async () => {
    const r = await reset("learn-legend-unfinished");
    assert.ok(r.gameRef);
    const kt = await prisma.chessPosition.findUnique({ where: { slug: "kasparov-topalov-1999" }, select: { id: true } });
    const [g] = (await state()).games;
    assert.deepEqual([g!.status, g!.plyCount, g!.moves, g!.chessPositionId], ["IN_PROGRESS", 4, "d1d4 c5d4 e1e7 a7b6", kt!.id]);
    assert.equal((g!.meta as { entry?: string; prefixSan: string[] }).entry, "catalogue");
    assert.equal((g!.meta as { prefixSan: string[] }).prefixSan.length, 46);
  });

  it("learn-caughtup-fork: P5's caught-up bank with fork as the focus theme", async () => {
    await prisma.$executeRaw(Prisma.sql`DELETE FROM games WHERE "creatorId" = ${userId}`);
    await writeP05Persona(prisma, email, "bank-caughtup", { now: NOW, deps: await loadTrainingDeps() });
    await writeP08Persona(prisma, email, "learn-caughtup-fork", { now: NOW, deps: await loadP08Deps() });
    const themes = await prisma.themeMastery.findMany({ where: { userId }, select: { theme: true, attempts: true, ewma: true, bankCount: true } });
    const focus = focusTheme(themes.map((t) => ({ key: t.theme, attempts: t.attempts, ewma: t.ewma, bankCount: t.bankCount })));
    assert.deepEqual(focus, { key: "fork", source: "lowestMastery" });
    const due = await prisma.trainingCard.count({ where: { userId, deck: "BANK", due: { lte: NOW } } });
    assert.equal(due, 0);
  });
});
