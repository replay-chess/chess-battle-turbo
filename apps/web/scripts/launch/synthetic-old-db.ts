/**
 * The SYNTHETIC old production database (phase-13 plan §6.4, §8.4, §8.9 R#0, §12.4; interface check R6; P13-D2).
 *
 * Stage A never connects to the real old project. Rehearsal 0 runs on this instead: an empty LOOPBACK database brought
 * to exactly production's 17-migration schema with `prisma migrate deploy` of the 17 baseline folders (so
 * `_prisma_migrations` holds the same names and checksums production has), then filled with generated rows at the real
 * order of magnitude (CLAUDE.md: 104 users, 378 games, 3,641 openings, 51 legends, 18 tournaments) and the edge cases
 * the window must survive:
 *
 *   - drift: a `db push`-style column `users."lastSeenAt"` and its index `users_lastSeenAt_idx` that no migration
 *     created (the 2026-03-08 incident's shape) → the data-only restore fails and the §8.4 transit path is needed;
 *   - orphans where the old schema has no FK: `games."chessPositionId"` naming deleted positions, a matchmaking row
 *     naming a missing opening;
 *   - duplicates the old unique indexes allow: e-mails differing only in case, Chess.com handles differing only in case,
 *     two users with the same display name;
 *   - nulls in every nullable column family; id gaps (deleted rows) and sequences ahead of max(id);
 *   - the §12.4 legacy game shapes: a lost final mating move (DB-03), `draw_agreement` on a threefold and on a
 *     fifty-move position, unknown colours, an illegal entry mid-history, a junk entry, an empty and a NULL gameData,
 *     the three moveHistory entry formats (objects, SAN strings, UCI strings), traceContext blobs, stale live games;
 *   - the two system users (CHESS_BOT_001, DEMO_PLAYER_001), three admins, monthly and yearly subscribers, trialists,
 *     a scheduled cancellation, grace and expired states, old provider customer ids (with and without a subscription;
 *     the new site maps that column to nothing).
 *
 * Moves come from real games already in the repository (CC0 Lichess sample, the Chess.com fixture archive, the P6 clock
 * games and the rules fixtures); positions are cut from those games, so every history replays legally. Names, e-mails
 * (`…@test.invalid`, RFC 2606), handles, Clerk-style ids and provider ids are generated: no real person's data and never
 * a dump of the real database. Deterministic: the same `--seed` and `--anchor` give the same rows.
 *
 *   pnpm --filter web exec tsx scripts/launch/synthetic-old-db.ts                       # dry run: the plan and counts
 *   pnpm --filter web exec tsx scripts/launch/synthetic-old-db.ts --apply [--seed 13] [--anchor 2026-12-16]
 *        [--target-env OLD_DIRECT_URL] [--provider-fixture <file outside the repo>]
 *
 * The target (OLD_DIRECT_URL by default; `source bin/env.sh; p13launchdb` on the harness) must be loopback and EMPTY
 * (no public table): create it with `$B/db.sh shadow oldprod`. `--provider-fixture` writes the payment provider's view
 * of the live synthetic subscriptions (with two deliberate differences; provider-neutral, lib/billing-reconcile.ts
 * `BillingFixture`) for the local billing fake (reconcile-billing).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";
import { LaunchGuardError } from "./lib/guard";
import { REPO_ROOT, BASELINE_MIGRATIONS } from "./lib/variant";
import type { FixtureSubscription } from "./lib/billing-reconcile";
import { appliedMigrations, ident, openDb, publicTables, redactUrls, resolveTarget, rows, tableColumns } from "./lib/db-target";
import { assertOutsideRepo, migrateDeploy } from "./lib/pg-tools";

// ── deterministic randomness ─────────────────────────────────────────────────────────────────────────────────────

export type Rng = () => number;

/** mulberry32: small, fast, deterministic. */
export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const int = (r: Rng, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
export const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const B36 = "0123456789abcdefghijklmnopqrstuvwxyz";
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const randStr = (r: Rng, n: number, alphabet: string) => Array.from({ length: n }, () => alphabet[Math.floor(r() * alphabet.length)]).join("");

/** A cuid-shaped id ("c" + 24 base-36 characters), the old site's referenceId format. */
export function cuidLike(r: Rng): string {
  return `c${randStr(r, 24, B36)}`;
}

// ── sources (real games and the opening TSVs already in the repo) ────────────────────────────────────────────────

export const STANDARD_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export interface SourceMove {
  from: string;
  to: string;
  san: string;
  promotion?: string;
}

export interface SourceGame {
  /** "file#n" (a repo path and index, never a URL). */
  source: string;
  startFen: string;
  moves: SourceMove[];
  /** "1-0" | "0-1" | "1/2-1/2" | "*" */
  result: string;
  /** Legacy `gameData.method` for the final position. */
  method: "checkmate" | "resignation" | "timeout" | "stalemate" | "insufficient_material" | "draw_agreement" | null;
  finalFen: string;
  timeControl: { initial: number; increment: number } | null;
}

export interface OpeningRow {
  eco: string;
  name: string;
  pgn: string;
  fen: string;
  sideToMove: string;
  moveCount: number;
  sans: string[];
}

const OPENING_FILES = ["a.tsv", "b.tsv", "c.tsv", "d.tsv", "e.tsv"];

/** The opening catalogue exactly as the old site's opening seed built it (packages/db/prisma/opening-seed.ts). */
export function loadOpenings(dir: string = path.join(REPO_ROOT, "apps/web/public/openings")): OpeningRow[] {
  const out: OpeningRow[] = [];
  for (const f of OPENING_FILES) {
    const lines = readFileSync(path.join(dir, f), "utf8").trim().split("\n");
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i]!.trim().split("\t");
      if (parts.length < 3) continue;
      const [eco, name, pgn] = [parts[0]!.trim(), parts[1]!.trim(), parts[2]!.trim()];
      const chess = new Chess();
      chess.loadPgn(pgn);
      const fen = chess.fen();
      out.push({ eco, name, pgn, fen, sideToMove: fen.split(" ")[1] === "b" ? "black" : "white", moveCount: chess.history().length, sans: chess.history() });
    }
  }
  return out;
}

function header(pgn: string, key: string): string | null {
  const m = new RegExp(`\\[${key} "([^"]*)"\\]`).exec(pgn);
  return m ? m[1]! : null;
}

function methodOf(chess: Chess, result: string, termination: string): SourceGame["method"] {
  if (chess.isCheckmate()) return "checkmate";
  if (chess.isStalemate()) return "stalemate";
  if (chess.isInsufficientMaterial() && result === "1/2-1/2") return "insufficient_material";
  if (/time|timeout/i.test(termination)) return "timeout";
  if (result === "1/2-1/2") return "draw_agreement";
  if (result === "1-0" || result === "0-1") return "resignation";
  return null;
}

function timeControlOf(raw: string | null): SourceGame["timeControl"] {
  const m = raw ? /^(\d+)(?:\+(\d+))?$/.exec(raw) : null;
  return m ? { initial: Number(m[1]), increment: Number(m[2] ?? 0) } : null;
}

/** Parses every game of a PGN text (comments, clocks and `%` lines allowed). Unparseable games are skipped. */
export function parsePgnGames(text: string, sourceName: string): SourceGame[] {
  const clean = text
    .split("\n")
    .filter((l) => !l.startsWith("%"))
    .join("\n");
  const chunks = clean.split(/\n\s*\n(?=\[)/).filter((c) => c.includes("["));
  const out: SourceGame[] = [];
  chunks.forEach((chunk, i) => {
    try {
      const fen = header(chunk, "FEN");
      const chess = new Chess(fen ?? undefined);
      chess.loadPgn(chunk);
      const verbose = chess.history({ verbose: true });
      if (verbose.length === 0) return;
      const result = header(chunk, "Result") ?? "*";
      out.push({
        source: `${sourceName}#${i}`,
        startFen: fen ?? STANDARD_FEN,
        moves: verbose.map((m) => ({ from: m.from, to: m.to, san: m.san, ...(m.promotion ? { promotion: m.promotion } : {}) })),
        result,
        method: methodOf(chess, result, `${header(chunk, "Termination") ?? ""} ${header(chunk, "RcExpect") ?? ""}`),
        finalFen: chess.fen(),
        timeControl: timeControlOf(header(chunk, "TimeControl")),
      });
    } catch {
      // a fixture the old site could not have produced (e.g. a deliberately illegal one): not a source
    }
  });
  return out;
}

/** Every real game the repository holds (CC0 Lichess sample, Chess.com fixture archive, P6 clock games, rules). */
export function loadSourceGames(root: string = REPO_ROOT): SourceGame[] {
  const out: SourceGame[] = [];
  const lichess = "apps/web/scripts/openings/__fixtures__/lichess-cc0-sample-200.pgn";
  out.push(...parsePgnGames(readFileSync(path.join(root, lichess), "utf8"), "lichess-cc0-sample"));
  const ccDir = "packages/chess-fixtures/import/chesscom/knightowl_88";
  for (const f of readdirSync(path.join(root, ccDir)).filter((x) => /^\d{4}-\d{2}\.json$/.test(x)).sort()) {
    const j = JSON.parse(readFileSync(path.join(root, ccDir, f), "utf8")) as { games: { pgn?: string }[] };
    j.games.forEach((g, i) => {
      if (g.pgn) out.push(...parsePgnGames(g.pgn, `chesscom-${f}-${i}`));
    });
  }
  for (const dir of ["packages/chess-fixtures/weakness/clock-games", "packages/chess-fixtures/pgn/rules"]) {
    for (const f of readdirSync(path.join(root, dir)).filter((x) => x.endsWith(".pgn")).sort()) {
      out.push(...parsePgnGames(readFileSync(path.join(root, dir, f), "utf8"), path.basename(f, ".pgn")));
    }
  }
  return out;
}

// ── the dataset ──────────────────────────────────────────────────────────────────────────────────────────────────

export type Cell = string | number | boolean | null | Date | Record<string, unknown> | unknown[];
export type Row = Record<string, Cell>;

export interface Dataset {
  users: Row[];
  user_stats: Row[];
  chess_com_profiles: Row[];
  legends: Row[];
  chess_positions: Row[];
  openings: Row[];
  tournaments: Row[];
  tournament_participants: Row[];
  games: Row[];
  matchmaking_queue: Row[];
  /** The drift column's values (users.id → lastSeenAt), written after the ALTER. */
  lastSeenAt: { id: number; at: Date }[];
  /** Sequence positions (≥ max id: deleted rows). */
  sequences: Record<string, number>;
  /** What the generator did on purpose, for the report and the tests. */
  shapes: Record<string, number>;
  /** The provider's view of each live subscription (lib/billing-reconcile.ts fixture, for the local billing fake). */
  provider: FixtureSubscription[];
  /** The old schema's provider customer ids (users.id → id): written by SQL on the old database only (buildOldDatabase). */
  oldCustomers: { id: number; customer: string }[];
}

/** Synthetic provider product ids of the old site's rows (monthly and yearly; the provider view keys them by plan). */
export const SYNTHETIC_PRODUCTS = { monthly: "pdt_synth_monthly", yearly: "pdt_synth_yearly" } as const;

export const SYSTEM_USER_CODES = ["CHESS_BOT_001", "DEMO_PLAYER_001"] as const;

export interface GenOptions {
  seed: number;
  /** "Now" of the synthetic site (UTC midnight); subscription periods are set around it. */
  anchor: Date;
  users?: number;
  games?: number;
  legends?: number;
  tournaments?: number;
  positions?: number;
}

const FIRST = ["Aarav", "Priya", "Liam", "Sofia", "Mateo", "Hana", "Noah", "Amara", "Ishaan", "Elena", "Kofi", "Mei", "Lucas", "Zara", "Arjun", "Nina", "Omar", "Ava", "Ravi", "Lena", "Diego", "Yuki", "Felix", "Anya", "Tariq", "Maya", "Jonas", "Leila", "Kenji", "Isla"];
const LAST = ["Sharma", "Okafor", "Novak", "Silva", "Tanaka", "Reyes", "Iyer", "Kowalski", "Haddad", "Lindqvist", "Mensah", "Ferreira", "Petrov", "Nakamura", "Costa", "Moreau", "Rahman", "Fischer", "Lopez", "Varga"];
const HANDLE_WORDS = ["knight", "rook", "pawn", "bishop", "gambit", "tactic", "endgame", "fork", "castle", "blitz", "zugzwang", "fianchetto"];

/** Fifty-one historical players (public figures; the old site's legend catalogue had this shape). */
export const LEGEND_NAMES = [
  "Paul Morphy", "Wilhelm Steinitz", "Emanuel Lasker", "Jose Raul Capablanca", "Alexander Alekhine", "Max Euwe", "Mikhail Botvinnik",
  "Vasily Smyslov", "Mikhail Tal", "Tigran Petrosian", "Boris Spassky", "Bobby Fischer", "Anatoly Karpov", "Garry Kasparov",
  "Vladimir Kramnik", "Viswanathan Anand", "Magnus Carlsen", "Adolf Anderssen", "Howard Staunton", "Siegbert Tarrasch",
  "Aron Nimzowitsch", "Akiba Rubinstein", "Richard Reti", "Frank Marshall", "Savielly Tartakower", "Paul Keres", "David Bronstein",
  "Efim Geller", "Viktor Korchnoi", "Bent Larsen", "Lev Polugaevsky", "Leonid Stein", "Vera Menchik", "Nona Gaprindashvili",
  "Maia Chiburdanidze", "Judit Polgar", "Susan Polgar", "Hou Yifan", "Alexander Morozevich", "Veselin Topalov", "Vassily Ivanchuk",
  "Peter Svidler", "Levon Aronian", "Fabiano Caruana", "Hikaru Nakamura", "Ding Liren", "Ian Nepomniachtchi", "Wesley So",
  "Anish Giri", "Alireza Firouzja", "Gukesh Dommaraju",
];

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString();
const daysFrom = (anchor: Date, d: number) => new Date(anchor.getTime() + d * DAY);

/**
 * Builds every row (pure: the sources and the options decide everything). Ids are explicit and leave gaps, as deleted
 * rows do; `sequences` sits above max(id).
 */
export function buildDataset(opts: GenOptions, src: { openings: OpeningRow[]; games: SourceGame[] }): Dataset {
  const r = rng(opts.seed);
  const anchor = opts.anchor;
  const shapes: Record<string, number> = {};
  const bump = (k: string, n = 1) => (shapes[k] = (shapes[k] ?? 0) + n);
  const nUsers = opts.users ?? 104;
  const nGames = opts.games ?? 378;
  const nLegends = opts.legends ?? 51;
  const nTournaments = opts.tournaments ?? 18;
  const nPositions = opts.positions ?? 120;

  // ── users ──
  const users: Row[] = [];
  const provider: FixtureSubscription[] = [];
  const oldCustomers: { id: number; customer: string }[] = [];
  let nextUserId = 1;
  const usedEmails = new Set<string>();
  const usedCodes = new Set<string>();
  const newUser = (over: Partial<Row>): Row => {
    if (r() < 0.09) nextUserId += int(r, 1, 3); // a deleted account's gap
    const id = nextUserId++;
    const created = daysFrom(anchor, -int(r, 25, 420));
    let code = `PLAYER_${randStr(r, 6, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789")}`;
    while (usedCodes.has(code)) code = `PLAYER_${randStr(r, 6, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789")}`;
    usedCodes.add(code);
    const first = pick(r, FIRST);
    const last = pick(r, LAST);
    let email = `${first}.${last}${int(r, 1, 99)}`.toLowerCase() + "@test.invalid";
    while (usedEmails.has(email)) email = `${first}.${last}${int(r, 100, 999)}`.toLowerCase() + "@test.invalid";
    usedEmails.add(email);
    const row: Row = {
      id,
      referenceId: cuidLike(r),
      code,
      googleId: `user_${randStr(r, 27, B62)}`,
      email,
      name: `${first} ${last}`,
      profilePictureUrl: r() < 0.55 ? `https://img.clerk.com/synthetic-${randStr(r, 20, B36)}` : null,
      dateOfBirth: r() < 0.12 ? new Date(Date.UTC(int(r, 1960, 2010), int(r, 0, 11), int(r, 1, 28))) : null,
      isActive: true,
      createdAt: created,
      updatedAt: new Date(created.getTime() + int(r, 0, 20) * DAY),
      onboarded: r() < 0.82,
      role: "USER",
      plan: null,
      planInterval: null,
      subscriptionId: null,
      subscriptionStatus: null,
      subscriptionProductId: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      subscriptionUpdatedAt: null,
      trialStartedAt: null,
      trialEndsAt: null,
      ...(over as Row),
    };
    users.push(row);
    return row;
  };

  // System users first (the old site created them in its first weeks).
    // The old site's seed values for both (packages/db/prisma/seed.ts; launch/ASSUMPTIONS.md A-7).
  const bot = newUser({ code: "CHESS_BOT_001", googleId: "bot_system_user", email: "bot@replaychess.local", name: "Chess Bot", onboarded: true, profilePictureUrl: null });
  const demo = newUser({ code: "DEMO_PLAYER_001", googleId: "demo_system_user", email: "demo@replaychess.local", name: "Demo Player", onboarded: true, profilePictureUrl: null });
  bump("system_users", 2);
  const admins = [0, 1, 2].map(() => newUser({ role: "ADMIN", onboarded: true }));
  bump("admins", admins.length);
  while (users.length < nUsers) newUser({});
  const people = users.filter((u) => u !== bot && u !== demo);

  // Duplicates the old unique indexes allow.
  const dupA = people[10]!;
  const dupB = people[11]!;
  dupB.email = String(dupA.email).replace(/^./, (c) => c.toUpperCase());
  bump("email_case_duplicates");
  people[20]!.name = people[21]!.name ?? null;
  bump("same_display_name");

  // Subscriptions, trials, a scheduled cancellation, a grace state and ended ones. The provider view (the fixture) holds
  // every live one as the billing provider reports it; the ended ones are gone there (reconcile-billing: `ended`).
  type Sub = { u: Row; status: string; product: keyof typeof SYNTHETIC_PRODUCTS; periodDays: number; cancelAtEnd?: boolean; trial?: boolean; pastDue?: boolean; ended?: boolean; providerDiff?: "past_due" | "renewed" };
  const subs: Sub[] = [];
  const pool = people.slice(30);
  let pi = 0;
  const take = () => pool[pi++]!;
  for (let i = 0; i < 6; i++) subs.push({ u: take(), status: "active", product: "monthly", periodDays: int(r, 3, 28) });
  for (let i = 0; i < 2; i++) subs.push({ u: take(), status: "active", product: "yearly", periodDays: int(r, 40, 300) });
  for (let i = 0; i < 4; i++) subs.push({ u: take(), status: "active", product: "monthly", periodDays: int(r, 2, 27) });
  subs.push({ u: take(), status: "active", product: "monthly", periodDays: 6, trial: true });
  subs.push({ u: take(), status: "active", product: "monthly", periodDays: 2, trial: true });
  subs.push({ u: take(), status: "active", product: "monthly", periodDays: 9, cancelAtEnd: true });
  // A failed renewal one day ago: the 7-day grace outlasts the period, so access runs to the period end.
  subs.push({ u: take(), status: "past_due", product: "monthly", periodDays: 4, pastDue: true });
  subs.push({ u: take(), status: "expired", product: "monthly", periodDays: -20, ended: true });
  subs.push({ u: take(), status: "failed", product: "monthly", periodDays: -3, ended: true });
  subs.push({ u: take(), status: "expired", product: "monthly", periodDays: -30, trial: true, ended: true });
  // Two subscriptions the provider sees differently (a webhook the old site missed): reconcile must list and fix them.
  subs.push({ u: take(), status: "active", product: "monthly", periodDays: 3, providerDiff: "past_due" });
  subs.push({ u: take(), status: "active", product: "monthly", periodDays: -1, providerDiff: "renewed" });
  for (const s of subs) {
    const end = daysFrom(anchor, s.periodDays);
    const subId = `sub_synth_${randStr(r, 14, B62)}`;
    const updated = daysFrom(anchor, -int(r, 1, 20));
    oldCustomers.push({ id: Number(s.u.id), customer: `cus_synth_${randStr(r, 14, B62)}` });
    Object.assign(s.u, {
      subscriptionId: subId,
      subscriptionStatus: s.status,
      subscriptionProductId: SYNTHETIC_PRODUCTS[s.product],
      plan: "coaching",
      planInterval: s.product === "yearly" ? "year" : "month",
      currentPeriodEnd: end,
      cancelAtPeriodEnd: s.cancelAtEnd ?? false,
      subscriptionUpdatedAt: updated,
      ...(s.trial ? { trialStartedAt: daysFrom(end, -7), trialEndsAt: end } : {}),
    });
    bump(`subscription_${s.status}`);
    if (s.trial) bump("trials");
    if (s.ended) {
      bump("ended_at_provider");
      continue;
    }
    const providerEnd = s.providerDiff === "renewed" ? daysFrom(end, 30) : end;
    const periodStart = s.trial && s.providerDiff === undefined ? daysFrom(end, -7) : daysFrom(providerEnd, s.product === "yearly" ? -365 : -30);
    const pastDueAt = s.pastDue ? daysFrom(anchor, -1) : s.providerDiff === "past_due" ? daysFrom(anchor, -0.5) : null;
    provider.push({
      subscriptionId: subId,
      customerRef: String(s.u.referenceId),
      email: String(s.u.email),
      name: s.u.name === null ? null : String(s.u.name),
      product: s.product,
      state: pastDueAt ? "past_due" : s.trial ? "trialing" : "active",
      currentPeriodStart: iso(periodStart),
      currentPeriodEnd: iso(providerEnd),
      cancelAtPeriodEnd: s.providerDiff === "renewed" ? true : (s.cancelAtEnd ?? false),
      pastDueAt: pastDueAt ? iso(pastDueAt) : null,
    });
    if (s.providerDiff) bump("provider_differences");
  }
  for (let i = 0; i < 3; i++) oldCustomers.push({ id: Number(take().id), customer: `cus_synth_${randStr(r, 14, B62)}` });
  bump("customer_without_subscription", 3);

  // ── legends, positions, openings ──
  const legends: Row[] = [];
  let lid = 1;
  for (let i = 0; i < nLegends; i++) {
    if (i === 17 || i === 33) lid++; // two deleted legends
    const name = LEGEND_NAMES[i % LEGEND_NAMES.length]!;
    const born = int(r, 1830, 2006);
    legends.push({
      id: lid++,
      referenceId: cuidLike(r),
      name,
      era: born < 1900 ? "Romantic" : born < 1950 ? "Classical" : born < 1985 ? "Modern" : "Contemporary",
      profilePhotoUrl: r() < 0.8 ? `https://media.test.invalid/legends/${randStr(r, 10, B36)}.webp` : null,
      peakRating: born < 1900 ? null : int(r, 2550, 2882),
      nationality: r() < 0.9 ? pick(r, ["India", "Russia", "USA", "Cuba", "Norway", "Latvia", "Hungary", "China", "Georgia", "Germany", "Netherlands", "Armenia"]) : null,
      shortDescription: `${name} — a synthetic catalogue entry for the launch rehearsal.`,
      playingStyle: r() < 0.7 ? pick(r, ["attacking", "positional", "universal", "endgame technician", "defensive"]) : null,
      birthYear: born,
      deathYear: born < 1940 && r() < 0.9 ? born + int(r, 40, 85) : null,
      achievements: r() < 0.75 ? [`World-class results (${born + 30})`, "Synthetic achievement"] : null,
      famousGames: r() < 0.6 ? [{ title: "Synthetic famous game", year: born + 25 }] : null,
      isActive: i !== 50,
      createdAt: daysFrom(anchor, -int(r, 250, 330)),
      updatedAt: daysFrom(anchor, -int(r, 1, 200)),
      isVisible: r() < 0.85,
    });
  }
  bump("legends_inactive", 1);

  const games = src.games;
  const positions: Row[] = [];
  const usedFens = new Set<string>();
  let posId = 1;
  const positionSources: Array<{ posId: number; game: SourceGame; ply: number }> = [];
  for (let gi = 0; positions.length < nPositions && gi < games.length * 4; gi++) {
    const g = games[gi % games.length]!;
    if (g.startFen !== STANDARD_FEN || g.moves.length < 30) continue;
    const ply = 12 + ((gi * 7) % Math.max(1, Math.min(30, g.moves.length - 14)));
    const chess = new Chess();
    for (const m of g.moves.slice(0, ply)) chess.move(m);
    const fen = chess.fen();
    if (usedFens.has(fen)) continue;
    usedFens.add(fen);
    if (r() < 0.07) posId++; // a deleted position
    const white = pick(r, legends);
    const black = pick(r, legends.filter((l) => l !== white));
    const explained = r() < 0.45;
    positions.push({
      id: posId,
      referenceId: cuidLike(r),
      fen,
      sideToMove: fen.split(" ")[1] === "b" ? "black" : "white",
      pgn: r() < 0.7 ? g.moves.slice(0, ply).map((m) => m.san).join(" ") : null,
      moveNumber: Math.floor(ply / 2) + 1,
      whitePlayerName: r() < 0.9 ? String(white.name) : null,
      blackPlayerName: r() < 0.9 ? String(black.name) : null,
      whitePlayerMetadata: r() < 0.3 ? { rating: int(r, 2400, 2800) } : null,
      blackPlayerMetadata: null,
      tournamentName: r() < 0.5 ? `Synthetic Invitational ${int(r, 1900, 2020)}` : null,
      eventDate: r() < 0.4 ? new Date(Date.UTC(int(r, 1900, 2020), int(r, 0, 11), int(r, 1, 28))) : null,
      gameMetadata: r() < 0.3 ? { round: int(r, 1, 13) } : null,
      positionType: pick(r, ["middlegame", "opening", "endgame", null]),
      positionContext: r() < 0.3 ? { theme: pick(r, ["attack", "defence", "endgame"]) } : null,
      sourceType: r() < 0.8 ? "manual" : "pgn",
      sourceMetadata: null,
      timesPlayed: int(r, 0, 40),
      popularityScore: r() < 0.5 ? Math.round(r() * 1000) / 10 : null,
      featured: r() < 0.1,
      isActive: r() < 0.95,
      createdAt: daysFrom(anchor, -int(r, 200, 320)),
      updatedAt: daysFrom(anchor, -int(r, 1, 199)),
      blackPlayerId: r() < 0.9 ? Number(black.id) : null,
      whitePlayerId: r() < 0.9 ? Number(white.id) : null,
      explanation: explained ? { v: 1, summary: "Synthetic explanation of the key idea.", moves: [{ ply: 1, text: "Synthetic line." }] } : null,
      explanationAudioUrl: explained && r() < 0.5 ? `https://media.test.invalid/audio/${randStr(r, 12, B36)}.mp3` : null,
    });
    positionSources.push({ posId, game: g, ply });
    posId++;
  }
  const deletedPositionIds = [posId + 3, posId + 7]; // positions deleted after games used them (no FK at 17)

  const openings: Row[] = [];
  let oid = 1;
  for (const o of src.openings) {
    openings.push({
      id: oid++,
      referenceId: cuidLike(r),
      eco: o.eco,
      name: o.name,
      pgn: o.pgn,
      fen: o.fen,
      sideToMove: o.sideToMove,
      moveCount: o.moveCount,
      isActive: true,
      createdAt: daysFrom(anchor, -300),
      updatedAt: daysFrom(anchor, -300),
      explanation: null,
      explanationAudioUrl: null,
    });
  }
  for (let i = 0; i < 60 && openings.length > 0; i++) {
    const o = openings[int(r, 0, openings.length - 1)]!;
    o.explanation = { v: 1, summary: "Synthetic opening explanation.", plans: ["Develop", "Castle"] };
    if (r() < 0.35) o.explanationAudioUrl = `https://media.test.invalid/openings/${randStr(r, 12, B36)}.mp3`;
  }
  // Openings whose moves are a prefix of a real game (opening-mode games start after them).
  const openingByPrefix = new Map<string, Row>();
  src.openings.forEach((o, i) => openingByPrefix.set(o.sans.join(" "), openings[i]!));

  // ── tournaments ──
  const tournaments: Row[] = [];
  const participants: Row[] = [];
  let tpid = 1;
  for (let i = 0; i < nTournaments; i++) {
    const mode = pick(r, ["OPENING", "LEGEND", "ENDGAME", "FREE"] as const);
    const status = i < 13 ? "COMPLETED" : i < 15 ? "CANCELLED" : i < 17 ? "LOBBY" : "ACTIVE";
    const start = daysFrom(anchor, status === "LOBBY" ? int(r, 1, 10) : -int(r, 5, 260));
    const t: Row = {
      id: i + 1,
      referenceId: cuidLike(r),
      name: `Synthetic ${mode.toLowerCase()} cup ${i + 1}`,
      description: r() < 0.6 ? "A rehearsal tournament." : "",
      mode,
      status,
      maxParticipants: r() < 0.5 ? int(r, 8, 32) : null,
      initialTimeSeconds: pick(r, [180, 300, 600]),
      incrementSeconds: pick(r, [0, 2, 3, 5]),
      durationMinutes: pick(r, [30, 45, 60]),
      openingId: mode === "OPENING" ? Number(pick(r, openings).id) : null,
      legendId: mode === "LEGEND" ? Number(pick(r, legends).id) : null,
      chessPositionId: mode === "ENDGAME" && positions.length > 0 ? Number(pick(r, positions).id) : null,
      createdByUserId: Number(pick(r, admins).id),
      scheduledStartAt: start,
      startedAt: status === "COMPLETED" || status === "ACTIVE" ? start : null,
      endsAt: status === "COMPLETED" || status === "ACTIVE" ? new Date(start.getTime() + 3_600_000) : null,
      completedAt: status === "COMPLETED" ? new Date(start.getTime() + 3_600_000) : null,
      createdAt: daysFrom(start, -3),
      updatedAt: status === "COMPLETED" ? new Date(start.getTime() + 3_600_000) : daysFrom(start, -1),
    };
    tournaments.push(t);
    const n = status === "LOBBY" ? int(r, 0, 4) : int(r, 4, 12);
    const field = [...people].sort(() => r() - 0.5).slice(0, n);
    for (const u of field) {
      const gp = status === "COMPLETED" || status === "ACTIVE" ? int(r, 1, 6) : 0;
      const w = int(r, 0, gp);
      const d = int(r, 0, gp - w);
      participants.push({
        id: tpid++,
        referenceId: cuidLike(r),
        tournamentId: Number(t.id),
        userId: Number(u.id),
        points: (w + d * 0.5).toFixed(1),
        wins: w,
        losses: gp - w - d,
        draws: d,
        gamesPlayed: gp,
        isSearching: status === "ACTIVE" && r() < 0.3,
        searchingSince: null,
        joinedAt: daysFrom(t.scheduledStartAt as Date, -1),
        updatedAt: t.updatedAt ?? null,
      });
    }
  }

  // ── games ──
  const gameRows: Row[] = [];
  let gid = 1;
  const humans = people.filter((u) => u.role === "USER");
  const completedTarget = Math.round(nGames * 0.862);
  const liveTarget = { IN_PROGRESS: 12, WAITING_FOR_OPPONENT: 15, CANCELLED: 12, EXPIRED: nGames - completedTarget - 39 };
  const standardGames = games.filter((g) => g.startFen === STANDARD_FEN);
  const byShape = {
    mate: standardGames.filter((g) => g.method === "checkmate"),
    threefold: games.filter((g) => g.source.startsWith("threefold")),
    fifty: games.filter((g) => g.source.startsWith("fifty-move")),
  };
  const trace = () => (r() < 0.3 ? { traceContext: { sentryTrace: `${randStr(r, 32, "0123456789abcdef")}-${randStr(r, 16, "0123456789abcdef")}-1`, baggage: "sentry-environment=production" } } : {});
  const entryOf = (m: SourceMove, fmt: number): unknown => (fmt === 0 ? { from: m.from, to: m.to, san: m.san, ...(m.promotion ? { promotion: m.promotion } : {}) } : fmt === 1 ? m.san : `${m.from}${m.to}${m.promotion ?? ""}`);
  const formatOf = () => (r() < 0.7 ? 0 : r() < 0.66 ? 1 : 2);
  const ts = (base: Date, mins: number) => new Date(base.getTime() + mins * 60_000);

  const resultFor = (res: string, method: string | null, creatorWhite: boolean): { result: string | null; creatorWon: boolean | null } => {
    if (res === "1/2-1/2") return { result: "DRAW", creatorWon: null };
    if (res !== "1-0" && res !== "0-1") return { result: null, creatorWon: null };
    const whiteWon = res === "1-0";
    const creatorWon = whiteWon === creatorWhite;
    if (method === "timeout") return { result: creatorWon ? "OPPONENT_TIMEOUT" : "CREATOR_TIMEOUT", creatorWon };
    return { result: creatorWon ? "CREATOR_WON" : "OPPONENT_WON", creatorWon };
  };

  type Plan = { kind: "bot" | "friend" | "quick" | "tournament" | "position" | "opening"; anomaly?: string };
  const plans: Plan[] = [];
  const anomalies = ["missing_mate", "missing_mate", "missing_mate", "missing_mate", "threefold_as_agreement", "fifty_as_agreement", "colour_unknown", "colour_unknown", "colour_unknown", "colour_unknown", "colour_unknown", "illegal_entry", "illegal_entry", "illegal_entry", "junk_entry", "empty_history", "empty_history", "null_game_data"];
  for (const a of anomalies) plans.push({ kind: a === "colour_unknown" ? "friend" : pick(r, ["bot", "quick", "friend"] as const), anomaly: a });
  const mix: Plan["kind"][] = [];
  for (let i = 0; i < 112; i++) mix.push("bot");
  for (let i = 0; i < 62; i++) mix.push("friend");
  for (let i = 0; i < 52; i++) mix.push("quick");
  for (let i = 0; i < 40; i++) mix.push("tournament");
  for (let i = 0; i < 26; i++) mix.push("position");
  for (let i = 0; i < 20; i++) mix.push("opening");
  while (plans.length < completedTarget) plans.push({ kind: mix[(plans.length * 7) % mix.length]! });
  plans.length = completedTarget;

  let srcIdx = 0;
  const nextSource = () => standardGames[srcIdx++ % standardGames.length]!;
  const completedTournaments = tournaments.filter((t) => t.status === "COMPLETED" || t.status === "ACTIVE");

  for (const plan of plans) {
    if (r() < 0.06) gid += int(r, 1, 2); // deleted games
    const created = daysFrom(anchor, -int(r, 2, 400));
    let g = nextSource();
    let startFen = STANDARD_FEN;
    let moves = g.moves;
    let chessPositionId: number | null = null;
    let openingId: number | null = null;
    let tournamentId: number | null = null;
    let creator = pick(r, humans);
    let opponent: Row | null = pick(r, humans.filter((u) => u !== creator));
    let method: string | null = g.method;
    let finalFen = g.finalFen;
    let res = g.result;
    const gd: Record<string, unknown> = {};
    const fmt = formatOf();
    let historyOverride: unknown[] | null = null;
    let colourKnown = true;
    let creatorWhite = true;

    if (plan.kind === "bot") {
      opponent = bot;
      creatorWhite = r() < 0.6;
      Object.assign(gd, { gameMode: r() < 0.5 ? "ai" : "AI", difficulty: pick(r, ["easy", "medium", "hard", "expert"]), playerColor: creatorWhite ? "white" : "black", botReferenceId: String(bot.referenceId), botName: "Chess Bot", playerReferenceId: String(creator.referenceId) });
      if (r() < 0.04) creator = demo; // the demo account played the bot on the landing page
    } else if (plan.kind === "friend") {
      creatorWhite = r() < 0.5;
      Object.assign(gd, { gameMode: "friend", creatorColor: creatorWhite ? "white" : "black" });
    } else if (plan.kind === "quick") {
      Object.assign(gd, { gameMode: "quick" });
    } else if (plan.kind === "tournament" && completedTournaments.length > 0) {
      const t = pick(r, completedTournaments);
      tournamentId = Number(t.id);
      const ps = participants.filter((p) => p.tournamentId === t.id);
      if (ps.length >= 2) {
        creator = users.find((u) => u.id === ps[0]!.userId)!;
        opponent = users.find((u) => u.id === ps[1 + int(r, 0, ps.length - 2)]!.userId)!;
      }
      Object.assign(gd, { gameMode: "tournament" });
    } else if (plan.kind === "position" && positionSources.length > 0) {
      const ps = pick(r, positionSources);
      g = ps.game;
      const chess = new Chess();
      for (const m of g.moves.slice(0, ps.ply)) chess.move(m);
      startFen = chess.fen();
      moves = g.moves.slice(ps.ply);
      chessPositionId = ps.posId;
      creatorWhite = startFen.split(" ")[1] === "w";
      Object.assign(gd, { gameMode: "legend", creatorColor: creatorWhite ? "white" : "black", positionInfo: { whitePlayerName: "Synthetic White", blackPlayerName: "Synthetic Black", tournamentName: null } });
      method = g.method;
      finalFen = g.finalFen;
      res = g.result;
    } else if (plan.kind === "opening") {
      // The longest catalogue opening that is a prefix of a real game; the game starts after it.
      for (let tries = 0; tries < standardGames.length && openingId === null; tries++) {
        const cand = nextSource();
        const sans = cand.moves.map((m) => m.san);
        for (let k = Math.min(sans.length - 10, 16); k >= 2 && openingId === null; k--) {
          const o = openingByPrefix.get(sans.slice(0, k).join(" "));
          if (o) {
            g = cand;
            openingId = Number(o.id);
            startFen = String(o.fen);
            moves = cand.moves.slice(k);
          }
        }
      }
      Object.assign(gd, { gameMode: "friend", creatorColor: "white" });
      creatorWhite = true;
      method = g.method;
      finalFen = g.finalFen;
      res = g.result;
    }

    // §12.4 anomaly shapes.
    switch (plan.anomaly) {
      case "missing_mate": {
        g = byShape.mate[(shapes.missing_mate ?? 0) % Math.max(1, byShape.mate.length)] ?? g;
        startFen = STANDARD_FEN;
        moves = g.moves.slice(0, -1); // DB-03: the mating move was not stored
        method = "checkmate";
        finalFen = g.finalFen;
        res = g.result;
        bump("missing_mate");
        break;
      }
      case "threefold_as_agreement":
      case "fifty_as_agreement": {
        const s = (plan.anomaly === "threefold_as_agreement" ? byShape.threefold : byShape.fifty)[0];
        if (s) {
          g = s;
          startFen = s.startFen;
          moves = s.moves;
          method = "draw_agreement";
          finalFen = s.finalFen;
          res = "1/2-1/2";
          creatorWhite = true;
          Object.assign(gd, gd.playerColor ? { playerColor: "white" } : { creatorColor: "white" });
        }
        bump(plan.anomaly);
        break;
      }
      case "colour_unknown":
        delete gd.creatorColor;
        colourKnown = false;
        bump("colour_unknown");
        break;
      case "illegal_entry": {
        const cut = Math.min(moves.length - 1, 10 + int(r, 0, 10));
        historyOverride = [...moves.slice(0, cut).map((m) => entryOf(m, fmt)), { from: "e1", to: "e8", san: "Ke8" }, ...moves.slice(cut).map((m) => entryOf(m, fmt))];
        bump("illegal_entry");
        break;
      }
      case "junk_entry":
        historyOverride = [...moves.slice(0, 6).map((m) => entryOf(m, fmt)), "zz", ...moves.slice(6).map((m) => entryOf(m, fmt))];
        bump("junk_entry");
        break;
      case "empty_history":
        moves = [];
        method = "resignation";
        bump("empty_history");
        break;
      case "null_game_data":
        bump("null_game_data");
        break;
      default:
        break;
    }

    const history = historyOverride ?? moves.map((m) => entryOf(m, fmt));
    const tc = g.timeControl ?? { initial: pick(r, [180, 300, 600, 900]), increment: pick(r, [0, 2, 3, 5]) };
    const started = ts(created, int(r, 1, 30));
    const done = ts(started, Math.max(1, Math.round(history.length * 0.35)));
    const { result, creatorWon } = resultFor(res, method, colourKnown ? creatorWhite : true);
    const winner = creatorWon === null ? null : creatorWon ? creator : opponent;
    const gameData = plan.anomaly === "null_game_data" ? null : { ...gd, fen: finalFen, method, moveHistory: history, ...trace() };
    gameRows.push({
      id: gid++,
      referenceId: cuidLike(r),
      creatorId: Number(creator.id),
      opponentId: opponent ? Number(opponent.id) : null,
      status: "COMPLETED",
      result,
      winnerId: winner ? Number(winner.id) : null,
      initialTimeSeconds: tc.initial,
      incrementSeconds: tc.increment,
      creatorTimeRemaining: int(r, 0, tc.initial * 1000),
      opponentTimeRemaining: int(r, 0, tc.initial * 1000),
      lastMoveAt: done,
      gameData,
      expiresAt: ts(created, 60 * 24),
      startedAt: started,
      completedAt: done,
      createdAt: created,
      updatedAt: done,
      chessPositionId,
      startingFen: startFen,
      tournamentId,
      openingId,
    });
    bump(`mode_${plan.kind}`);
    if (history.some((h) => typeof h === "string" && /^[a-h][1-8][a-h][1-8]/.test(h))) bump("uci_string_histories");
    else if (history.some((h) => typeof h === "string")) bump("san_string_histories");
  }

  // Two finished games pointing at positions deleted later (no FK on games.chessPositionId at migration 17).
  const posGames = gameRows.filter((g) => g.chessPositionId !== null).slice(0, 2);
  posGames.forEach((g, i) => (g.chessPositionId = deletedPositionIds[i]!));
  bump("orphan_chess_position_ids", posGames.length);

  // Live, waiting, cancelled, expired games (stale at the old site's shutdown).
  for (const [status, n] of Object.entries(liveTarget)) {
    for (let i = 0; i < n; i++) {
      const created = daysFrom(anchor, -int(r, 1, 120));
      const creator = pick(r, humans);
      const g = nextSource();
      const plies = status === "IN_PROGRESS" ? int(r, 4, 30) : 0;
      const opp = status === "WAITING_FOR_OPPONENT" || status === "EXPIRED" ? null : pick(r, humans.filter((u) => u !== creator));
      gameRows.push({
        id: gid++,
        referenceId: cuidLike(r),
        creatorId: Number(creator.id),
        opponentId: opp ? Number(opp.id) : null,
        status,
        result: null,
        winnerId: null,
        initialTimeSeconds: 300,
        incrementSeconds: 3,
        creatorTimeRemaining: 300_000,
        opponentTimeRemaining: 300_000,
        lastMoveAt: plies > 0 ? ts(created, plies) : null,
        gameData: status === "WAITING_FOR_OPPONENT" && r() < 0.5 ? null : { gameMode: pick(r, ["friend", "quick"]), creatorColor: "white", fen: STANDARD_FEN, moveHistory: g.moves.slice(0, plies).map((m) => entryOf(m, 0)) },
        expiresAt: ts(created, 60 * 24),
        startedAt: plies > 0 ? created : null,
        completedAt: null,
        createdAt: created,
        updatedAt: ts(created, plies + 1),
        chessPositionId: null,
        startingFen: STANDARD_FEN,
        tournamentId: null,
        openingId: null,
      });
      bump(`status_${status}`);
    }
  }

  // ── user_stats from the completed games, Chess.com profiles, the matchmaking queue ──
  const stats = new Map<number, { p: number; w: number; l: number; d: number; last: Date | null }>();
  for (const g of gameRows) {
    if (g.status !== "COMPLETED") continue;
    for (const uid of [g.creatorId, g.opponentId]) {
      if (uid === null || uid === bot.id) continue;
      const s = stats.get(Number(uid)) ?? { p: 0, w: 0, l: 0, d: 0, last: null };
      s.p++;
      if (g.result === "DRAW") s.d++;
      else if (g.winnerId === uid) s.w++;
      else if (g.winnerId !== null) s.l++;
      s.last = g.completedAt as Date;
      stats.set(Number(uid), s);
    }
  }
  const user_stats: Row[] = [];
  let sid = 1;
  for (const u of users) {
    const s = stats.get(Number(u.id));
    if (!s && r() < 0.6) continue; // users who never finished a game: some have a zero row, most none
    user_stats.push({
      id: sid++,
      referenceId: cuidLike(r),
      userId: Number(u.id),
      totalGamesPlayed: s?.p ?? 0,
      gamesWon: s?.w ?? 0,
      gamesLost: s?.l ?? 0,
      gamesDrawn: s?.d ?? 0,
      currentWinStreak: s ? int(r, 0, 3) : 0,
      longestWinStreak: s ? int(r, 0, 6) : 0,
      averageGameDuration: s ? int(r, 120, 1800) : null,
      lastPlayedAt: s?.last ?? null,
      updatedAt: s?.last ?? (u.createdAt as Date),
    });
  }

  const profiles: Row[] = [];
  const handles = new Set<string>();
  people.slice(0, 31).forEach((u, i) => {
    let handle = `${pick(r, HANDLE_WORDS)}_${pick(r, HANDLE_WORDS)}${int(r, 1, 999)}`;
    if (i === 3) handle = "bad handle!"; // an invalid handle (B5 skips it with a reason)
    while (handles.has(handle.toLowerCase()) && i !== 5) handle = `${pick(r, HANDLE_WORDS)}${int(r, 1000, 9999)}`;
    if (i === 5) handle = String(profiles[4]!.chessComHandle).toUpperCase(); // differs only in case from another user's
    handles.add(handle.toLowerCase());
    const rated = r() < 0.85;
    const pool = () => (rated && r() < 0.8 ? int(r, 400, 2400) : null);
    profiles.push({
      id: i + 1,
      referenceId: cuidLike(r),
      userId: Number(u.id),
      chessComHandle: handle,
      rapidRating: pool(), rapidBestRating: pool(), rapidWins: rated ? int(r, 0, 900) : null, rapidLosses: rated ? int(r, 0, 900) : null, rapidDraws: rated ? int(r, 0, 90) : null,
      blitzRating: pool(), blitzBestRating: pool(), blitzWins: rated ? int(r, 0, 900) : null, blitzLosses: rated ? int(r, 0, 900) : null, blitzDraws: rated ? int(r, 0, 90) : null,
      bulletRating: pool(), bulletBestRating: null, bulletWins: null, bulletLosses: null, bulletDraws: null,
      dailyRating: r() < 0.2 ? int(r, 800, 1900) : null, dailyBestRating: null, dailyWins: null, dailyLosses: null, dailyDraws: null,
      lastSyncedAt: daysFrom(anchor, -int(r, 1, 90)),
      createdAt: daysFrom(anchor, -int(r, 91, 300)),
      updatedAt: daysFrom(anchor, -int(r, 1, 90)),
      avatar: r() < 0.6 ? `https://images.chesscomfiles.com/synthetic/${randStr(r, 12, B36)}.png` : null,
      country: r() < 0.8 ? `https://api.chess.com/pub/country/${pick(r, ["IN", "US", "NO", "DE", "BR", "JP"])}` : null,
      displayName: r() < 0.4 ? String(u.name) : null,
      followers: r() < 0.7 ? int(r, 0, 300) : null,
      isStreamer: r() < 0.03,
      joined: r() < 0.9 ? daysFrom(anchor, -int(r, 400, 3000)) : null,
      status: r() < 0.9 ? "basic" : "premium",
      title: i === 7 ? "FM" : null,
    });
  });
  bump("chesscom_invalid_handle");
  bump("chesscom_case_duplicate_handle");

  const mm: Row[] = [];
  for (let i = 0; i < 6; i++) {
    const created = daysFrom(anchor, -int(r, 0, 3));
    mm.push({
      id: i + 1,
      referenceId: cuidLike(r),
      userId: Number(pick(r, humans).id),
      rating: r() < 0.7 ? int(r, 600, 1800) : null,
      timeControlType: pick(r, ["blitz", "rapid"]),
      legendReferenceId: i === 1 ? String(legends[3]!.referenceId) : null,
      openingReferenceId: i === 2 ? String(openings[5]!.referenceId) : i === 4 ? cuidLike(r) : null, // i=4: orphan
      timeControlSeconds: 300,
      incrementSeconds: 3,
      status: i < 2 ? "SEARCHING" : "EXPIRED",
      createdAt: created,
      expiresAt: ts(created, 5),
      matchedAt: null,
      matchedGameRef: null,
    });
  }
  bump("matchmaking_orphan_ref");

  const lastSeenAt = users.filter(() => r() < 0.6).map((u) => ({ id: Number(u.id), at: daysFrom(anchor, -int(r, 0, 60)) }));
  const maxId = (xs: Row[]) => xs.reduce((m, x) => Math.max(m, Number(x.id)), 0);
  const sequences: Record<string, number> = {
    users: maxId(users) + 2,
    user_stats: maxId(user_stats),
    chess_com_profiles: maxId(profiles) + 1,
    legends: maxId(legends),
    chess_positions: Math.max(maxId(positions), ...deletedPositionIds),
    openings: maxId(openings),
    tournaments: maxId(tournaments),
    tournament_participants: maxId(participants),
    games: maxId(gameRows) + 1,
    matchmaking_queue: maxId(mm) + 40,
  };

  return {
    users,
    user_stats,
    chess_com_profiles: profiles,
    legends,
    chess_positions: positions,
    openings,
    tournaments,
    tournament_participants: participants,
    games: gameRows,
    matchmaking_queue: mm,
    lastSeenAt,
    sequences,
    shapes,
    provider,
    oldCustomers,
  };
}

/** FK order of the inserts. */
export const INSERT_ORDER = [
  "users",
  "user_stats",
  "chess_com_profiles",
  "legends",
  "chess_positions",
  "openings",
  "tournaments",
  "tournament_participants",
  "games",
  "matchmaking_queue",
] as const satisfies readonly (keyof Dataset)[];

/** Counts per table (what the probe and verify-counts will see). */
export function datasetCounts(ds: Dataset): Record<string, number> {
  return Object.fromEntries(INSERT_ORDER.map((t) => [t, (ds[t] as Row[]).length]));
}

/** A stable digest of the dataset (determinism test; no row value leaves this function). */
export function datasetDigest(ds: Dataset): string {
  const h = createHash("sha256");
  for (const t of INSERT_ORDER) h.update(`${t}:${JSON.stringify(ds[t])}`);
  return h.digest("hex");
}

/** The drift a `db push` left (plan §8.4): one column and its index that no migration created. */
export const DRIFT_SQL = [
  `ALTER TABLE "users" ADD COLUMN "lastSeenAt" TIMESTAMP(3)`,
  `CREATE INDEX "users_lastSeenAt_idx" ON "users"("lastSeenAt")`,
];

// ── writing ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A cell as the text Postgres casts back to the column type (dates as ISO without zone, JSON as text). */
export function cellText(v: Cell): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().replace("T", " ").replace("Z", "");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

type RawDb = ReturnType<typeof openDb>;

/** Inserts rows with one `unnest` statement per 1,000 rows, every column cast from text to its catalogue type. */
export async function insertRows(db: RawDb, table: string, data: Row[]): Promise<number> {
  if (data.length === 0) return 0;
  const cols = await tableColumns(db, table);
  const typeOf = new Map(cols.map((c) => [c.name, c.type]));
  const names = Object.keys(data[0]!);
  for (const n of names) if (!typeOf.has(n)) throw new Error(`synthetic-old-db: ${table}.${n} is not a column at migration 17`);
  let written = 0;
  for (let i = 0; i < data.length; i += 1000) {
    const part = data.slice(i, i + 1000);
    const arrays = names.map((n) => part.map((row) => cellText(row[n] ?? null)));
    const sel = names.map((n, k) => `u.c${k}::${typeOf.get(n)}`).join(", ");
    const params = names.map((_, k) => `$${k + 1}::text[]`).join(", ");
    const alias = names.map((_, k) => `c${k}`).join(", ");
    written += await db.$executeRawUnsafe(`INSERT INTO ${ident(table)} (${names.map(ident).join(", ")}) SELECT ${sel} FROM unnest(${params}) AS u(${alias})`, ...arrays);
  }
  return written;
}

export interface ApplyResult {
  counts: Record<string, number>;
  shapes: Record<string, number>;
  migrations: number;
  ms: number;
}

/** Builds the database (see the header). The target must be loopback and empty. */
export async function buildOldDatabase(
  opts: GenOptions & { targetEnv?: string; providerFixture?: string; log?: (s: string) => void; env?: Record<string, string | undefined> },
): Promise<ApplyResult> {
  const log = opts.log ?? ((s: string) => console.log(s));
  const t0 = Date.now();
  const target = resolveTarget("old", { envName: opts.targetEnv, loopbackOnly: true, env: opts.env, argv: [] });
  log(`target   ${target.label} (loopback; synthetic data never leaves this machine)`);
  const db = openDb(target);
  try {
    const existing = await publicTables(db);
    if (existing.length > 0) throw new LaunchGuardError(`refusing: ${target.label} is not empty (${existing.length} table(s)); create it with db.sh shadow <name>`);
    log(migrateDeploy(target, "baseline"));
    const applied = (await appliedMigrations(db)) ?? [];
    if (applied.join(",") !== [...BASELINE_MIGRATIONS].join(",")) throw new Error(`synthetic-old-db: expected exactly the 17 baseline migrations, found ${applied.length}`);
    const ds = buildDataset(opts, { openings: loadOpenings(), games: loadSourceGames() });
    for (const t of INSERT_ORDER) {
      const n = await insertRows(db, t, ds[t] as Row[]);
      log(`  ${t.padEnd(24)} ${n}`);
    }
    for (const sql of DRIFT_SQL) await db.$executeRawUnsafe(sql);
    await db.$executeRawUnsafe(
      `UPDATE users u SET "lastSeenAt" = v.at::timestamp FROM unnest($1::bigint[], $2::text[]) AS v(id, at) WHERE u.id = v.id`,
      ds.lastSeenAt.map((x) => x.id),
      ds.lastSeenAt.map((x) => cellText(x.at)),
    );
    log(`  drift: users."lastSeenAt" + users_lastSeenAt_idx (${ds.lastSeenAt.length} values)`);
    // "dodoCustomerId": the old database's provider customer column (pre-move schema); the new site maps it to nothing.
    await db.$executeRawUnsafe(
      `UPDATE users u SET "dodoCustomerId" = v.c FROM unnest($1::bigint[], $2::text[]) AS v(id, c) WHERE u.id = v.id`,
      ds.oldCustomers.map((x) => x.id),
      ds.oldCustomers.map((x) => x.customer),
    );
    log(`  old provider customer ids: ${ds.oldCustomers.length}`);
    for (const [t, v] of Object.entries(ds.sequences)) {
      await rows(db, `SELECT setval(pg_get_serial_sequence($1, 'id'), $2::bigint, true)`, `"${t}"`, v);
    }
    await db.$executeRawUnsafe(`ANALYZE`);
    if (opts.providerFixture) {
      writeFileSync(assertOutsideRepo(opts.providerFixture), `${JSON.stringify({ subscriptions: ds.provider }, null, 2)}\n`, { mode: 0o600 });
      log(`  provider fixture: ${ds.provider.length} subscription(s) → ${path.basename(opts.providerFixture)}`);
    }
    return { counts: datasetCounts(ds), shapes: ds.shapes, migrations: applied.length, ms: Date.now() - t0 };
  } finally {
    await db.$disconnect();
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export function parseArgs(argv: readonly string[], today: Date = new Date()): GenOptions & { apply: boolean; targetEnv?: string; providerFixture?: string } {
  const out: GenOptions & { apply: boolean; targetEnv?: string; providerFixture?: string } = {
    seed: 13,
    anchor: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())),
    apply: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--apply") out.apply = true;
    else if (a === "--dry-run") out.apply = false;
    else if (a === "--seed") out.seed = Number.parseInt(val(), 10);
    else if (a === "--anchor") {
      const v = val();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("--anchor must be yyyy-mm-dd");
      out.anchor = new Date(`${v}T00:00:00.000Z`);
    } else if (a === "--target-env") out.targetEnv = val();
    else if (a === "--provider-fixture") out.providerFixture = val();
    else throw new Error(`unknown argument ${a}`);
  }
  if (!Number.isInteger(out.seed)) throw new Error("--seed must be an integer");
  return out;
}

async function main(argv: readonly string[]): Promise<number> {
  const opts = parseArgs(argv);
  if (!opts.apply) {
    const target = resolveTarget("old", { envName: opts.targetEnv, loopbackOnly: true });
    const ds = buildDataset(opts, { openings: loadOpenings(), games: loadSourceGames() });
    console.log(`target   ${target.label} (loopback)`);
    console.log(`mode     dry run (pass --apply to build)  seed ${opts.seed}  anchor ${opts.anchor.toISOString().slice(0, 10)}`);
    console.log(`plan     prisma migrate deploy of the ${BASELINE_MIGRATIONS.length} baseline folders, then:`);
    for (const [t, n] of Object.entries(datasetCounts(ds))) console.log(`  ${t.padEnd(24)} ${n}`);
    console.log(`shapes   ${Object.entries(ds.shapes).map(([k, v]) => `${k}=${v}`).join(" ")}`);
    return 0;
  }
  const r = await buildOldDatabase({ ...opts, log: (s) => console.log(s) });
  console.log(`built    ${r.migrations} migrations + rows in ${r.ms} ms; shapes ${Object.entries(r.shapes).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`synthetic-old-db failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(1);
    },
  );
}
