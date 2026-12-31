// The database world of the P7 coach read-route tests (phase-07 plan §12.3, §11.1): members on a throwaway Docker
// Postgres after `prisma migrate deploy` (never Neon: TEST_DATABASE_URL only), each given the P3 review seed's games by
// the seed's own persona writer (`writePersonaFixtures`: the design game G-01 vs tal_fan_77 analysed through
// gradeAnalysis, the clean Opera game, an unanalysed game), and coach threads whose coach sentences are the G-01 mock
// answers that pass P7-A's verifier on THAT game as it was read back from Postgres by lib/coach/context.server.ts (so a
// stored `v:true` is earned, as the ask pipeline would earn it). Route handlers are called through route() with the
// injected auth seam (lib/api/context.ts), the request clock pinned, and the `coach` flags set through FLAGS_OVERRIDE
// under the test-hook guard (as e2e does).
//
// Modules that load lib/prisma are imported dynamically in setup(), after DATABASE_URL points at the test database.
import { randomBytes, randomUUID } from "node:crypto";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { buildVerifyScope } from "@repo/chess-analysis/coach/facts";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { Prisma, PrismaClient } from "@repo/db";
import { buildFallback, buildSentences } from "@repo/db/json";
import { writePersonaFixtures } from "@repo/db/seed/review";
import type { Viewer } from "@/lib/auth/viewer";
import type { RouteHandler } from "@/lib/api/route";
import { G01_ANSWERS } from "@/lib/coach/llm/mock-scripts";
import { installTestDeps, jsonOf, noParams, request, viewerFixture, type Recorded } from "../../helpers/route-harness";

export const ROUTE_FILES = {
  context: "app/api/coach/context/route",
  threadMessages: "app/api/coach/threads/[ref]/messages/route",
  message: "app/api/coach/messages/[ref]/route",
  feedback: "app/api/coach/messages/[ref]/feedback/route",
  stop: "app/api/coach/messages/[ref]/stop/route",
  hint: "app/api/coach/hint/route",
  suggestions: "app/api/coach/suggestions/route",
} as const;
export type RouteName = keyof typeof ROUTE_FILES;
export type Handlers = { GET?: RouteHandler; POST?: RouteHandler };

/** The P7 flags as the e2e stack turns them on (FLAGS_OVERRIDE, honoured only with test hooks on). */
export const COACH_ON = "coach:on";
export const FLAG_ENV = ["NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "FLAGS_OVERRIDE"] as const;

export type Member = { id: bigint; ref: string; email: string; name: string; timeZone: string };

export type CallInit = {
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  query?: Record<string, string>;
  /** The request clock (`ctx.now`); default the real clock. */
  now?: Date;
  viewer?: Viewer | null;
  signedOut?: boolean;
  /** FLAGS_OVERRIDE for this call (default `coach:on`; "" → every flag at its default, i.e. off). */
  flags?: string;
  realRateLimit?: boolean;
  rateLimit?: { allowed: boolean; retryAfterSec: number; bucket?: string };
};

type StoredMessage = { ref: string; id: bigint; role: "USER" | "COACH"; status: string };

export function coachWorld(url: string) {
  let db!: PrismaClient;
  const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
  let n = 0;
  const H = {} as Record<RouteName, Handlers>;
  let ctxMod!: typeof import("@/lib/coach/context.server");
  let rawDbFn!: typeof import("@/lib/games/snapshot.server").rawDb;

  async function setup() {
    process.env.DATABASE_URL = url;
    db = new PrismaClient({ datasourceUrl: url });
    for (const [name, file] of Object.entries(ROUTE_FILES)) H[name as RouteName] = (await import(`@/${file}`)) as Handlers;
    ctxMod = await import("@/lib/coach/context.server");
    rawDbFn = (await import("@/lib/games/snapshot.server")).rawDb;
  }

  async function teardown() {
    await db.$disconnect();
  }

  /** A users row (`@test.invalid`, so the seed tripwire ignores it) with its legacy user_stats row. */
  async function member(label: string, opts: { timeZone?: string; trialStartedAt?: Date | null; trialEndsAt?: Date | null } = {}): Promise<Member> {
    n += 1;
    const ref = `c${run}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(25, "0");
    const name = `${label}_${n}`.slice(0, 40);
    const email = `p7d1-${label}-${run}-${n}@test.invalid`;
    const tz = opts.timeZone ?? "UTC";
    const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "trialStartedAt", "trialEndsAt", "updatedAt")
      VALUES (${ref}, ${`p7d${run}${n}`.slice(0, 20)}, ${`google-p7d1-${run}-${n}`}, ${email}, ${name}, ${tz},
              ${opts.trialStartedAt ?? null}::timestamp(3), ${opts.trialEndsAt ?? null}::timestamp(3), now())
      RETURNING id`);
    await db.$executeRaw(Prisma.sql`INSERT INTO user_stats ("referenceId", "userId", "updatedAt") VALUES (${`s${ref}`.slice(0, 30)}, ${rows[0]!.id}, now())`);
    return { id: rows[0]!.id, ref, email, name, timeZone: tz };
  }

  /** The P3 review seed's persona fixtures for `m` (GAME = G-01 vs tal_fan_77, CLEAN, UNANALYSED). */
  async function games(m: Member, names: ("GAME" | "CLEAN" | "UNANALYSED")[] = ["GAME", "CLEAN", "UNANALYSED"]): Promise<Record<string, string>> {
    return writePersonaFixtures(db, m.email, names);
  }

  function viewerOf(m: Member, overrides: Parameters<typeof viewerFixture>[0] = {}): Viewer {
    const v = viewerFixture({ id: m.id, ref: m.ref, ...overrides, user: { ref: m.ref, name: m.name, timeZone: m.timeZone, ...overrides.user } });
    return { ...v, accounts: v.accounts ?? [] };
  }

  /** A trialist viewer whose entitlement mirrors the users row's trial columns. */
  function trialViewerOf(m: Member, endsAt: Date): Viewer {
    return viewerOf(m, { entitlement: { state: "trial", trial: { active: true, used: true, endsAt: endsAt.toISOString(), eligible: false } } });
  }

  function lapsedViewerOf(m: Member): Viewer {
    return viewerOf(m, { entitlement: { member: false, entitled: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: false } });
  }

  async function call(name: RouteName, method: keyof Handlers, path: string, m: Member | null, init: CallInit = {}) {
    const realLimiter = init.realRateLimit ? (await import("@/lib/rate-limit-db")).checkRateLimit : undefined;
    const saved = Object.fromEntries(FLAG_ENV.map((k) => [k, process.env[k]]));
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    process.env.ALLOW_TEST_HOOKS = "1";
    process.env.FLAGS_OVERRIDE = init.flags ?? COACH_ON;
    const t = installTestDeps({
      userId: init.signedOut || !m ? null : `user_${m.ref}`,
      viewer: init.signedOut || !m ? null : init.viewer === undefined ? viewerOf(m) : init.viewer,
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: (init.now ?? new Date()).getTime(),
      ...(init.rateLimit ? { rateLimit: init.rateLimit } : {}),
      ...(realLimiter ? { overrides: { checkRateLimit: realLimiter } } : {}),
    });
    try {
      const handler = H[name][method];
      if (!handler) throw new Error(`${name} has no ${method}`);
      const qs = init.query ? `?${new URLSearchParams(init.query).toString()}` : "";
      const body = init.rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
      const res = await handler(
        request(`${path}${qs}`, { method, headers: { "content-type": "application/json", ...init.headers }, body }),
        noParams(init.params ?? {}),
      );
      return { res, recorded: t.recorded, json: async () => (res.status === 204 || res.status === 304 ? null : jsonOf(res)) };
    } finally {
      t.restore();
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  /** Runs the request's `after()` tasks the way Next does: after the response, with the same route deps. */
  async function runAfter(recorded: Recorded, now: Date = new Date()) {
    const tasks = recorded.afterTasks.splice(0);
    const t = installTestDeps({ clock: now.getTime(), env: { NODE_ENV: "test", NEXT_PUBLIC_APP_ENV: "test" } });
    try {
      for (const task of tasks) await task();
    } finally {
      t.restore();
    }
  }

  /** The member's game as lib/coach/context.server.ts reads it back from Postgres. */
  async function coachGame(m: Member, gameRef: string) {
    const game = await ctxMod.loadCoachGame(rawDbFn(db), { id: m.id }, gameRef);
    if (!game) throw new Error(`no game ${gameRef} for ${m.ref}`);
    return game;
  }

  /**
   * The G-01 answer sentences that pass the verifier on the stored game at ply 36 (the chip `why_marked`), exactly the
   * test the ask pipeline applies before it stores a sentence. Throws if none pass (the stored game drifted).
   */
  async function verifiedG01(m: Member, gameRef: string, key: keyof typeof G01_ANSWERS = "why_marked"): Promise<{ t: string; v: true }[]> {
    const game = await coachGame(m, gameRef);
    const answer = G01.answers.find((a) => a.key === key);
    const scope = buildVerifyScope(game.input, {
      ply: G01.askedPly,
      question: { kind: answer?.kind ?? "chip", text: answer?.question ?? "Why?" },
      whatIf: answer?.whatIf ?? null,
    }, { toolResults: answer?.toolResults ?? [] });
    const ok = G01_ANSWERS[key].filter((s) => verifySentence(s, scope).ok).map((t) => ({ t, v: true as const }));
    if (ok.length === 0) throw new Error(`no ${key} sentence verifies on the stored G-01 game`);
    return ok;
  }

  /** A thread of `kind` for the member (Prisma model API: the cuid refs are generated as the product does). */
  async function thread(m: Member, opts: { gameRef?: string; general?: boolean }) {
    const game = opts.gameRef ? await db.game.findUnique({ where: { referenceId: opts.gameRef }, select: { id: true } }) : null;
    return db.coachThread.create({
      data: {
        userId: m.id,
        kind: opts.general ? "GENERAL" : "GAME",
        subjectKey: opts.general ? "general" : opts.gameRef!,
        gameId: game?.id ?? null,
      },
      select: { id: true, referenceId: true },
    });
  }

  let tick = 0;
  /** Distinct, increasing createdAt values (the history's sort key). */
  function nextAt(base: Date): Date {
    tick += 1;
    return new Date(base.getTime() + tick * 1000);
  }

  /**
   * A question and its answer in a thread: COMPLETE with verified sentences, FALLBACK `unverified` with the engine
   * line, ABORTED (partial verified sentences), or STREAMING (the answer row only exists while it streams).
   */
  async function qa(
    m: Member,
    threadId: bigint,
    opts: { question: string; sentences: { t: string; v: boolean }[]; status?: "COMPLETE" | "FALLBACK" | "ABORTED" | "STREAMING"; base?: Date; fallbackText?: string; engineLine?: unknown },
  ): Promise<{ user: StoredMessage; coach: StoredMessage }> {
    const base = opts.base ?? new Date(Date.now() - 3_600_000);
    const status = opts.status ?? "COMPLETE";
    const u = await db.coachMessage.create({
      data: { threadId, userId: m.id, role: "USER", kind: "CHIP", chipKey: "why_marked", ply: G01.askedPly, text: opts.question, clientId: randomUUID(), createdAt: nextAt(base) },
      select: { id: true, referenceId: true },
    });
    const fallback =
      status === "FALLBACK"
        ? buildFallback({ reason: "unverified", text: opts.fallbackText ?? "I’m not certain about this one.", engineLine: (opts.engineLine as never) ?? null })
        : undefined;
    const c = await db.coachMessage.create({
      data: {
        threadId,
        userId: m.id,
        role: "COACH",
        kind: "CHIP",
        chipKey: "why_marked",
        ply: G01.askedPly,
        sentences: status === "FALLBACK" ? Prisma.DbNull : buildSentences(opts.sentences),
        verified: status === "COMPLETE" && opts.sentences.every((s) => s.v),
        status,
        ...(fallback ? { fallback } : {}),
        questionId: u.id,
        promptVersion: 1,
        model: "mock",
        createdAt: nextAt(base),
      },
      select: { id: true, referenceId: true },
    });
    await db.coachThread.update({ where: { id: threadId }, data: { lastMessageAt: new Date() } });
    return {
      user: { ref: u.referenceId, id: u.id, role: "USER", status: "COMPLETE" },
      coach: { ref: c.referenceId, id: c.id, role: "COACH", status },
    };
  }

  /** Usage rows (the member's local days). */
  async function usage(m: Member, rows: { day: string; questions: number; chat?: number; bg?: number }[]) {
    for (const r of rows) {
      await db.$executeRaw(Prisma.sql`
        INSERT INTO coach_usage_days ("userId", day, questions, "chatCostMicroUsd", "bgCostMicroUsd")
        VALUES (${m.id}, ${r.day}::date, ${r.questions}::int, ${r.chat ?? 0}::int, ${r.bg ?? 0}::int)
        ON CONFLICT ("userId", day) DO UPDATE SET questions = EXCLUDED.questions,
          "chatCostMicroUsd" = EXCLUDED."chatCostMicroUsd", "bgCostMicroUsd" = EXCLUDED."bgCostMicroUsd"`);
    }
  }

  return {
    setup,
    teardown,
    member,
    games,
    viewerOf,
    trialViewerOf,
    lapsedViewerOf,
    call,
    runAfter,
    coachGame,
    verifiedG01,
    thread,
    qa,
    usage,
    H,
    get db() {
      return db;
    },
    get rawDb() {
      return rawDbFn(db);
    },
    get ctx() {
      return ctxMod;
    },
  };
}

export type CoachWorld = ReturnType<typeof coachWorld>;

/** No coach response may carry `max-age > 0` (AP-04). */
export function assertNoMaxAge(res: Response, label: string) {
  const cc = res.headers.get("cache-control") ?? "";
  const m = /max-age=(\d+)/.exec(cc);
  if (m && Number(m[1]) > 0) throw new Error(`${label}: cache-control ${cc}`);
}
