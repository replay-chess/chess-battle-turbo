// Phase 9 dev seed (phase-09 plan §6.8; build-plan WP-I1; interface-check §7 "§6.8 dev seed"): the member / trial /
// new / lapsed data the Play hub, the accept and share pages and the Home rating lines are checked against, written
// through the product's own write paths, never as hand-made rows:
//
//   rated games      played to the end on a real socket server (WS `bootServer`, in-process, fast timings) by two
//                    socket.io clients per game: `queue:join` → `queue:matched` → `game:join` → moves → `game:resign`;
//                    the server's finish statement writes the results and the Glicko-2 updates (P9 ratings fragment);
//   challenges       `createChallenge` / `cancelChallenge` / `acceptChallenge` (@repo/domain/play) with the web's own
//                    deps (`challengeDeps()`, the legend start through WP-X's adapter reader); SEEDEXP1 expires by the
//                    worker's own `challenges.expire` statement once its clock is moved back a day (the one write here
//                    that stands in for time passing); SEEDACC1's game is played to the end on the socket;
//   position shares  `createPositionShare` (catalogue source: the Kasparov–Topalov practice position read through the
//                    adapter, heading by the domain's `catalogueHeading`, exactly as SP-1 does) and `revokeShare`;
//   preferences      `patchPreferences` (@repo/domain/prefs);
//   billing          P1's persona column values (`personaRow` of WEB/scripts/dev/personas.ts: member, trial5, lapsed).
// The rating history before this week (games, peak, RD) has no product writer: it is the plan's "upserts" of
// `player_ratings`, chosen so the five games of the week land on the plan's numbers (BLITZ ≈ 1184, 42 games).
//
// Deviation from the plan's table, forced by the product: the pair cap (plan §8.5, PAIR_RATED_CAP_PER_DAY = 3) allows
// three rated games a day between `member` and `trial`, so the week's five rated Blitz games are three vs `trial`
// (two from the queue, SEEDACC1's friend game) and two vs a fifth persona, `rival`. Results W, L, W, W, L give the
// plan's sign pattern (+, −, +, +, −); the deltas are Glicko-2's, not hand-written.
//
// Run from apps/web (its tsconfig resolves the web modules' `@/` imports), against a local Postgres:
//   cd apps/web && npx tsx ../../packages/db/seed/p09-dev.ts                 # dry run: plan + current state
//   cd apps/web && npx tsx ../../packages/db/seed/p09-dev.ts --apply         # write (refuses a half-seeded target)
//   cd apps/web && npx tsx ../../packages/db/seed/p09-dev.ts --apply --reset # clear the seed's rows, write again
// `--member-email <email>` makes an existing account (e.g. a Clerk dev user) the `member` persona instead of the
// synthetic one. The Neon dev endpoint needs `--neon-dev` on top of the shared guards (stage B, the owner's call).
// Never run it while another socket server serves the same database's live games of these personas.
import * as nodeModule from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { mintSocketToken, parseSocketKeyRing } from "@repo/contracts/socket/token";
import { SHARE_CODE_ALPHABET } from "@repo/contracts/http/share";
import type { PrismaClient } from "#generated";
import { Prisma } from "#generated";
import { MAX_TARGET_USERS } from "../prisma/seed-guards";
import { createPrismaClient } from "../src/client";
import { checkTripwire, isEntryPoint, parseFlags, reportFailure, resolveWriteTarget, SeedGuardError } from "./target";
import { clearMemberGames, ensureSeedUser, SHARED_LETTER_EMAIL, type SeedUserSpec } from "./writer";

// ── The §6.8 data (pure) ───────────────────────────────────────────────────────────────────────────────────────────

export const P09_DEV_PERSONAS = ["member", "trial", "new", "lapsed", "rival"] as const;
export type P09DevPersona = (typeof P09_DEV_PERSONAS)[number];

/** Synthetic accounts (no Clerk identity, like the smoke and perf users); `member` can be bound to a real account. */
export const P09_DEV_USERS: Readonly<Record<P09DevPersona, SeedUserSpec>> = {
  member: { email: "p9-member@replaychess.local", code: "SEED_P9_MEMBER", googleId: "seed_p9_member", name: "martin_k", rating: null },
  trial: { email: "p9-trial@replaychess.local", code: "SEED_P9_TRIAL", googleId: "seed_p9_trial", name: "priya_s", rating: null },
  new: { email: "p9-new@replaychess.local", code: "SEED_P9_NEW", googleId: "seed_p9_new", name: "noah_new", rating: null },
  lapsed: { email: "p9-lapsed@replaychess.local", code: "SEED_P9_LAPSED", googleId: "seed_p9_lapsed", name: "lena_l", rating: null },
  rival: { email: "p9-rival@replaychess.local", code: "SEED_P9_RIVAL", googleId: "seed_p9_rival", name: "ravi_r", rating: null },
};

/** P1 billing persona (WEB/e2e/personas/p01.ts) per seed persona. */
export const P09_DEV_BILLING: Readonly<Record<P09DevPersona, "member" | "trial5" | "lapsed">> = {
  member: "member",
  trial: "trial5",
  new: "member",
  lapsed: "lapsed",
  rival: "member",
};

export type Pool = "BULLET" | "BLITZ" | "RAPID";
export interface RatingHistory {
  pool: Pool;
  rating: number;
  rd: number;
  games: number;
  peak: number;
}

/**
 * The rating rows before this week's games (plan §6.8 "upserts"). member BLITZ 1171 / 37 games + five games ≈ 1184 /
 * 42; trial 1238 / 17 + three games (one win) ≈ 1212 / 20; BULLET 3 games stays provisional ("1102?"); `new` has none ("no rating yet").
 */
export const P09_DEV_HISTORY: Readonly<Record<P09DevPersona, readonly RatingHistory[]>> = {
  member: [
    { pool: "BLITZ", rating: 1171, rd: 64, games: 37, peak: 1231 },
    { pool: "RAPID", rating: 1231, rd: 88, games: 12, peak: 1240 },
    { pool: "BULLET", rating: 1102, rd: 190, games: 3, peak: 1110 },
  ],
  trial: [{ pool: "BLITZ", rating: 1238, rd: 92, games: 17, peak: 1251 }],
  new: [],
  lapsed: [{ pool: "BLITZ", rating: 1150, rd: 120, games: 25, peak: 1188 }],
  rival: [{ pool: "BLITZ", rating: 1196, rd: 70, games: 31, peak: 1222 }],
};

/** This week's rated Blitz games of `member`, in order: opponent, how it is created, and whether `member` wins. */
export const P09_DEV_GAMES: readonly { opponent: "trial" | "rival"; via: "queue" | "challenge"; memberWins: boolean }[] = [
  { opponent: "trial", via: "queue", memberWins: true },
  { opponent: "trial", via: "queue", memberWins: false },
  { opponent: "trial", via: "challenge", memberWins: true },
  { opponent: "rival", via: "queue", memberWins: true },
  { opponent: "rival", via: "queue", memberWins: false },
];

export const P09_DEV_PREFS = { botStrength: 1200, tc: "5+3", lastTab: "online" } as const;

export const SEED_CHALLENGES = { open: "SEEDAAA1", expired: "SEEDEXP1", cancelled: "SEEDCAN1", accepted: "SEEDACC1" } as const;
/** A link `lapsed` created while still a member: open, but its creator no longer plays (accept → `unavailable`). */
export const SEED_LAPSED_CHALLENGE = "SEEDPAY1";
export const SEED_SHARES = { live: "seedshr1", revoked: "seedrev1" } as const;
export const SEED_SHARE_NOTE = "Find what Kasparov played here. I couldn't.";

/** The first plies of a real opening (the Ruy Lopez) before the loser resigns: a real game record, not an empty one. */
export const SEED_LINE = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"] as const;

const CHALLENGE_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * The 5 random bytes that encode to `code` (big-endian, 5 bits per character), so the domain's own code generator
 * (`random` dep) yields the plan's fixed codes. Inverse of `encodeChallengeCode` / `encodeShareCode`.
 */
export function bytesForCode(code: string, alphabet: string): Uint8Array {
  if (code.length !== 8) throw new SeedGuardError(`a code is 8 characters (got ${code})`);
  let value = 0;
  for (const ch of code) {
    const digit = alphabet.indexOf(ch);
    if (digit < 0) throw new SeedGuardError(`${code}: "${ch}" is not in the code alphabet`);
    value = value * 32 + digit;
  }
  const out = new Uint8Array(5);
  for (let i = 4; i >= 0; i--) {
    out[i] = value % 256;
    value = Math.floor(value / 256);
  }
  return out;
}

export const challengeBytes = (code: string) => bytesForCode(code, CHALLENGE_CODE_ALPHABET);
export const shareBytes = (code: string) => bytesForCode(code, SHARE_CODE_ALPHABET);

/** A `random` dep that answers with these bytes once (the domain retries a collision with a new draw: then it throws). */
export function fixedRandom(bytes: Uint8Array): (n: number) => Uint8Array {
  let used = false;
  return (n) => {
    if (used || n !== bytes.length) throw new SeedGuardError("the seed's fixed code is taken; run with --reset");
    used = true;
    return bytes;
  };
}

// ── The product modules (loaded from the monorepo by path; run from apps/web) ────────────────────────────────────

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");
const at = (rel: string) => pathToFileURL(path.join(REPO, rel)).href;

type Db = PrismaClient;
type Sql = Prisma.Sql;
type Side = "w" | "b";
type Billing = { plan: string | null; planInterval: string | null; subscriptionId: string | null; subscriptionStatus: string | null;
  subscriptionProductId: string | null; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; subscriptionUpdatedAt: Date | null;
  trialStartedAt: Date | null; trialEndsAt: Date | null };
type PositionForPlay = { slug: string; fen: string; positionId: string; white: string; black: string; year: number | null;
  startPly: number; prefixSans: string; sideToMove: Side; themes: string[] };
type ReadDeps = { creatorPlays: unknown; legend: (slug: string) => Promise<unknown> };
type ChallengeRecord = { dto: { status: string; gameRef: string | null }; creatorId: string; acceptedById: string | null };
interface ClientSocket {
  once(event: string, fn: (arg: unknown) => void): void;
  on(event: string, fn: (arg: never) => void): void;
  off(event: string, fn: (arg: never) => void): void;
  timeout(ms: number): { emitWithAck(name: string, payload?: unknown): Promise<unknown> };
  close(): void;
}

interface Product {
  personaRow(email: string, persona: unknown, now: Date): Billing;
  getPersona(name: string): unknown;
  readPracticeForPlay(db: Db): Promise<PositionForPlay[]>;
  readPositionForPlay(db: Db, slug: string): Promise<PositionForPlay | null>;
  challengeDeps(): ReadDeps;
  setChallengeLegendSource(fn: (slug: string) => Promise<PositionForPlay | null>): unknown;
  createChallenge(
    db: Db,
    input: { creatorId: bigint; body: Record<string, unknown> },
    deps: ReadDeps & { origin: string; random: (n: number) => Uint8Array; transaction: (s: readonly Sql[]) => Promise<unknown[][]> },
  ): Promise<{ data: { code: string } }>;
  cancelChallenge(db: Db, input: { code: string; me: bigint }): Promise<unknown>;
  acceptChallenge(db: Db, input: { code: string; me: { id: bigint; name: string }; now: Date }, deps: ReadDeps): Promise<{ gameRef: string; you: Side; rated: boolean }>;
  getChallengePublic(db: Db, code: string, deps: ReadDeps): Promise<ChallengeRecord | null>;
  acceptPageState(c: unknown, viewer: unknown): { kind: string; state?: string; reason?: string; gameRef?: string };
  createPositionShare(input: unknown, deps: { db: Db; transaction: (s: readonly Sql[]) => Promise<unknown[][]>; random: (n: number) => Uint8Array }): Promise<{ code: string }>;
  revokeShare(db: Db, viewerId: bigint, code: string): Promise<{ revokedNow: boolean }>;
  getSharePublic(db: Db, code: string): Promise<unknown>; // { state: "live" | "revoked" | "unknown" }
  catalogueHeading(p: Omit<PositionForPlay, "slug" | "fen" | "positionId">): unknown;
  patchPreferences(db: Db, userId: bigint, patch: unknown): Promise<{ changed: boolean }>;
  expireChallengesStatement(): { text: string; values: readonly unknown[] };
  bootServer(options: Record<string, unknown>): Promise<{ handle: { listen(port: number, host?: string): Promise<number> }; stop(): Promise<void> }>;
  loadEnv(raw: Record<string, string | undefined>): Record<string, unknown>;
  timingFor(env: unknown): unknown;
  SILENT_LOGGER: unknown;
  createMemoryMetrics(): unknown;
  staticLoopLag(ms?: number): unknown;
  io(url: string, opts: Record<string, unknown>): ClientSocket;
}

/** `import "server-only"` in the web and domain modules: only Next resolves it (the web int tests' stub). */
function stubServerOnly(): void {
  const stub = "data:text/javascript,export%20%7B%7D";
  nodeModule.registerHooks?.({
    resolve: (specifier, context, next) => (specifier === "server-only" ? { url: stub, shortCircuit: true } : next(specifier, context)),
  });
}

async function loadProduct(): Promise<Product> {
  stubServerOnly();
  const m = async (rel: string) => (await import(at(rel))) as Record<string, unknown>;
  const [personas, legend, challenges, create, cancel, accept, pub, state, share, revoke, sharePub, title, prefs, wkChallenges, boot, env, timing, ports, metrics] =
    await Promise.all([
      m("apps/web/scripts/dev/personas.ts"),
      m("apps/web/lib/play/legend-source.read.ts"),
      m("apps/web/lib/data/challenges.ts"),
      m("packages/domain/src/play/createChallenge.ts"),
      m("packages/domain/src/play/cancelChallenge.ts"),
      m("packages/domain/src/play/acceptChallenge.ts"),
      m("packages/domain/src/play/getChallengePublic.ts"),
      m("packages/domain/src/play/challengeState.ts"),
      m("packages/domain/src/shares/createPositionShare.ts"),
      m("packages/domain/src/shares/revokeShare.ts"),
      m("packages/domain/src/shares/getSharePublic.ts"),
      m("packages/domain/src/shares/shareTitle.ts"),
      m("packages/domain/src/prefs/patchPreferences.ts"),
      m("apps/analysis-worker/src/scheduler/recurring/challenges.ts"),
      m("apps/web-socket/src/boot.ts"),
      m("apps/web-socket/src/config/env.ts"),
      m("apps/web-socket/src/config/timing.ts"),
      m("apps/web-socket/src/ports.ts"),
      m("apps/web-socket/src/obs/metrics.ts"),
    ]);
  const requireWs = nodeModule.createRequire(path.join(REPO, "apps/web-socket/package.json"));
  const { io } = requireWs("socket.io-client") as { io: Product["io"] };
  return {
    personaRow: personas.personaRow as Product["personaRow"],
    getPersona: personas.getPersona as Product["getPersona"],
    readPracticeForPlay: legend.readPracticeForPlay as Product["readPracticeForPlay"],
    readPositionForPlay: legend.readPositionForPlay as Product["readPositionForPlay"],
    challengeDeps: challenges.challengeDeps as Product["challengeDeps"],
    setChallengeLegendSource: challenges.setChallengeLegendSource as Product["setChallengeLegendSource"],
    createChallenge: create.createChallenge as Product["createChallenge"],
    cancelChallenge: cancel.cancelChallenge as Product["cancelChallenge"],
    acceptChallenge: accept.acceptChallenge as Product["acceptChallenge"],
    getChallengePublic: pub.getChallengePublic as Product["getChallengePublic"],
    acceptPageState: state.acceptPageState as Product["acceptPageState"],
    createPositionShare: share.createPositionShare as Product["createPositionShare"],
    revokeShare: revoke.revokeShare as Product["revokeShare"],
    getSharePublic: sharePub.getSharePublic as Product["getSharePublic"],
    catalogueHeading: title.catalogueHeading as Product["catalogueHeading"],
    patchPreferences: prefs.patchPreferences as Product["patchPreferences"],
    expireChallengesStatement: wkChallenges.expireChallengesStatement as Product["expireChallengesStatement"],
    bootServer: boot.bootServer as Product["bootServer"],
    loadEnv: env.loadEnv as Product["loadEnv"],
    timingFor: timing.timingFor as Product["timingFor"],
    SILENT_LOGGER: ports.SILENT_LOGGER,
    createMemoryMetrics: ports.createMemoryMetrics as Product["createMemoryMetrics"],
    staticLoopLag: metrics.staticLoopLag as Product["staticLoopLag"],
    io,
  };
}

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type Member = { id: bigint; ref: string; name: string };
type Members = Record<P09DevPersona, Member>;

async function readMember(db: Db, email: string): Promise<Member | null> {
  const rows = await db.$queryRaw<Member[]>(Prisma.sql`SELECT id, "referenceId" AS ref, name FROM users WHERE email = ${email}`);
  return rows[0] ?? null;
}

/** What of the seed is already there (codes and rows), for the dry run and the half-seeded refusal. */
export async function seedPresence(db: Db, userIds: readonly bigint[]): Promise<{ challenges: string[]; shares: string[]; ratings: number; settings: number }> {
  const codes = [...Object.values(SEED_CHALLENGES), SEED_LAPSED_CHALLENGE];
  const shareCodes = Object.values(SEED_SHARES);
  const ids = userIds.length ? userIds : [-1n];
  const [c, s, r, u] = await Promise.all([
    db.$queryRaw<{ code: string }[]>(Prisma.sql`SELECT code FROM challenges WHERE code IN (${Prisma.join(codes)}) ORDER BY code`),
    db.$queryRaw<{ code: string }[]>(Prisma.sql`SELECT code FROM shares WHERE code IN (${Prisma.join(shareCodes)}) ORDER BY code`),
    db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM player_ratings WHERE "userId" IN (${Prisma.join(ids)})`),
    db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM user_settings WHERE "userId" IN (${Prisma.join(ids)})`),
  ]);
  return { challenges: c.map((x) => x.code), shares: s.map((x) => x.code), ratings: r[0]?.n ?? 0, settings: u[0]?.n ?? 0 };
}

/** Removes everything this seed writes for these personas (their games through P3's writer, which refuses A–R). */
async function resetSeed(db: Db, members: Members, emails: Record<P09DevPersona, string>, log: (l: string) => void): Promise<void> {
  const ids = Object.values(members).map((m) => m.id);
  const ch = await db.$executeRaw(Prisma.sql`
    DELETE FROM challenges WHERE code IN (${Prisma.join([...Object.values(SEED_CHALLENGES), SEED_LAPSED_CHALLENGE])}) OR "creatorId" IN (${Prisma.join(ids)})`);
  const sh = await db.$executeRaw(Prisma.sql`
    DELETE FROM shares WHERE kind = 'POSITION' AND (code IN (${Prisma.join(Object.values(SEED_SHARES))}) OR "ownerId" IN (${Prisma.join(ids)}))`);
  let games = 0;
  for (const p of P09_DEV_PERSONAS) games += await clearMemberGames(db, emails[p]);
  const pr = await db.$executeRaw(Prisma.sql`DELETE FROM player_ratings WHERE "userId" IN (${Prisma.join(ids)})`);
  const us = await db.$executeRaw(Prisma.sql`DELETE FROM user_settings WHERE "userId" IN (${Prisma.join(ids)})`);
  log(`  reset: ${ch} challenges, ${sh} shares, ${games} games, ${pr} rating rows, ${us} settings rows removed`);
}

function billingSql(userId: bigint, b: Billing): Sql {
  return Prisma.sql`
    UPDATE users SET plan = ${b.plan}, "planInterval" = ${b.planInterval}, "subscriptionId" = ${b.subscriptionId},
           "subscriptionStatus" = ${b.subscriptionStatus}, "subscriptionProductId" = ${b.subscriptionProductId},
           "currentPeriodEnd" = ${b.currentPeriodEnd}, "cancelAtPeriodEnd" = ${b.cancelAtPeriodEnd},
           "subscriptionUpdatedAt" = ${b.subscriptionUpdatedAt}, "trialStartedAt" = ${b.trialStartedAt},
           "trialEndsAt" = ${b.trialEndsAt}, "updatedAt" = (now() AT TIME ZONE 'UTC')
     WHERE id = ${userId}`;
}

/** The plan's rating-history upsert (no product writer exists for games before the seed's week). */
export function historySql(userId: bigint, h: RatingHistory): Sql {
  return Prisma.sql`
    INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, peak, "peakAt", "seededFrom", "seedRating", "seedRd", "updatedAt")
    VALUES (${userId}, ${h.pool}::"TimeClass", ${h.rating}, ${h.rd}, 0.06, ${h.games}, ${h.peak},
            (now() AT TIME ZONE 'UTC') - interval '20 days', 'default', 1500, 350,
            (now() AT TIME ZONE 'UTC') - interval '8 days')
    ON CONFLICT ("userId", pool) DO UPDATE
       SET rating = EXCLUDED.rating, rd = EXCLUDED.rd, volatility = EXCLUDED.volatility, games = EXCLUDED.games,
           peak = EXCLUDED.peak, "peakAt" = EXCLUDED."peakAt", "updatedAt" = EXCLUDED."updatedAt"`;
}

// ── The socket: rated games played to the end ─────────────────────────────────────────────────────────────────

interface Socketry {
  url: string;
  open(member: Member, run: string): Promise<ClientSocket>;
  stop(): Promise<void>;
}

async function startSocket(p: Product, db: Db): Promise<Socketry> {
  const secret = `t1:${randomBytes(32).toString("base64")}`;
  const keys = parseSocketKeyRing(secret);
  const env = p.loadEnv({ APP_ENV: "test", SOCKET_TOKEN_SECRET: secret, PROTOCOL_V1: "off", TIMING_PROFILE: "fast", RATINGS_APPLY: "on" });
  const journalDir = mkdtempSync(path.join(tmpdir(), "p09-dev-seed-"));
  const booted = await p.bootServer({
    env,
    db,
    log: p.SILENT_LOGGER,
    metrics: p.createMemoryMetrics(),
    timing: p.timingFor(env),
    journalDir,
    journal: { fsyncEveryMs: 20 },
    loopLag: p.staticLoopLag(0),
    drainTimeoutMs: 5_000,
  });
  const port = await booted.handle.listen(0, "127.0.0.1");
  const url = `http://127.0.0.1:${port}`;
  const sockets: ClientSocket[] = [];
  return {
    url,
    async open(member, run) {
      const { token } = mintSocketToken(
        // `r`: the claim the web mints while play-hub-v3 is on (the queue refuses a token without it, P9-FX-10); `{}`
        // carries no pool, so the socket reads the member's rows as for any first search.
        { sub: member.ref, env: "test", ent: Math.floor(Date.now() / 1000) + 86_400, role: "user", name: member.name, e2eRun: run, r: {} },
        keys,
        Date.now(),
      );
      const socket = p.io(url, { auth: { token, proto: 2 }, transports: ["websocket"], reconnection: false, forceNew: true });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", () => resolve());
        socket.once("connect_error", (err) => reject(err instanceof Error ? err : new Error(String(err))));
      });
      return socket;
    },
    async stop() {
      for (const s of sockets) s.close();
      await booted.stop();
      rmSync(journalDir, { recursive: true, force: true });
    },
  };
}

type Ack = { ok?: boolean; [k: string]: unknown };
const cmd = (s: ClientSocket, name: string, payload?: unknown, ms = 5_000) => s.timeout(ms).emitWithAck(name, payload) as Promise<Ack>;

function waitFor<T>(s: ClientSocket, event: string, ms: number, filter: (p: T) => boolean = () => true): Promise<T> {
  return new Promise((resolve, reject) => {
    const handler = (payload: T) => {
      if (!filter(payload)) return;
      clearTimeout(timer);
      s.off(event, handler as (arg: never) => void);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      s.off(event, handler as (arg: never) => void);
      reject(new SeedGuardError(`timed out waiting for "${event}"`));
    }, ms);
    s.on(event, handler as (arg: never) => void);
  });
}

function must(ack: Ack, what: string): Ack {
  if (ack.ok !== true) throw new SeedGuardError(`${what} refused: ${JSON.stringify(ack).slice(0, 200)}`);
  return ack;
}

/** Both players join `ref`, play SEED_LINE, and the loser resigns. Resolves with the server's `game:result`. */
async function playToResignation(sock: { w: ClientSocket; b: ClientSocket }, ref: string, winner: Side): Promise<Record<string, unknown>> {
  const result = waitFor<Record<string, unknown>>(sock.w, "game:result", 30_000);
  const phase = waitFor<{ phase: string }>(sock.w, "game:phase", 30_000, (p) => p.phase === "first_move" || p.phase === "playing");
  must(await cmd(sock.w, "game:join", { ref }), "game:join (white)");
  must(await cmd(sock.b, "game:join", { ref }), "game:join (black)");
  await phase;
  for (let ply = 0; ply < SEED_LINE.length; ply++) {
    const s = ply % 2 === 0 ? sock.w : sock.b;
    must(await cmd(s, "game:move", { ref, ply, uci: SEED_LINE[ply], clientMoveId: `seed${ply}${randomBytes(3).toString("hex")}` }), `move ${ply}`);
  }
  must(await cmd(winner === "w" ? sock.b : sock.w, "game:resign", { ref }), "game:resign");
  return result;
}

/**
 * `queue:join` as the client sends it (useQueue): the per-member window (1 join per 2 s, P9 FIX-1) answers a short
 * `rate_limited` when the same member searched a moment ago (the previous seeded game); wait and send it again.
 */
async function queueJoin(sock: ClientSocket): Promise<Ack> {
  for (let attempt = 0; ; attempt++) {
    const ack = await cmd(sock, "queue:join", { tc: "5+3", position: "start", color: "random" });
    const wait = (ack as { code?: string; retryAfterMs?: number }).code === "rate_limited" ? (ack as { retryAfterMs?: number }).retryAfterMs : undefined;
    if (ack.ok === true || wait === undefined || wait > 2_000 || attempt >= 3) return ack;
    await new Promise((r) => setTimeout(r, wait + 25));
  }
}

async function queueGame(s: Socketry, a: Member, b: Member, aWins: boolean): Promise<{ ref: string; rated: unknown }> {
  const run = `p9seed${randomBytes(4).toString("hex")}`;
  const A = await s.open(a, run);
  const B = await s.open(b, run);
  const ma = waitFor<{ gameRef: string; you: Side }>(A, "queue:matched", 15_000);
  const mb = waitFor<{ gameRef: string; you: Side }>(B, "queue:matched", 15_000);
  must(await queueJoin(A), "queue:join (a)");
  must(await queueJoin(B), "queue:join (b)");
  const [ea] = await Promise.all([ma, mb]);
  const sock = ea.you === "w" ? { w: A, b: B } : { w: B, b: A };
  const aSide = ea.you;
  const res = await playToResignation(sock, ea.gameRef, aWins ? aSide : aSide === "w" ? "b" : "w");
  A.close();
  B.close();
  return { ref: ea.gameRef, rated: res.ratings ?? null };
}

// ── The seed ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface P09DevOptions {
  apply: boolean;
  reset: boolean;
  memberEmail?: string;
  log?: (line: string) => void;
  origin?: string;
}

export interface P09DevReport {
  applied: boolean;
  games: { ref: string; opponent: string; memberWins: boolean; rated: boolean }[];
  states: Record<string, string>;
}

export async function seedP09Dev(db: Db, opts: P09DevOptions): Promise<P09DevReport> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const emails = Object.fromEntries(P09_DEV_PERSONAS.map((p) => [p, P09_DEV_USERS[p].email])) as Record<P09DevPersona, string>;
  if (opts.memberEmail) emails.member = opts.memberEmail.trim().toLowerCase();
  for (const e of Object.values(emails)) {
    if (SHARED_LETTER_EMAIL.test(e)) throw new SeedGuardError(`refusing ${e}: the shared e2e users A–R only gain data`);
  }
  await checkTripwire(db, MAX_TARGET_USERS);

  const existing = await Promise.all(P09_DEV_PERSONAS.map((p) => readMember(db, emails[p])));
  const presence = await seedPresence(db, existing.filter((m): m is Member => m !== null).map((m) => m.id));
  log(`  personas present: ${P09_DEV_PERSONAS.filter((_, i) => existing[i]).join(", ") || "none"}`);
  log(`  seed challenges present: ${presence.challenges.join(", ") || "none"}; shares: ${presence.shares.join(", ") || "none"}; ` +
    `rating rows ${presence.ratings}; settings rows ${presence.settings}`);
  if (!opts.apply) {
    log(`  dry run: would write ${P09_DEV_PERSONAS.length} personas, ${P09_DEV_GAMES.length} rated games on the socket, ` +
      `challenges ${[...Object.values(SEED_CHALLENGES), SEED_LAPSED_CHALLENGE].join("/")}, shares ${Object.values(SEED_SHARES).join("/")}, prefs. Pass --apply.`);
    return { applied: false, games: [], states: {} };
  }
  if (!opts.reset && (presence.challenges.length || presence.shares.length || presence.ratings)) {
    throw new SeedGuardError("the target already holds seed rows; run with --reset to clear and write them again");
  }
  if (opts.memberEmail && !existing[0]) throw new SeedGuardError(`--member-email: no users row for ${emails.member}`);

  const p = await loadProduct();
  const now = new Date();

  // Personas: synthetic users (P3's writer), P1 billing columns, the rating history.
  const members = {} as Members;
  for (const persona of P09_DEV_PERSONAS) {
    const spec = { ...P09_DEV_USERS[persona], email: emails[persona] };
    if (persona === "member" && opts.memberEmail) members.member = existing[0]!;
    else members[persona] = (await ensureSeedUser(db, spec, true)).member!;
  }
  if (opts.reset) await resetSeed(db, members, emails, log);
  for (const persona of P09_DEV_PERSONAS) {
    if (!(persona === "member" && opts.memberEmail)) {
      // `lapsed` is a member until its link is created below; then its subscription ends.
      const billing = persona === "lapsed" ? "member" : P09_DEV_BILLING[persona];
      await db.$executeRaw(billingSql(members[persona].id, p.personaRow(emails[persona], p.getPersona(billing), now)));
    }
    for (const h of P09_DEV_HISTORY[persona]) await db.$executeRaw(historySql(members[persona].id, h));
  }
  log(`  personas: ${P09_DEV_PERSONAS.map((x) => `${x}=${members[x].name}`).join(", ")}`);

  // Preferences through WP-H's writer.
  await p.patchPreferences(db, members.member.id, { play: { ...P09_DEV_PREFS } });

  // Challenges through the domain with the web's deps (the legend start through WP-X's adapter reader, uncached).
  p.setChallengeLegendSource((slug) => p.readPositionForPlay(db, slug));
  const deps = p.challengeDeps();
  const practice = await p.readPracticeForPlay(db);
  const opera = practice.find((x) => /Morphy/.test(x.white));
  const kasparov = practice.find((x) => /Kasparov/.test(x.white) && /Topalov/.test(x.black));
  if (!opera || !kasparov) throw new SeedGuardError("the Opera Game and Kasparov–Topalov practice positions are missing: run seed:content first");
  const origin = opts.origin ?? "http://localhost:3000";
  const tx = (statements: readonly Sql[]) => db.$transaction(statements.map((s) => db.$queryRaw<unknown[]>(s)));
  const create = (code: string, body: Record<string, unknown>) =>
    p.createChallenge(db, { creatorId: members.member.id, body }, { ...deps, origin, transaction: tx, random: fixedRandom(challengeBytes(code)) });
  await create(SEED_CHALLENGES.expired, { tc: "3+2", startFrom: "start", color: "random", rated: true });
  await create(SEED_CHALLENGES.cancelled, { tc: "10+0", startFrom: "start", color: "white", rated: false });
  await create(SEED_CHALLENGES.accepted, { tc: "5+3", startFrom: "start", color: "white", rated: true });
  await create(SEED_CHALLENGES.open, { tc: "5+3", startFrom: "legend", positionSlug: opera.slug, color: "random", rated: true });
  await p.cancelChallenge(db, { code: SEED_CHALLENGES.cancelled, me: members.member.id });
  await p.createChallenge(
    db,
    { creatorId: members.lapsed.id, body: { tc: "5+0", startFrom: "start", color: "random", rated: true } },
    { ...deps, origin, transaction: tx, random: fixedRandom(challengeBytes(SEED_LAPSED_CHALLENGE)) },
  );
  await db.$executeRaw(billingSql(members.lapsed.id, p.personaRow(emails.lapsed, p.getPersona(P09_DEV_BILLING.lapsed), now)));
  // Time passes for SEEDEXP1 (created a day ago), then the worker's own HOUSEKEEPING statement expires it.
  await db.$executeRaw(Prisma.sql`
    UPDATE challenges SET "createdAt" = (now() AT TIME ZONE 'UTC') - interval '25 hours',
                          "expiresAt" = (now() AT TIME ZONE 'UTC') - interval '1 hour'
     WHERE code = ${SEED_CHALLENGES.expired}`);
  const expire = p.expireChallengesStatement();
  await db.$executeRawUnsafe(expire.text, ...expire.values);

  // Shares through the domain (SP-1's catalogue source and heading; a fen share, then Stop Sharing).
  const transaction = (statements: readonly Sql[]) => db.$transaction(statements.map((s) => db.$queryRaw<unknown[]>(s)));
  await p.createPositionShare(
    {
      owner: { id: members.member.id, displayName: members.member.name },
      source: {
        kind: "catalogue",
        slug: kasparov.slug,
        fen: kasparov.fen,
        chessPositionId: BigInt(kasparov.positionId),
        heading: p.catalogueHeading(kasparov),
      },
      note: SEED_SHARE_NOTE,
    },
    { db, transaction, random: fixedRandom(shareBytes(SEED_SHARES.live)) },
  );
  await p.createPositionShare(
    { owner: { id: members.member.id, displayName: members.member.name }, source: { kind: "fen", fen: opera.fen }, note: null },
    { db, transaction, random: fixedRandom(shareBytes(SEED_SHARES.revoked)) },
  );
  await p.revokeShare(db, members.member.id, SEED_SHARES.revoked);

  // The week's rated Blitz games, on a real socket server.
  const socket = await startSocket(p, db);
  const games: P09DevReport["games"] = [];
  try {
    for (const g of P09_DEV_GAMES) {
      const opp = members[g.opponent];
      if (g.via === "queue") {
        const r = await queueGame(socket, members.member, opp, g.memberWins);
        games.push({ ref: r.ref, opponent: g.opponent, memberWins: g.memberWins, rated: r.rated !== null });
        continue;
      }
      const acc = await p.acceptChallenge(db, { code: SEED_CHALLENGES.accepted, me: { id: opp.id, name: opp.name }, now: new Date() }, deps);
      const run = `p9seed${randomBytes(4).toString("hex")}`;
      const accepter = await socket.open(opp, run);
      const creator = await socket.open(members.member, run);
      const sock = acc.you === "w" ? { w: accepter, b: creator } : { w: creator, b: accepter };
      const memberSide: Side = acc.you === "w" ? "b" : "w";
      const res = await playToResignation(sock, acc.gameRef, g.memberWins ? memberSide : acc.you);
      accepter.close();
      creator.close();
      games.push({ ref: acc.gameRef, opponent: g.opponent, memberWins: g.memberWins, rated: (res.ratings ?? null) !== null });
    }
  } finally {
    await socket.stop();
  }
  for (const g of games) log(`  game ${g.ref}: member vs ${g.opponent}, member ${g.memberWins ? "won" : "lost"}, ${g.rated ? "rated" : "CASUAL"}`);

  const states = await verifyStates(p, db, members, deps);
  for (const [k, v] of Object.entries(states)) log(`  ${k.padEnd(34)} ${v}`);
  return { applied: true, games, states };
}

/** The §6.8 states as the product's readers decide them (the pages call the same functions). */
async function verifyStates(p: Product, db: Db, m: Members, deps: ReadDeps): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const member = (id: bigint, entitled: boolean) => ({ id: String(id), member: entitled });
  const stateOf = async (code: string, viewer: { id: string; member: boolean } | null) => {
    const r = await p.getChallengePublic(db, code, deps);
    const d = p.acceptPageState(
      r ? { publicStatus: r.dto.status, creatorId: r.creatorId, acceptedById: r.acceptedById, gameRef: r.dto.gameRef } : null,
      viewer,
    );
    return [d.kind, d.state, d.reason].filter(Boolean).join(":");
  };
  out[`/join/${SEED_CHALLENGES.open} signed out`] = await stateOf(SEED_CHALLENGES.open, null);
  out[`/join/${SEED_CHALLENGES.open} as new`] = await stateOf(SEED_CHALLENGES.open, member(m.new.id, true));
  out[`/join/${SEED_CHALLENGES.open} as member (own)`] = await stateOf(SEED_CHALLENGES.open, member(m.member.id, true));
  out[`/join/${SEED_CHALLENGES.open} as lapsed`] = await stateOf(SEED_CHALLENGES.open, member(m.lapsed.id, false));
  out[`/join/${SEED_CHALLENGES.expired} as new`] = await stateOf(SEED_CHALLENGES.expired, member(m.new.id, true));
  out[`/join/${SEED_CHALLENGES.cancelled} as new`] = await stateOf(SEED_CHALLENGES.cancelled, member(m.new.id, true));
  out[`/join/${SEED_LAPSED_CHALLENGE} as new (lapsed creator)`] = await stateOf(SEED_LAPSED_CHALLENGE, member(m.new.id, true));
  out[`/join/${SEED_CHALLENGES.accepted} as new`] = await stateOf(SEED_CHALLENGES.accepted, member(m.new.id, true));
  out[`/join/${SEED_CHALLENGES.accepted} as trial (player)`] = await stateOf(SEED_CHALLENGES.accepted, member(m.trial.id, true));
  const shareState = async (code: string) => ((await p.getSharePublic(db, code)) as { state: string }).state;
  out[`/s/${SEED_SHARES.live}`] = await shareState(SEED_SHARES.live);
  out[`/s/${SEED_SHARES.revoked}`] = await shareState(SEED_SHARES.revoked);
  const ratings = await db.$queryRaw<{ name: string; pool: string; rating: number; rd: number; games: number; peak: number | null }[]>(Prisma.sql`
    SELECT u.name, r.pool::text AS pool, round(r.rating)::int AS rating, round(r.rd)::int AS rd, r.games, r.peak
      FROM player_ratings r JOIN users u ON u.id = r."userId"
     WHERE r."userId" IN (${Prisma.join(Object.values(m).map((x) => x.id))}) ORDER BY u.name, r.pool`);
  for (const r of ratings) out[`rating ${r.name} ${r.pool}`] = `${r.rating} (RD ${r.rd}, ${r.games} games, peak ${r.peak ?? "-"})`;
  out["rating new"] = ratings.some((r) => r.name === m.new.name) ? "HAS ROWS" : "none (no rating yet)";
  const week = await db.$queryRaw<{ n: number; deltas: number[] }[]>(Prisma.sql`
    SELECT count(*)::int AS n, array_agg(round(gp."ratingDelta")::int ORDER BY g."completedAt") AS deltas
      FROM game_players gp JOIN games g ON g.id = gp."gameId"
     WHERE gp."userId" = ${m.member.id} AND gp.rated AND g."timeClass" = 'BLITZ'
       AND g."completedAt" >= date_trunc('week', (now() AT TIME ZONE 'UTC'))`);
  out["member rated Blitz games this week"] = `${week[0]?.n ?? 0}, deltas ${JSON.stringify(week[0]?.deltas ?? [])}`;
  const prefs = await db.$queryRaw<{ play: unknown }[]>(Prisma.sql`SELECT prefs->'play' AS play FROM user_settings WHERE "userId" = ${m.member.id}`);
  out["member prefs.play"] = JSON.stringify(prefs[0]?.play ?? null);
  return out;
}

async function main(): Promise<void> {
  const { flags, values } = parseFlags(process.argv.slice(2), { booleans: ["--apply", "--reset", "--neon-dev"], values: ["--member-email", "--origin"] });
  const target = resolveWriteTarget();
  if (target.kind !== "local" && !flags.has("--neon-dev")) {
    throw new SeedGuardError(`refusing ${target.host}: this seed writes a local Postgres unless --neon-dev is passed`);
  }
  console.log(`P9 dev seed → ${target.host} (${target.kind}, URL from ${target.origin})${flags.has("--apply") ? "" : " [dry run]"}`);
  const db = createPrismaClient({ datasourceUrl: target.url });
  // The web modules (lib/prisma, the legend adapter) read DATABASE_URL on first use: the same target.
  process.env.DATABASE_URL = target.url;
  try {
    const memberEmail = values.get("--member-email");
    const origin = values.get("--origin");
    await seedP09Dev(db, {
      apply: flags.has("--apply"),
      reset: flags.has("--reset"),
      ...(memberEmail ? { memberEmail } : {}),
      ...(origin ? { origin } : {}),
    });
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (err) => {
      reportFailure("p09-dev seed", err);
      process.exit(1);
    },
  );
}
