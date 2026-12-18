// The database world of the P12 tournament route tests (phase-12 plan §12.2): members, lapsed and non-member users, an
// admin, all real `users` rows with the billing columns P1's rule reads (no Clerk user: viewers are built from the
// rows); tournaments created through ADM-8b (the product's create path) from the seeded PUBLISHED chess positions;
// games created by INT-10 and finished by P2's real finish statement (with the P12 scoring clause) after legal moves
// played with chess.js. Only outside parties are faked: the socket's HTTP endpoints (WS-7, /internal/emit), the
// worker kick, PostHog, Next's cache purge and Clerk's reverification (recorded through the modules' seams).
// Throwaway Docker Postgres only (TEST_DATABASE_URL, loopback): it creates and deletes its own rows.
import "../helpers/server-only-stub";
import { randomBytes, randomUUID } from "node:crypto";
import { Chess } from "chess.js";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { PrismaClient } from "@repo/db";
import type { Viewer } from "@/lib/auth/viewer";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, noParams, request, viewerFixture, type Recorded } from "../helpers/route-harness";

export const TEST_URL = process.env.TEST_DATABASE_URL;

export function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

const b64 = () => randomBytes(32).toString("base64");
export const WEB_KEY = `web:${b64()}`;
export const WS_KEY = `ws:${b64()}`;
/** The web's worker-only kid (`webwk`): the reminder and podium kicks are signed with it. */
export const WEBWK_KEY = `webwk:${b64()}`;
export const E2E_TOKEN = randomBytes(16).toString("hex");
export const INVITE_SECRET = randomBytes(24).toString("hex");

export const ENV: Record<string, string> = {
  NODE_ENV: "test",
  NEXT_PUBLIC_APP_ENV: "test",
  ROUTE_VALIDATE_RESPONSES: "1",
  INTERNAL_API_SECRET: `${WEB_KEY},${WS_KEY},${WEBWK_KEY}`,
  TOURNAMENT_INVITE_SECRET: INVITE_SECRET,
  TOURNAMENT_MAX_PLAYERS: "64",
  NEXT_PUBLIC_SITE_URL: "https://replay.example.test",
  NEXT_PUBLIC_WEBSOCKET_URL: "ws://socket.test",
  ANALYSIS_WORKER_URL: "http://worker.test",
  ALLOW_TEST_HOOKS: "1",
  E2E_TEST_TOKEN: E2E_TOKEN,
};

export type Kind = "member" | "lapsed" | "none" | "admin";
/**
 * A response body or a table row as the tests read it: by path (`json.error.details.reason`, `row.participantCount`),
 * each value then checked by an assertion or a contract parse.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- read by path, checked by the assertions and zod parses
export type Loose = Record<string, any>;
export type U = { id: bigint; ref: string; clerk: string; kind: Kind; name: string };

export type Handlers = Partial<Record<"GET" | "POST" | "PATCH" | "DELETE", RouteHandler>>;
type Call = {
  body?: unknown;
  /** Raw body text (sent as is; overrides `body`). */
  raw?: string;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  now?: number;
  realRateLimit?: boolean;
  /** Extra route env for this call (e.g. a maintenance switch). */
  env?: Record<string, string>;
};

export type Recordings = {
  purges: string[];
  cdn: string[];
  events: { event: string; props: Record<string, unknown>; who: string }[];
  emits: { path: string; body: Record<string, unknown> }[];
  pushes: { body: Record<string, unknown> }[];
  kicks: unknown[];
  reverifications: number;
};

export async function tournamentsWorld(opts: { reverified?: boolean } = {}) {
  assertLocal(TEST_URL!);
  process.env.DATABASE_URL = TEST_URL;
  Object.assign(process.env, ENV);
  const db = new PrismaClient({ datasourceUrl: TEST_URL });
  const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
  const users: U[] = [];
  const tournaments: string[] = [];
  const rec: Recordings = { purges: [], cdn: [], events: [], emits: [], pushes: [], kicks: [], reverifications: 0 };
  const restores: (() => void)[] = [];
  let reverified = opts.reverified ?? true;

  const { setTournamentPurger, setTournamentEventSink } = await import("@/lib/data/tournaments");
  const { setTournamentEmitTransport } = await import("@/lib/realtime/tournament-emit");
  const { setSchedulePushTransport } = await import("@/lib/realtime/tournament-schedule");
  const { setKickTransport } = await import("@/lib/services/analysis/kick");
  const { setAccountV3Check } = await import("@/lib/notify/dispatch-policy.server");
  const { setReverificationCheck } = await import("@/lib/services/account-deletion");
  // ADM-8 is behind `admin-v3` (plan §6.5: INVITE/DRAFT are written only behind it): on unless a test turns it off.
  const { setAdminV3Flag } = await import("@/lib/auth/require-admin-page");
  // The v3 tournament session routes are behind `tournaments-v3` per viewer (verify-1 S3): on unless a test turns it off.
  const { setTournamentsV3Flag } = await import("@/lib/flags/tournaments-v3.server");
  const flags = { adminV3: true, tournamentsV3: true };
  const fakeSocket = (into: "emits" | "pushes"): typeof fetch =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (into === "emits") rec.emits.push({ path: new URL(String(url)).pathname, body });
      else rec.pushes.push({ body });
      const items = Array.isArray(body.items) ? body.items.length : 0;
      return new Response(JSON.stringify(into === "pushes" ? { data: { armed: items } } : { data: { delivered: 1 } }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
  restores.push(
    setTournamentPurger({
      page: (tag) => {
        rec.purges.push(tag);
      },
      cdn: async (tag) => {
        rec.cdn.push(tag);
      },
    }),
    setTournamentEventSink((event, props, who) => rec.events.push({ event, props, who })),
    setTournamentEmitTransport(fakeSocket("emits")),
    setSchedulePushTransport(fakeSocket("pushes")),
    setKickTransport(async (_u, init) => {
      rec.kicks.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 202 });
    }),
    setAccountV3Check(async () => true),
    setAdminV3Flag(async () => flags.adminV3),
    setTournamentsV3Flag(async () => flags.tournamentsV3),
    setReverificationCheck(async () => {
      rec.reverifications += 1;
      return reverified;
    }),
  );

  const positions = (
    await db.$queryRawUnsafe<{ ref: string }[]>(`SELECT "referenceId" AS ref FROM chess_positions WHERE status = 'PUBLISHED' ORDER BY id LIMIT 3`)
  ).map((r) => r.ref);
  if (positions.length < 2) throw new Error("the test database needs the seeded PUBLISHED chess positions (db.sh up runs the seeds)");

  async function user(kind: Kind, label: string = kind): Promise<U> {
    const n = users.length;
    const code = `T${run}${n}`.slice(-12).toUpperCase();
    const billing =
      kind === "member" || kind === "admin"
        ? { subscriptionStatus: "active", currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000), cancelAtPeriodEnd: false }
        : kind === "lapsed"
          ? { subscriptionStatus: "expired", currentPeriodEnd: new Date(Date.now() - 5 * 86_400_000), cancelAtPeriodEnd: false }
          : {};
    const name = `${label} ${run.slice(-4)} ${n}`;
    const u = await db.user.create({
      data: {
        googleId: `user_p12c2_${run}_${n}`,
        // @test.invalid: excluded by the seed guards' user tripwire (the 50-member join race must not make a parallel
        // file's persona seed refuse the shared CI database).
        email: `p12c2-${run}-${n}@test.invalid`,
        name,
        code,
        role: kind === "admin" ? "ADMIN" : "USER",
        ...billing,
      },
      select: { id: true, referenceId: true },
    });
    const out = { id: u.id, ref: u.referenceId, clerk: `user_p12c2_${run}_${n}`, kind, name };
    users.push(out);
    return out;
  }

  function viewerOf(u: U): Viewer {
    const base = { id: u.id, ref: u.ref, clerkUserId: u.clerk, user: { name: u.name, ref: u.ref } };
    if (u.kind === "admin") return viewerFixture({ ...base, role: "admin" });
    if (u.kind === "none")
      return viewerFixture({ ...base, entitlement: { member: false, entitled: false, state: "none", trial: { used: false, eligible: true } } });
    if (u.kind === "lapsed")
      return viewerFixture({ ...base, entitlement: { member: false, entitled: false, state: "lapsed", trial: { used: true, eligible: false } } });
    return viewerFixture(base);
  }

  async function call(h: Handlers, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, who: U | null, init: Call = {}) {
    const realLimiter = init.realRateLimit ? (await import("@/lib/rate-limit-db")).checkRateLimit : undefined;
    const t = installTestDeps({
      userId: who ? who.clerk : null,
      viewer: who ? viewerOf(who) : null,
      env: { ...ENV, ...init.env },
      clock: init.now ?? Date.now(),
      ...(realLimiter ? { overrides: { checkRateLimit: realLimiter } } : {}),
    });
    try {
      const body = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
      const res = await h[method]!(request(path, { method, headers: { "content-type": "application/json", ...init.headers }, body }), noParams(init.params ?? {}));
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = text;
      }
      return { res, json: json as Loose, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  /** Runs a call's `after()` tasks (they need the route deps installed). */
  async function runAfter(recorded: Recorded): Promise<void> {
    const tasks = recorded.afterTasks.splice(0);
    const t = installTestDeps({ env: ENV, clock: Date.now() });
    try {
      for (const task of tasks) await task();
    } finally {
      t.restore();
    }
  }

  /**
   * The three HMAC headers of a socket call (kid `ws`, or `web` to prove it is refused). Each call gets its own timestamp
   * inside the ±60 s skew unless `tsOffsetSec` is given: two identical bodies signed in the same second are one
   * signature, which the receiver refuses as a replay (the socket's outbox retries a second or more apart). The
   * rotating offset alone is not enough: when the wall clock crosses a second between two calls, call k+1's offset
   * (one second further back) lands on call k's timestamp, and two identical bodies (INT-11a's "started", then
   * "noop again") became one signature, refused as a replay (a flaky 401 in the parallel int run, REGRESSION-3). So
   * every signature this world makes is remembered and a repeat moves one more second back.
   */
  let signSeq = 0;
  const usedSignatures = new Set<string>();
  function signedHeaders(method: "GET" | "POST", path: string, text: string, init: { kid?: "ws" | "web"; tsOffsetSec?: number } = {}) {
    const ring = parseKeyRing(init.kid === "web" ? WEB_KEY : WS_KEY);
    let offset = init.tsOffsetSec ?? -(signSeq++ % 40);
    for (;;) {
      const headers = { ...signInternal({ keys: ring, kid: init.kid ?? "ws", method, path, body: text, nowMs: Date.now() + offset * 1000 }) } as Record<string, string>;
      const key = JSON.stringify(headers);
      // An explicit `tsOffsetSec` is the caller's exact choice (the stale and skew cases); otherwise never a repeat.
      if (init.tsOffsetSec !== undefined || !usedSignatures.has(key)) {
        usedSignatures.add(key);
        return headers;
      }
      offset -= 1;
    }
  }

  /** A socket-signed call (kid `ws`) of an INT route; the body text is exactly what is signed (unless `raw` overrides it). */
  async function signed(
    h: Handlers,
    method: "GET" | "POST",
    path: string,
    body: unknown,
    init: { now?: number; kid?: "ws" | "web"; tsOffsetSec?: number; params?: Record<string, string>; headers?: Record<string, string>; raw?: string } = {},
  ) {
    const text = body === undefined ? "" : JSON.stringify(body);
    const headers = init.headers ?? signedHeaders(method, path, text, init);
    const sent = init.raw ?? (text === "" ? undefined : text);
    return call(h, method, path, null, { raw: sent, headers: { ...headers }, params: init.params, now: init.now });
  }

  // ── Routes (imported after the env is set: lib/prisma reads DATABASE_URL at import) ─────────────────────────────
  const routes = {
    list: (await import("@/app/api/tournaments/route")) as unknown as Handlers,
    get: (await import("@/app/api/tournaments/[slug]/route")) as unknown as Handlers,
    participants: (await import("@/app/api/tournaments/[slug]/participants/route")) as unknown as Handlers,
    leave: (await import("@/app/api/tournaments/[slug]/participants/me/route")) as unknown as Handlers,
    standings: (await import("@/app/api/tournaments/[slug]/standings/route")) as unknown as Handlers,
    me: (await import("@/app/api/tournaments/[slug]/me/route")) as unknown as Handlers,
    start: (await import("@/app/api/tournaments/[slug]/start/route")) as unknown as Handlers,
    end: (await import("@/app/api/tournaments/[slug]/end/route")) as unknown as Handlers,
    results: (await import("@/app/api/tournaments/[slug]/results/route")) as unknown as Handlers,
    resultsMe: (await import("@/app/api/tournaments/[slug]/results/me/route")) as unknown as Handlers,
    invite: (await import("@/app/api/tournament-invites/[code]/route")) as unknown as Handlers,
    mine: (await import("@/app/api/me/tournaments/route")) as unknown as Handlers,
    schedule: (await import("@/app/api/internal/tournaments/schedule/route")) as unknown as Handlers,
    pairings: (await import("@/app/api/internal/tournaments/[slug]/pairings/route")) as unknown as Handlers,
    intStart: (await import("@/app/api/internal/tournaments/[slug]/start/route")) as unknown as Handlers,
    finalize: (await import("@/app/api/internal/tournaments/[slug]/finalize/route")) as unknown as Handlers,
    admin: (await import("@/app/api/admin/tournaments/route")) as unknown as Handlers,
    adminOne: (await import("@/app/api/admin/tournaments/[slug]/route")) as unknown as Handlers,
    adminCancel: (await import("@/app/api/admin/tournaments/[slug]/cancel/route")) as unknown as Handlers,
    adminDuplicate: (await import("@/app/api/admin/tournaments/[slug]/duplicate/route")) as unknown as Handlers,
    thTime: (await import("@/app/api/test/tournaments/[slug]/time/route")) as unknown as Handlers,
    thDelete: (await import("@/app/api/test/tournaments/[slug]/route")) as unknown as Handlers,
  };

  /** ADM-8b through the route; returns the created slug (rows deleted at teardown). */
  async function createTournament(admin: U, over: Record<string, unknown> = {}, now = Date.now()) {
    const body = {
      name: `Arena ${run} ${tournaments.length}`,
      description: "A test arena.",
      clock: "5+3",
      durationMinutes: 60,
      startsAt: new Date(now + 30 * 60_000).toISOString(),
      maxParticipants: 32,
      positionRefs: positions.slice(0, 2),
      visibility: "public",
      ...over,
    };
    const r = await call(routes.admin, "POST", "/api/admin/tournaments", admin, { body, headers: { "idempotency-key": randomUUID() }, now });
    if (r.res.status !== 201) throw new Error(`create failed ${r.res.status} ${JSON.stringify(r.json)}`);
    const slug = r.json.data.slug as string;
    tournaments.push(slug);
    await runAfter(r.recorded);
    return { slug, ref: r.json.data.ref as string, inviteUrl: r.json.data.inviteUrl as string, recorded: r.recorded };
  }

  async function join(slug: string, who: U, init: Call = {}) {
    const r = await call(routes.participants, "POST", `/api/tournaments/${slug}/participants`, who, { body: init.body ?? {}, params: { slug }, ...init });
    await runAfter(r.recorded);
    return r;
  }

  /** A row of the tournament (test reads only). */
  async function tRow(slug: string) {
    const rows = await db.$queryRawUnsafe<Loose[]>(`SELECT * FROM tournaments WHERE slug = $1`, slug);
    return rows[0]!;
  }

  /**
   * Plays `plies` legal moves from the game's start position (the first legal move in SAN order each ply) and finishes
   * the game through P2's finish statement (the P12 scoring clause runs in it), as the socket would after a resignation.
   */
  async function playAndFinish(gameRef: string, result: "w" | "b" | "draw", plies = 24) {
    const { finishGame } = await import("@repo/db/live");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const g = (await db.$queryRawUnsafe<{ id: bigint; startingFen: string; initialTimeSeconds: number }[]>(
      `SELECT id, "startingFen", "initialTimeSeconds" FROM games WHERE "referenceId" = $1`,
      gameRef,
    ))[0]!;
    const chess = new Chess(g.startingFen);
    const uci: string[] = [];
    for (let i = 0; i < plies; i += 1) {
      const moves = chess.moves({ verbose: true });
      if (!moves.length) break;
      const m = moves.sort((a, b) => a.san.localeCompare(b.san))[i % moves.length]!;
      chess.move(m);
      uci.push(`${m.from}${m.to}${m.promotion ?? ""}`);
    }
    const out = await finishGame(rawDb(db), {
      gameId: BigInt(g.id),
      moves: uci.join(" "),
      clocksMs: uci.map(() => g.initialTimeSeconds * 1000 - 5_000),
      plyCount: uci.length,
      fen: chess.fen(),
      whiteTimeMs: g.initialTimeSeconds * 1000 - 20_000,
      blackTimeMs: g.initialTimeSeconds * 1000 - 21_000,
      method: result === "draw" ? "agreement" : "resignation",
      winner: result === "draw" ? null : result,
      pgn: null,
      endedAt: new Date(),
    });
    return out;
  }

  async function teardown() {
    for (const r of restores.reverse()) r();
    const ids = users.map((u) => u.id.toString());
    if (tournaments.length) {
      await db.$executeRawUnsafe(
        `DELETE FROM notifications WHERE "dedupeKey" LIKE ANY (SELECT 'tstart:' || "referenceId" || ':%' FROM tournaments WHERE slug = ANY($1::text[]))`,
        tournaments,
      );
      await db.$executeRawUnsafe(`DELETE FROM jobs WHERE "dedupeKey" LIKE 'analyze:%' AND "gameId" IN (SELECT id FROM games WHERE "tournamentId" IN (SELECT id FROM tournaments WHERE slug = ANY($1::text[])))`, tournaments).catch(() => undefined);
      await db.$executeRawUnsafe(`DELETE FROM games WHERE "tournamentId" IN (SELECT id FROM tournaments WHERE slug = ANY($1::text[]))`, tournaments);
      await db.$executeRawUnsafe(`DELETE FROM tournaments WHERE slug = ANY($1::text[])`, tournaments);
    }
    if (ids.length) {
      await db.$executeRawUnsafe(`DELETE FROM jobs WHERE "userId" = ANY($1::bigint[])`, ids);
      await db.$executeRawUnsafe(`DELETE FROM notifications WHERE "userId" = ANY($1::bigint[])`, ids);
      await db.$executeRawUnsafe(`DELETE FROM idempotency_keys WHERE "userId" = ANY($1::bigint[])`, ids);
      await db.$executeRawUnsafe(`DELETE FROM audit_logs WHERE "actorUserId" = ANY($1::bigint[])`, ids);
      await db.$executeRawUnsafe(`DELETE FROM games WHERE "whitePlayerId" = ANY($1::bigint[]) OR "blackPlayerId" = ANY($1::bigint[])`, ids);
      await db.$executeRawUnsafe(`DELETE FROM users WHERE id = ANY($1::bigint[])`, ids);
    }
    await db.$executeRawUnsafe(`DELETE FROM audit_logs WHERE "targetType" = 'tournament' AND "targetId" = ANY($1::text[])`, tournaments);
    await db.$disconnect();
  }

  return {
    db,
    run,
    rec,
    users,
    tournaments,
    positions,
    routes,
    user,
    viewerOf,
    call,
    signed,
    signedHeaders,
    runAfter,
    createTournament,
    join,
    tRow,
    playAndFinish,
    teardown,
    setReverified(v: boolean) {
      reverified = v;
    },
    /** `admin-v3` for every viewer (the ADM-8 routes 404 while it is off). */
    setAdminV3(on: boolean) {
      flags.adminV3 = on;
    },
    /** `tournaments-v3` for every viewer (the v3 session routes 404 while it is off). */
    setTournamentsV3(on: boolean) {
      flags.tournamentsV3 = on;
    },
  };
}

export type TournamentsWorld = Awaited<ReturnType<typeof tournamentsWorld>>;
