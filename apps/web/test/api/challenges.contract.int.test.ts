/**
 * API contract of the friend challenges CHL-1…5 (phase-09 plan §7.1, §7.5, §8.5, §8.9, §11.1, §12.2 `challenges.test.ts`)
 * against a real Postgres after `prisma migrate deploy` + the seeds (build/phase9/bin/db-setup.sh): the real route
 * handlers through route(), the real use cases (@repo/domain/play), real viewers read with the one viewer statement
 * (`readViewerRecordById` + `toViewer`, P1's membership rules), games written by P2's `createLiveGame` through the
 * accept, finished with P2's `finishGame` (the moves of the real Opera Game, chess-fixtures) and aborted with P2's
 * `abortGame`, legend starts from the seed:content practice positions through the P8 adapter's reader. The only
 * fakes are outside parties: the socket's `/internal/emit` (the request is still signed by internalFetch and verified
 * here with the same key ring), the Vercel CDN purge and PostHog.
 *
 * Covered: the auth matrix (401 / 402 with reason / 403), body validation (400) and unknown sources (404), the
 * idempotency replay, 422 key reuse and the parallel 409 in_flight, the 6th open link auto-cancelling the oldest, the
 * durable 51st-create 429 (`window: "day"`) that survives emptying the limiter rows, the public shape (no email, no
 * entitlement) with its `public-static` headers + per-code tag and no cookie, two parallel accepts (one 200, one 409
 * already_started), the accepter's replay, own link, expired, cancelled, a lapsed creator (`unavailable` / 410
 * creator_unavailable), already_in_game, the pair cap (the 4th finished rated game of a pair in 24 h is casual; aborted
 * games do not count), decline keeping the link OPEN with a signed emit (kid `web`, dedupe key), DELETE after accept
 * (409 + gameRef), every `details.reason` registered, every 2xx parsing with the contract schema.
 *
 * Skipped unless TEST_DATABASE_URL is set (CI's integration job; locally rc-p9-dev-pg). Local hosts only.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { Chess } from "chess.js";
import { readFileSync } from "node:fs";
import { ChallengeAcceptData, ChallengeCreateData, ChallengePublic } from "@repo/contracts/http/challenges";
import { CONFLICT_REASONS, GONE_REASONS, RATE_LIMIT_REASONS } from "@repo/contracts/http/codes";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { parseKeyRing, verifyInternal } from "@repo/contracts/internal/auth";
import { Prisma, createPrismaClient, type PrismaClient } from "@repo/db";
import { pairRatedCountSql } from "@repo/domain/play/acceptChallenge";
import { PAIR_RATED_CAP } from "@repo/game-core/rating/rules";
import type { Viewer } from "@/lib/auth/viewer";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, noParams, request } from "../helpers/route-harness";

// lib/data/challenges.ts and @repo/domain/play start with `import "server-only"`, which only Next resolves.
const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({
    resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
  });
}

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
  process.env.DATABASE_URL = url; // lib/prisma (imported by the routes) reads it on first use
}
// The socket emit is signed for real with a throwaway ring (never a configured secret).
const RING = `web:${randomBytes(32).toString("base64")}`;
process.env.INTERNAL_API_SECRET = RING;
process.env.NEXT_PUBLIC_WEBSOCKET_URL = "http://127.0.0.1:1";
process.env.NEXT_PUBLIC_SITE_URL = "https://replay-chess-dev.example.test";
process.env.BILLING_PAYWALL = "on";

type Handlers = { GET?: RouteHandler; POST?: RouteHandler; DELETE?: RouteHandler };
type Who = { id: bigint; ref: string; name: string; clerk: string };

const OPERA_PGN = readFileSync(new URL("../../../../packages/chess-fixtures/pgn/rules/checkmate-opera.pgn", import.meta.url), "utf8");
const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
let n = 0;

describe("challenges CHL-1…5: contract (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  let H!: { create: Handlers; code: Handlers; accept: Handlers; decline: Handlers };
  let viewerOf!: (who: Who) => Promise<Viewer>;
  const restores: (() => void)[] = [];
  const purges: string[] = [];
  /** CHL-1's play-hub-v3 for the creators (the flag test switches it off). */
  let createFlagOn = true;
  const cdn: string[] = [];
  const emits: { kid: string | null; body: { targets: { userRef: string }[]; event: string; data: Record<string, unknown>; dedupeKey: string } }[] = [];
  const events: { event: string; props: Record<string, unknown>; who: string }[] = [];
  const reasons = new Set<string>();
  let legendSlug!: string;
  let legendFen!: string;

  const U: Record<string, Who> = {};

  async function user(label: string, billing: "member" | "lapsed" | "never"): Promise<Who> {
    n++;
    const ref = `cp9f${run}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(25, "0");
    const name = `${label}_${n}`;
    const clerk = `user_p9f_${run}_${n}`;
    const status = billing === "member" ? "active" : billing === "lapsed" ? "expired" : null;
    const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "subscriptionId", "subscriptionStatus", "currentPeriodEnd",
                         "trialStartedAt", "trialEndsAt", "onboardedAt", "onboardingStep", "updatedAt")
      VALUES (${ref}, ${`p9f${run}${n}`.slice(0, 20)}, ${clerk}, ${`p9f-${label}-${run}-${n}@test.invalid`}, ${name},
              ${billing === "never" ? null : `sub_p9f_${run}_${n}`}, ${status},
              ${billing === "member" ? new Date(Date.now() + 20 * 86_400_000) : billing === "lapsed" ? new Date(Date.now() - 2 * 86_400_000) : null},
              ${billing === "lapsed" ? new Date(Date.now() - 40 * 86_400_000) : null}, ${billing === "lapsed" ? new Date(Date.now() - 33 * 86_400_000) : null},
              (now() AT TIME ZONE 'UTC'), 'DONE', (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    return { id: rows[0]!.id, ref, name, clerk };
  }

  async function call(h: Handlers, method: "GET" | "POST" | "DELETE", path: string, who: Who | null, init: { params?: Record<string, string>; body?: unknown; headers?: Record<string, string>; realRateLimit?: boolean } = {}) {
    const viewer = who ? await viewerOf(who) : null;
    const realLimiter = init.realRateLimit ? (await import("@/lib/rate-limit-db")).checkRateLimit : undefined;
    const t = installTestDeps({
      userId: who?.clerk ?? null,
      viewer,
      env: { ROUTE_VALIDATE_RESPONSES: "1", BILLING_PAYWALL: "on" },
      clock: Date.now(),
      ...(realLimiter ? { overrides: { checkRateLimit: realLimiter } } : {}),
    });
    try {
      const body = init.body === undefined ? undefined : JSON.stringify(init.body);
      const res = await h[method]!(request(path, { method, headers: { "content-type": "application/json", ...init.headers }, body }), noParams(init.params ?? {}));
      return { res, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  async function runAfter(recorded: { afterTasks: (() => unknown)[] }) {
    const t = installTestDeps({ clock: Date.now() });
    try {
      for (const task of recorded.afterTasks.splice(0)) await task();
    } finally {
      t.restore();
    }
  }

  async function errorOf(res: Response, status: number, code: string) {
    assert.equal(res.status, status, await res.clone().text());
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const body = ErrorEnvelope.parse(await res.json());
    assert.equal(body.error.code, code);
    const reason = (body.error.details as { reason?: string } | undefined)?.reason;
    if (reason) reasons.add(reason);
    return body.error as { code: string; message: string; details?: Record<string, unknown>; retryAfterSec?: number };
  }

  const create = (who: Who | null, body: unknown, key: string | null = randomUUID(), extra: { realRateLimit?: boolean } = {}) =>
    call(H.create, "POST", "/api/challenges", who, { body, headers: key ? { "Idempotency-Key": key } : {}, ...extra });
  const get = (code: string) => call(H.code, "GET", `/api/challenges/${code}`, null, { params: { code } });
  const accept = (code: string, who: Who | null) => call(H.accept, "POST", `/api/challenges/${code}/accept`, who, { params: { code }, body: {} });
  const decline = (code: string, who: Who | null) => call(H.decline, "POST", `/api/challenges/${code}/decline`, who, { params: { code }, body: {} });
  const cancel = (code: string, who: Who | null) => call(H.code, "DELETE", `/api/challenges/${code}`, who, { params: { code } });
  const START = { startFrom: "start", tc: "5+3", color: "black", rated: true } as const;

  async function created(who: Who, body: unknown = START) {
    const { res } = await create(who, body);
    assert.equal(res.status, 201, await res.clone().text());
    return ok(ChallengeCreateData).parse(await res.json()).data;
  }
  async function accepted(code: string, who: Who) {
    const { res, recorded } = await accept(code, who);
    assert.equal(res.status, 200, await res.clone().text());
    return { data: ok(ChallengeAcceptData).parse(await res.json()).data, recorded };
  }
  const row = (code: string) =>
    db.$queryRaw<{ status: string; declinedAt: Date | null; gameId: bigint | null; acceptedById: bigint | null; rated: boolean }[]>(
      Prisma.sql`SELECT status::text AS status, "declinedAt", "gameId", "acceptedById", rated FROM challenges WHERE code = ${code}`,
    ).then((r) => r[0]!);

  /** Plays the real Opera Game from the game's start and finishes it with P2's finish statement (White mates). */
  async function finishWithOpera(gameRef: string) {
    const { finishGame } = await import("@repo/db/live");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const g = (await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM games WHERE "referenceId" = ${gameRef}`))[0]!;
    const chess = new Chess();
    chess.loadPgn(OPERA_PGN);
    const uci = chess.history({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
    const out = await finishGame(rawDb(db), {
      gameId: g.id,
      moves: uci.join(" "),
      clocksMs: uci.map(() => 290_000),
      plyCount: uci.length,
      fen: chess.fen(),
      whiteTimeMs: 250_000,
      blackTimeMs: 240_000,
      method: "checkmate",
      winner: "w",
      pgn: chess.pgn(),
      endedAt: new Date(),
    });
    assert.equal(out.finished, true);
  }

  async function abortWith(gameRef: string) {
    const { abortGame } = await import("@repo/db/live");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const g = (await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM games WHERE "referenceId" = ${gameRef}`))[0]!;
    assert.equal((await abortGame(rawDb(db), { gameId: g.id, abortedBy: "no_show", endedAt: new Date() })).aborted, true);
  }

  before(async () => {
    db = createPrismaClient({ datasourceUrl: url });
    const { readViewerRecordById, toViewer } = await import("@/lib/auth/viewer");
    const { getProductCatalog } = await import("@/lib/billing/products");
    viewerOf = async (who) => {
      const record = await readViewerRecordById(db, who.id);
      assert.ok(record, `viewer row ${who.name}`);
      return toViewer(record, { now: new Date(), paywallEnabled: true, catalog: getProductCatalog(true) });
    };
    H = {
      create: (await import("@/app/api/challenges/route")) as Handlers,
      code: (await import("@/app/api/challenges/[code]/route")) as Handlers,
      accept: (await import("@/app/api/challenges/[code]/accept/route")) as Handlers,
      decline: (await import("@/app/api/challenges/[code]/decline/route")) as Handlers,
    };
    const data = await import("@/lib/data/challenges");
    const { readPositionForPlay } = await import("@/lib/play/legend-source.read");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const appDb = (await import("@/lib/prisma")).prisma;
    restores.push(data.setChallengeLegendSource((slug) => readPositionForPlay(rawDb(appDb), slug)));
    restores.push(data.setChallengePurger({ page: (tag) => void purges.push(tag), cdn: async (tag) => void cdn.push(tag) }));
    restores.push(data.setChallengeCreateFlag(async () => createFlagOn));
    restores.push(
      data.setChallengeEmitFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const bodyText = String(init?.body ?? "");
        const verified = verifyInternal({
          keys: parseKeyRing(RING),
          method: init?.method ?? "POST",
          path: new URL(String(input)).pathname,
          body: bodyText,
          headers,
          nowMs: Date.now(),
        });
        emits.push({ kid: verified.ok ? verified.kid : null, body: JSON.parse(bodyText) });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch),
    );
    restores.push(data.setChallengeEventSink(async (event, props, who) => void events.push({ event, props, who })));

    // A seed:content practice position (the Opera Game is one of P8's design positions).
    const { readPracticePositions } = await import("@/lib/play/legend-source.read");
    const practice = await readPracticePositions(rawDb(appDb));
    assert.ok(practice.items.length >= 3, "seed:content legend positions are loaded (db-setup.sh)");
    legendSlug = practice.items[0]!.slug;
    legendFen = practice.items[0]!.fen;

    for (const [k, billing] of [
      ["creator", "member"], ["bob", "member"], ["cara", "member"], ["dan", "member"], ["lapsed", "lapsed"], ["never", "never"],
      ["capper", "member"], ["racer", "member"], ["opener", "member"], ["pairA", "member"], ["pairB", "member"], ["idem", "member"], ["gone", "member"],
      ["busyC", "member"], ["busyO", "member"], ["busyX", "member"],
    ] as const) {
      U[k] = await user(k, billing);
    }
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    const ids = Object.values(U).map((u) => u.id);
    if (db && ids.length) {
      await db.$executeRaw(Prisma.sql`DELETE FROM challenges WHERE "creatorId" = ANY(${ids}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE "whitePlayerId" = ANY(${ids}::bigint[]) OR "blackPlayerId" = ANY(${ids}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM idempotency_keys WHERE "userId" = ANY(${ids}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${ids}::bigint[])`);
    }
    await db?.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("auth matrix: signed out 401; never subscribed 402 trial_available; lapsed 402; decline needs a session only; cancel by a non-creator 403", async () => {
    await errorOf((await create(null, START)).res, 401, "unauthorized");
    const never = await errorOf((await create(U.never!, START)).res, 402, "subscription_required");
    assert.equal(never.details?.reason, "trial_available");
    const lapsed = await errorOf((await create(U.lapsed!, START)).res, 402, "subscription_required");
    assert.ok(["trial_used", "expired"].includes(String(lapsed.details?.reason)), String(lapsed.details?.reason));

    const c = await created(U.creator!);
    await errorOf((await accept(c.code, null)).res, 401, "unauthorized");
    await errorOf((await accept(c.code, U.never!)).res, 402, "subscription_required");
    await errorOf((await accept(c.code, U.lapsed!)).res, 402, "subscription_required");
    await errorOf((await decline(c.code, null)).res, 401, "unauthorized");
    assert.equal((await decline(c.code, U.never!)).res.status, 204, "a non-member may decline");
    await errorOf((await cancel(c.code, null)).res, 401, "unauthorized");
    await errorOf((await cancel(c.code, U.bob!)).res, 403, "forbidden");
    assert.equal((await row(c.code)).status, "OPEN");
    assert.equal((await cancel(c.code, U.creator!)).res.status, 204);
  });

  it("CHL-1 is behind play-hub-v3: 404 while off for the creator; an existing link still reads, accepts and cancels", async () => {
    const link = await created(U.creator!);
    createFlagOn = false;
    try {
      await errorOf((await create(U.creator!, START)).res, 404, "not_found");
      assert.equal((await get(link.code)).res.status, 200, "CHL-2 reads a link made while the flag was on");
      assert.equal((await cancel(link.code, U.creator!)).res.status, 204, "CHL-5: the creator can always cancel");
    } finally {
      createFlagOn = true;
    }
  });

  it("body validation (400) and unknown sources (404)", async () => {
    for (const body of [
      { startFrom: "start", tc: "4+0", color: "white" },
      { startFrom: "legend", tc: "5+3", color: "white" },
      { startFrom: "start", tc: "5+3", color: "white", positionSlug: legendSlug },
      { startFrom: "shared", tc: "5+3", color: "white" },
      { startFrom: "start", tc: "5+3", color: "green" },
      { startFrom: "start", tc: "5+3", color: "white", extra: 1 },
    ]) {
      await errorOf((await create(U.creator!, body)).res, 400, "validation_failed");
    }
    await errorOf((await create(U.creator!, { startFrom: "legend", positionSlug: "no-such-position", tc: "5+3", color: "white" })).res, 404, "not_found");
    await errorOf((await create(U.creator!, { startFrom: "shared", sharedCode: "zzzzzzzz", tc: "5+3", color: "white" })).res, 404, "not_found");
    await errorOf((await create(U.creator!, START, null)).res, 400, "validation_failed");
    await errorOf((await get("NOTACODE")).res, 400, "validation_failed");
    await errorOf((await get("ZZZZZZZZ")).res, 404, "not_found");
  });

  it("CHL-1 → 201 with the absolute /join URL; CHL-2 is the public projection with public-static headers, the per-code tag and no cookie", async () => {
    const { res } = await create(U.creator!, START);
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const data = ok(ChallengeCreateData).parse(await res.json()).data;
    assert.match(data.code, /^[0-9A-HJKMNP-TV-Z]{8}$/);
    assert.equal(res.headers.get("location"), `/api/challenges/${data.code}`);
    assert.equal(data.url, `https://replay-chess-dev.example.test/join/${data.code}`);
    assert.equal(data.challenge.status, "open");
    assert.equal(data.challenge.rated, true, "a rated start-position link stays rated");
    assert.equal(data.challenge.creatorColor, "black");
    assert.deepEqual(data.challenge.tc, { preset: "5+3", initialSeconds: 300, incrementSeconds: 3, label: "5+3", long: "5 min + 3 s per move", group: "blitz" });
    assert.equal(data.challenge.position, null);
    assert.equal(data.challenge.studySeconds, 0);
    const hours = (Date.parse(data.expiresAt) - Date.parse(data.challenge.createdAt)) / 3_600_000;
    assert.equal(hours, 24);

    const g = (await get(data.code)).res;
    assert.equal(g.status, 200);
    assert.equal(g.headers.get("cache-control"), "public, max-age=0, must-revalidate");
    assert.equal(g.headers.get("vercel-cdn-cache-control"), "public, s-maxage=10, stale-while-revalidate=30");
    assert.equal(g.headers.get("vercel-cache-tag"), `challenges,challenge:${data.code}`);
    assert.equal(g.headers.get("set-cookie"), null);
    assert.equal(g.headers.get("x-request-id"), null, "a CDN-stored answer carries no request id");
    const text = await g.text();
    const pub = ok(ChallengePublic).parse(JSON.parse(text)).data;
    assert.deepEqual(Object.keys(pub).sort(), Object.keys(ChallengePublic.shape).sort());
    assert.deepEqual(Object.keys(pub.creator).sort(), ["avatarUrl", "displayName", "initials", "provisional", "rating", "ref", "username"]);
    assert.equal(pub.creator.ref, U.creator!.ref);
    assert.equal(pub.creator.displayName, U.creator!.name);
    assert.equal(pub.creator.rating, null, "no rating row and nothing to seed from: no rating is shown (not a made-up 1500)");
    assert.equal(pub.creator.provisional, false);
    for (const secret of ["@test.invalid", "sub_p9f", "subscription", "entitle", "email", "creatorId"]) {
      assert.equal(text.includes(secret), false, `the public projection leaks ${secret}`);
    }
    // The internal id as a VALUE anywhere in the body (a digit inside a timestamp is not a leak; verify-2 R2-5).
    const values: unknown[] = [];
    const walk = (v: unknown): void => {
      if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
      else values.push(v);
    };
    walk(JSON.parse(text));
    const id = String(U.creator!.id);
    assert.equal(values.some((v) => String(v) === id), false, `the public projection leaks the creator's id ${id}`);
  });

  it("legend and shared starts: the P8 adapter's position, 30 s study, casual; a revoked share is 404", async () => {
    const legend = await created(U.creator!, { startFrom: "legend", positionSlug: legendSlug, tc: "3+2", color: "random", rated: true });
    assert.equal(legend.challenge.startFrom, "legend");
    assert.equal(legend.challenge.position?.slug, legendSlug);
    assert.equal(legend.challenge.position?.fen, legendFen);
    assert.equal(legend.challenge.studySeconds, 30);
    assert.equal(legend.challenge.rated, false, "a position outside the verified LEGEND_POOL is casual (§8.5 rule 3)");
    // The accept writes the legend start into the game (FEN, position id, meta header + source).
    const { data } = await accepted(legend.code, U.dan!);
    const g = (await db.$queryRaw<{ startingFen: string; chessPositionId: bigint | null; mode: string; rated: boolean; meta: { source?: string; header?: string } }[]>(
      Prisma.sql`SELECT "startingFen", "chessPositionId", mode::text AS mode, rated, meta FROM games WHERE "referenceId" = ${data.gameRef}`,
    ))[0]!;
    assert.equal(g.startingFen, legendFen);
    assert.ok(g.chessPositionId);
    assert.equal(g.mode, "FRIEND");
    assert.equal(g.rated, false);
    assert.equal(g.meta.source, "challenge");
    assert.ok((g.meta.header ?? "").length > 0, "the legend header comes from the adapter's meta");
    await abortWith(data.gameRef);

    const code = `p9f${randomBytes(3).toString("hex")}`.slice(0, 8).replace(/[ilou]/g, "a");
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    await db.$executeRaw(Prisma.sql`
      INSERT INTO shares (code, kind, "ownerId", fen, title, subtitle, "showUsername", "imageVersion", "createdAt")
      VALUES (${code}, 'POSITION', ${U.creator!.id}, ${fen}, ${"Find what I missed"}, ${"Italian Game"}, true, 1, (now() AT TIME ZONE 'UTC'))`);
    const shared = await created(U.creator!, { startFrom: "shared", sharedCode: code, tc: "10+0", color: "white", rated: true });
    assert.equal(shared.challenge.rated, false, "shared positions are always casual");
    assert.deepEqual(
      [shared.challenge.position?.name, shared.challenge.position?.event, shared.challenge.position?.slug, shared.challenge.position?.fen],
      ["Find what I missed", "Italian Game", null, fen],
    );
    await db.$executeRaw(Prisma.sql`UPDATE shares SET "revokedAt" = (now() AT TIME ZONE 'UTC') WHERE code = ${code}`);
    await errorOf((await create(U.creator!, { startFrom: "shared", sharedCode: code, tc: "10+0", color: "white" })).res, 404, "not_found");
    await db.$executeRaw(Prisma.sql`DELETE FROM shares WHERE code = ${code}`);
  });

  it("idempotency: the same key replays (header), the same key with another body is 422, a parallel same key is 409 in_flight", async () => {
    const key = randomUUID();
    const first = await create(U.idem!, START, key);
    assert.equal(first.res.status, 201);
    const a = ok(ChallengeCreateData).parse(await first.res.json()).data;
    const again = await create(U.idem!, START, key);
    assert.equal(again.res.status, 201);
    assert.equal(again.res.headers.get("idempotent-replayed"), "true");
    assert.equal(ok(ChallengeCreateData).parse(await again.res.json()).data.code, a.code);
    await errorOf((await create(U.idem!, { ...START, tc: "3+2" }, key)).res, 422, "idempotency_key_reused");

    // Hold the challenges table so the first request is still running when the second one claims the same key.
    const key2 = randomUUID();
    // A second client holds the lock (the first one's pool must stay free for the polls and the viewer reads).
    const locker = createPrismaClient({ datasourceUrl: url });
    await locker.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("LOCK TABLE challenges IN SHARE ROW EXCLUSIVE MODE");
        const p1 = create(U.idem!, { ...START, tc: "1+0" }, key2);
        // The first request claims the key (autocommit) and then waits for the lock on its insert.
        for (let i = 0; i < 100; i++) {
          const claimed = await db.$queryRaw<unknown[]>(Prisma.sql`SELECT 1 FROM idempotency_keys WHERE "userId" = ${U.idem!.id} AND key = ${key2}`);
          if (claimed.length) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        const second = await create(U.idem!, { ...START, tc: "1+0" }, key2);
        const err = await errorOf(second.res, 409, "in_flight");
        assert.equal(err.retryAfterSec, 2);
        // Wrapped: returning the promise itself would make the transaction wait for it (and so for its own lock).
        return { p1 };
      },
      { timeout: 15_000 },
    ).then(async ({ p1 }) => assert.equal((await p1).res.status, 201, "the first request finishes once the lock is gone"));
    await locker.$disconnect();
  });

  it("fix-r5 F1: a key whose link is no longer OPEN is not replayed: the same options with it make a new link", async () => {
    const key = randomUUID();
    const first = await create(U.idem!, { ...START, tc: "15+10" }, key);
    assert.equal(first.res.status, 201);
    const a = ok(ChallengeCreateData).parse(await first.res.json()).data;
    assert.equal((await cancel(a.code, U.idem!)).res.status, 204);
    const again = await create(U.idem!, { ...START, tc: "15+10" }, key);
    assert.equal(again.res.status, 201);
    assert.equal(again.res.headers.get("idempotent-replayed"), null, "a cancelled link is never handed back");
    const b = ok(ChallengeCreateData).parse(await again.res.json()).data;
    assert.notEqual(b.code, a.code);
    assert.equal(ok(ChallengePublic).parse(await (await get(b.code)).res.json()).data.status, "open");
    assert.equal((await cancel(b.code, U.idem!)).res.status, 204);
  });

  it("the 6th open link auto-cancels the oldest; five stay open", async () => {
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) codes.push((await created(U.opener!)).code);
    const statuses = await Promise.all(codes.map(async (c) => (await row(c)).status));
    assert.deepEqual(statuses, ["CANCELLED", "OPEN", "OPEN", "OPEN", "OPEN", "OPEN"]);
    const pub = ok(ChallengePublic).parse(await (await get(codes[0]!)).res.json()).data;
    assert.equal(pub.status, "cancelled");
    const open = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM challenges WHERE "creatorId" = ${U.opener!.id} AND status = 'OPEN'`);
    assert.equal(open[0]!.n, 5);
  });

  it("the 51st create in 24 h is 429 window day, and emptying the limiter rows does not reset it (durable, from the rows)", async () => {
    for (let i = 0; i < 50; i++) await created(U.capper!);
    const deleted = await db.$executeRaw(Prisma.sql`DELETE FROM rate_limit_buckets WHERE key LIKE ${`%${U.capper!.clerk}%`}`);
    await db.$executeRaw(Prisma.sql`DELETE FROM rate_limit_windows WHERE key LIKE ${`%${U.capper!.clerk}%`}`);
    assert.equal(deleted >= 0, true);
    const err = await errorOf((await create(U.capper!, START, randomUUID(), { realRateLimit: true })).res, 429, "rate_limited");
    assert.deepEqual(err.details, { window: "day", reason: "challenge_daily_limit" });
    assert.ok((err.retryAfterSec ?? 0) > 23 * 3600, `retry after ${err.retryAfterSec}`);
    const total = await db.$queryRaw<{ n: number; open: number }[]>(
      Prisma.sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'OPEN')::int AS open FROM challenges WHERE "creatorId" = ${U.capper!.id}`,
    );
    assert.deepEqual(total[0], { n: 50, open: 5 });
  });

  it("regression: challenge-cap-race: 10 parallel creates at 45 links in 24 h → exactly 50 links, 5 open, the rest 429", async () => {
    for (let i = 0; i < 45; i++) await created(U.racer!);
    const results = await Promise.all(Array.from({ length: 10 }, () => create(U.racer!, START)));
    const statuses = results.map((r) => r.res.status).sort();
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429, 429, 429, 429, 429], JSON.stringify(statuses));
    const total = await db.$queryRaw<{ n: number; open: number }[]>(
      Prisma.sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'OPEN')::int AS open FROM challenges WHERE "creatorId" = ${U.racer!.id}`,
    );
    assert.deepEqual(total[0], { n: 50, open: 5 }, "the daily cap and the open-links max hold under concurrency");
  });

  it("two parallel accepts: one 200, one 409 already_started + gameRef; the accepter's repeat is 200 with the same game", async () => {
    const c = await created(U.creator!);
    const [x, y] = await Promise.all([accept(c.code, U.bob!), accept(c.code, U.cara!)]);
    const statuses = [x.res.status, y.res.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const winner = x.res.status === 200 ? x : y;
    const loserRes = x.res.status === 200 ? y.res : x.res;
    const won = ok(ChallengeAcceptData).parse(await winner.res.json()).data;
    const lost = await errorOf(loserRes, 409, "conflict");
    assert.deepEqual(lost.details, { reason: "already_started", gameRef: won.gameRef });
    assert.equal(won.you, "w", "the creator asked for Black");
    assert.equal(won.rated, true);
    const winnerWho = winner === x ? U.bob! : U.cara!;
    const replay = await accepted(c.code, winnerWho);
    assert.deepEqual(replay.data, won);
    assert.equal(replay.recorded.afterTasks.length, 0, "a replay emits nothing");

    const game = (await db.$queryRaw<{ status: string; phase: string; mode: string; rated: boolean; timeClass: string; white: bigint; black: bigint; players: number; source: string; ratingBefore: number[] }[]>(Prisma.sql`
      SELECT g.status::text AS status, g.phase::text AS phase, g.mode::text AS mode, g.rated, g."timeClass"::text AS "timeClass",
             g."whitePlayerId" AS white, g."blackPlayerId" AS black, g.meta->>'source' AS source,
             (SELECT count(*)::int FROM game_players p WHERE p."gameId" = g.id) AS players,
             (SELECT array_agg(p."ratingBefore" ORDER BY p.color) FROM game_players p WHERE p."gameId" = g.id) AS "ratingBefore"
        FROM games g WHERE g."referenceId" = ${won.gameRef}`))[0]!;
    assert.deepEqual(
      [game.status, game.phase, game.mode, game.rated, game.timeClass, game.white, game.black, game.players, game.source],
      ["IN_PROGRESS", "WAITING", "FRIEND", true, "BLITZ", winnerWho.id, U.creator!.id, 2, "challenge"],
    );
    assert.deepEqual(game.ratingBefore, [1500, 1500], "both game_players rows carry ratingBefore (effective ratings)");
    const r = await row(c.code);
    assert.equal(r.status, "ACCEPTED");
    assert.equal(r.acceptedById, winnerWho.id);
    assert.ok(r.gameId);

    // after(): the purge, the signed emit to the creator, and the two server events.
    assert.ok(purges.includes(`challenge:${c.code}`));
    await runAfter(winner.recorded);
    assert.ok(cdn.includes(`challenge:${c.code}`));
    const emit = emits.at(-1)!;
    assert.equal(emit.kid, "web");
    assert.equal(emit.body.event, "challenge:accepted");
    assert.deepEqual(emit.body.targets, [{ userRef: U.creator!.ref }]);
    assert.equal(emit.body.dedupeKey, `chl:${c.code}:challenge:accepted`);
    assert.deepEqual(emit.body.data, { v: 1, code: c.code, gameRef: won.gameRef, by: { displayName: winnerWho.name } });
    const accEv = events.find((e) => e.event === "challenge_accepted" && e.who === winnerWho.ref);
    assert.ok(accEv);
    assert.equal(accEv.props.rated, true);
    assert.equal(accEv.props.start_from, "start");
    assert.equal(accEv.props.signed_up_from_link, true, "the accepter's account is minutes old");
    assert.ok(events.some((e) => e.event === "game_created" && e.props.source === "challenge" && e.props.pool === "blitz"));

    // GET: accepted with the game; the creator's DELETE now is 409 + gameRef; the accepter's live game blocks a 2nd accept.
    const pub = ok(ChallengePublic).parse(await (await get(c.code)).res.json()).data;
    assert.equal(pub.status, "accepted");
    assert.equal(pub.gameRef, won.gameRef);
    const del = await errorOf((await cancel(c.code, U.creator!)).res, 409, "conflict");
    assert.deepEqual(del.details, { reason: "already_started", gameRef: won.gameRef });
    const other = await created(U.dan!);
    const busy = await errorOf((await accept(other.code, winnerWho)).res, 409, "conflict");
    assert.deepEqual(busy.details, { reason: "already_in_game", gameRef: won.gameRef });
    assert.equal((await row(other.code)).status, "OPEN", "the refused accept rolled back");
    await finishWithOpera(won.gameRef);
  });

  it("regression: staging M7 — a casual link accepted while its creator plays a rated game is 409 already_in_game (no second live game)", async () => {
    // busyC opens a CASUAL link, then plays a rated friend game with busyO (accepted through CHL-3); busyX accepts the
    // casual link meanwhile. (fix-r2 F1: the casual link is made BEFORE the game: a create while playing is refused.)
    const ratedLink = await created(U.busyC!, { ...START, rated: true });
    const casual = await created(U.busyC!, { ...START, rated: false });
    const playing = await accepted(ratedLink.code, U.busyO!);
    const refused = await errorOf((await accept(casual.code, U.busyX!)).res, 409, "conflict");
    assert.deepEqual(refused.details, { reason: "already_in_game" }, "no gameRef: the accepter is not the one in a game");
    assert.equal((await row(casual.code)).status, "OPEN", "the refused accept rolled back");
    const live = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM games WHERE status = 'IN_PROGRESS' AND (${U.busyC!.id} IN ("whitePlayerId", "blackPlayerId"))`);
    assert.equal(live[0]!.n, 1, "the creator is in exactly one live game");
    // Once that game ends, the same link is accepted.
    await finishWithOpera(playing.data.gameRef);
    const ok2 = await accepted(casual.code, U.busyX!);
    assert.equal(ok2.data.rated, false);
    await abortWith(ok2.data.gameRef);
  });

  it("regression: staging 2026-12-04 F1 — a member playing a human game cannot create a new link (409 already_in_game + gameRef)", async () => {
    const link = await created(U.busyC!, { ...START, rated: true });
    const playing = await accepted(link.code, U.busyO!);
    const before = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM challenges WHERE "creatorId" = ${U.busyC!.id}`);
    for (const who of [U.busyC!, U.busyO!]) {
      const refused = await errorOf((await create(who, { ...START, rated: false })).res, 409, "conflict");
      assert.deepEqual(refused.details, { reason: "already_in_game", gameRef: playing.data.gameRef }, "the creator is sent back to the game");
      assert.equal(refused.message, "Finish your current game first.");
    }
    const after = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM challenges WHERE "creatorId" = ${U.busyC!.id}`);
    assert.equal(after[0]!.n, before[0]!.n, "no link was written");
    // Once the game ends, links are created again.
    await finishWithOpera(playing.data.gameRef);
    const again = await created(U.busyC!, { ...START, rated: false });
    assert.match(again.code, /^[A-Z0-9]{8}$/);
  });

  it("own link 409; expired 410 (GET expired); cancelled 410; a lapsed creator → unavailable and 410 creator_unavailable", async () => {
    const own = await created(U.creator!);
    const e1 = await errorOf((await accept(own.code, U.creator!)).res, 409, "conflict");
    assert.deepEqual(e1.details, { reason: "own_link" });
    const e2 = await errorOf((await decline(own.code, U.creator!)).res, 409, "conflict");
    assert.deepEqual(e2.details, { reason: "own_link" });

    const old = await created(U.creator!);
    await db.$executeRaw(Prisma.sql`UPDATE challenges SET "expiresAt" = (now() AT TIME ZONE 'UTC') - interval '1 minute' WHERE code = ${old.code}`);
    assert.equal(ok(ChallengePublic).parse(await (await get(old.code)).res.json()).data.status, "expired");
    assert.deepEqual((await errorOf((await accept(old.code, U.bob!)).res, 410, "gone")).details, { reason: "expired" });
    assert.equal((await row(old.code)).status, "OPEN", "GETs and refused accepts never write the expiry");

    const cancelled = await created(U.creator!);
    assert.equal((await cancel(cancelled.code, U.creator!)).res.status, 204);
    assert.equal((await cancel(cancelled.code, U.creator!)).res.status, 204, "cancelled again → 204");
    assert.deepEqual((await errorOf((await accept(cancelled.code, U.bob!)).res, 410, "gone")).details, { reason: "cancelled" });
    assert.equal(ok(ChallengePublic).parse(await (await get(cancelled.code)).res.json()).data.status, "cancelled");
    assert.deepEqual((await errorOf((await decline(cancelled.code, U.bob!)).res, 410, "gone")).details, { reason: "cancelled" });

    const lapsing = await created(U.gone!);
    await db.$executeRaw(Prisma.sql`UPDATE users SET "subscriptionStatus" = 'expired', "currentPeriodEnd" = (now() AT TIME ZONE 'UTC') - interval '1 day' WHERE id = ${U.gone!.id}`);
    const pub = ok(ChallengePublic).parse(await (await get(lapsing.code)).res.json()).data;
    assert.equal(pub.status, "unavailable");
    assert.deepEqual((await errorOf((await accept(lapsing.code, U.bob!)).res, 410, "gone")).details, { reason: "creator_unavailable" });
    assert.equal((await row(lapsing.code)).status, "OPEN", "the refused accept rolled back");
    assert.equal((await cancel(lapsing.code, U.gone!)).res.status, 204, "a lapsed creator may still cancel");
  });

  it("decline keeps the link OPEN, signs the emit with kid web and the dedupe key; a repeat is 204", async () => {
    const c = await created(U.creator!);
    const first = await decline(c.code, U.cara!);
    assert.equal(first.res.status, 204);
    const r = await row(c.code);
    assert.equal(r.status, "OPEN");
    assert.ok(r.declinedAt);
    await runAfter(first.recorded);
    const emit = emits.at(-1)!;
    assert.equal(emit.kid, "web");
    assert.deepEqual(emit.body, {
      v: 1,
      targets: [{ userRef: U.creator!.ref }],
      event: "challenge:declined",
      data: { v: 1, code: c.code, by: { displayName: U.cara!.name } },
      dedupeKey: `chl:${c.code}:challenge:declined`,
    });
    assert.equal((await decline(c.code, U.cara!)).res.status, 204);
    assert.equal(ok(ChallengePublic).parse(await (await get(c.code)).res.json()).data.status, "open");
    await errorOf((await decline("ZZZZZZZZ", U.cara!)).res, 404, "not_found");
  });

  it("pair cap: aborted games never count; the 4th finished rated game of a pair in 24 h is casual", async () => {
    const A = U.pairA!;
    const B = U.pairB!;
    // Three rated links accepted and aborted (no-shows): none counts.
    for (let i = 0; i < 3; i++) {
      const c = await created(A);
      const { data } = await accepted(c.code, B);
      assert.equal(data.rated, true);
      await abortWith(data.gameRef);
    }
    // Three rated games finished: all rated (the count is 0, 1, 2 before each).
    for (let i = 0; i < 3; i++) {
      const c = await created(A, { ...START, color: i % 2 ? "white" : "random" });
      const { data } = await accepted(c.code, B);
      assert.equal(data.rated, true, `finished game ${i + 1} is rated`);
      await finishWithOpera(data.gameRef);
    }
    // fix-r3: the accept page's count says beforehand that this link will be casual for this pair.
    const pairCount = await db.$queryRaw<{ n: number }[]>(pairRatedCountSql(B.id, A.id));
    assert.equal(Number(pairCount[0]!.n), PAIR_RATED_CAP);
    // The 4th: casual, in the games row and both game_players rows.
    const c = await created(A);
    assert.equal(c.challenge.rated, true, "the link itself stays rated");
    const { data } = await accepted(c.code, B);
    assert.equal(data.rated, false);
    // fix-r3: the game remembers why (meta.pairCap), so both game screens can say it.
    const capMeta = await db.$queryRaw<{ cap: string | null }[]>(Prisma.sql`SELECT meta->>'pairCap' AS cap FROM games WHERE "referenceId" = ${data.gameRef}`);
    assert.equal(capMeta[0]!.cap, "true");
    const rated = await db.$queryRaw<{ g: boolean; p: boolean[] }[]>(Prisma.sql`
      SELECT g.rated AS g, (SELECT array_agg(p.rated) FROM game_players p WHERE p."gameId" = g.id) AS p FROM games g WHERE g."referenceId" = ${data.gameRef}`);
    assert.deepEqual(rated[0], { g: false, p: [false, false] });
    await finishWithOpera(data.gameRef);
  });

  it("every details.reason a challenge route answered is registered", () => {
    assert.ok(reasons.size >= 8, [...reasons].join(","));
    for (const reason of reasons) {
      assert.ok(
        (CONFLICT_REASONS as readonly string[]).includes(reason) ||
          (GONE_REASONS as readonly string[]).includes(reason) ||
          (RATE_LIMIT_REASONS as readonly string[]).includes(reason) ||
          reason === "trial_available" ||
          reason === "trial_used" ||
          reason === "expired",
        `unregistered reason ${reason}`,
      );
    }
  });
});
