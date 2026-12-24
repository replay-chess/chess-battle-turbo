// `rig seed`: data for one user, made through the public API (the games are real CC0 Lichess games from
// packages/chess-fixtures) or the repo's own dev helpers. Shared letters only gain data.
import { execFile } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { call, data, errorCode } from "./api";
import { Session } from "./clerk";
import { DEPS_ROOT, DEV_DB_HOST, env, log, print, RigError, SITE, sleep } from "./env";
import { readLock, takeLock } from "./locks";
import { Chess, playUci } from "./moves";
import { emailOf, MEMBERS } from "./users";

type Source = { k: string; tc: string; c: "w" | "b"; oppElo: number; res: string; term: string; uci: string; clk: number[] | string };

let sources: Source[] | null = null;
function sourceGames(): Source[] {
  if (sources) return sources;
  const file = path.join(DEPS_ROOT, "packages/chess-fixtures/weakness/persona-games.json");
  const cells = (JSON.parse(readFileSync(file, "utf8")) as { cells: Record<string, Source[]> }).cells;
  // Endings the server accepts for a bot game: mate on the board, or the member resigns.
  return (sources = Object.values(cells).flat().filter((g) => {
    if (g.term !== "Normal" || g.res === "1/2-1/2") return false;
    const n = g.uci.trim().split(" ").length;
    if (n < 30 || n > 110) return false;
    const lost = (g.res === "1-0") !== (g.c === "w");
    if (lost) return true;
    const board = new Chess();
    for (const uci of g.uci.trim().split(" ")) playUci(board, uci);
    return board.isCheckmate();
  }));
}

/** Plays one finished bot game through POST /api/games and …/complete. Returns its ref. */
async function botGame(s: Session, pick: (g: Source) => boolean): Promise<string> {
  const pool = sourceGames().filter(pick);
  const g = pool[randomInt(pool.length)]!;
  const moves = g.uci.trim().split(" ");
  const [initial, increment] = g.tc.split("+").map(Number) as [number, number];
  const botElo = Math.min(2200, Math.max(400, Math.round(g.oppElo / 100) * 100));
  const { game } = await data(s, "POST", "/api/games", {
    mode: "BOT",
    start: { kind: "initial" },
    color: g.c,
    botElo,
    tc: { initialSeconds: initial, incrementSeconds: increment },
  }, { "Idempotency-Key": randomUUID() });
  const board = new Chess();
  for (const uci of moves) playUci(board, uci);
  const mate = board.isCheckmate();
  const clocksMs = (Array.isArray(g.clk) ? g.clk : String(g.clk).trim().split(/[ ,]+/).map(Number)).slice(0, moves.length);
  const done = await data(s, "POST", `/api/games/${game.ref}/complete`, {
    rev: moves.length,
    moves,
    clocksMs,
    result: g.res === "1-0" ? "w" : "b",
    method: mate ? "checkmate" : "resignation",
    assists: { hints: 0, undos: 0 },
    endedAtClient: Date.now(),
  });
  print(`game    ${game.ref}  ${g.c === "w" ? "White" : "Black"} vs Engine ${botElo}, ${g.tc}, ${moves.length} plies, ${done.method}, ${(g.res === "1-0") === (g.c === "w") ? "won" : "lost"}, review ${done.analysis.status}`);
  return game.ref;
}

const lost = (g: Source): boolean => (g.res === "1-0") !== (g.c === "w");
const won = (g: Source): boolean => !lost(g);

/** Polls until the dev worker has reviewed the games. False when it did not within `sec`. */
async function waitForReviews(s: Session, refs: string[], sec: number): Promise<boolean> {
  const left = new Set(refs);
  const until = Date.now() + sec * 1000;
  log(`waiting up to ${sec} s for the dev analysis worker`);
  while (left.size && Date.now() < until) {
    await sleep(6_000);
    for (const ref of left) {
      const st = await data(s, "GET", `/api/review/${ref}/status`);
      const status = st.analysis?.status ?? st.status;
      if (status === "done") {
        left.delete(ref);
        print(`review  ${ref}  done   ${SITE}/review/${ref}`);
      } else if (status === "failed" || status === "skipped") throw new RigError(`the review of ${ref} is ${status}`);
    }
  }
  for (const ref of left) print(`review  ${ref}  NOT done after ${sec} s: the worker is slow or down; look again later with rig api <letter> GET /api/review/${ref}/status`);
  return left.size === 0;
}

async function home(s: Session): Promise<void> {
  await botGame(s, won);
  await botGame(s, lost);
  const last = await botGame(s, lost);
  const reviewed = await waitForReviews(s, [last], 240);
  const h = await data(s, "GET", "/api/home");
  print(`home    ${h.state}, ${h.stats?.gamesThisWeek} games this week, continue: ${h.continue?.kind ?? "none"}, ${h.recent?.length ?? 0} recent, bank ${h.bank?.due ?? 0} due`);
  if (!reviewed) throw new RigError("the games are there, the review is not");
}

async function train(s: Session): Promise<void> {
  const bank = async () => (await data(s, "GET", "/api/train/bank")).counts;
  const before = await bank();
  const refs = [await botGame(s, lost), await botGame(s, lost)];
  if (!(await waitForReviews(s, refs, 300))) throw new RigError("cards come from reviews, and the reviews are not done");
  let after = await bank();
  for (let i = 0; i < 10 && after.all === before.all; i++) {
    await sleep(3_000);
    after = await bank();
  }
  print(`bank    ${before.all} → ${after.all} cards, ${after.due} due today (cap ${after.cap})`);
  const today = await data(s, "GET", "/api/train/today");
  print(`today   ${today.state ?? today.plan?.state ?? "loaded"}`);
  if (after.all === before.all) throw new RigError("no new card: these positions were already in the bank, or the games had no clear mistake. Run it again.");
}

async function review(s: Session, archive: boolean): Promise<void> {
  if (archive) await reviewArchive(s.letter);
  const ref = await botGame(s, lost);
  if (!(await waitForReviews(s, [ref], 240))) throw new RigError("the review is not done");
  const r = await data(s, "GET", `/api/review/${ref}`);
  const acc = r.analysis?.accuracy;
  print(`review  accuracy ${acc ? `White ${acc.w}, Black ${acc.b}` : "none"}, ${(r.review?.moments ?? r.moments ?? []).length} key moments`);
}

/** The repo's Phase 3 seed for a named member: 40 finished games, 25 reviewed, legend comparisons, shares. */
async function reviewArchive(letter: string): Promise<void> {
  const url = env().DIRECT_URL ?? "";
  if (!DEV_DB_HOST.test(new URL(url).hostname)) throw new RigError("refusing: DIRECT_URL is not the Neon dev branch");
  log("running packages/db/seed/review.ts --apply for this user (40 games, 25 of them reviewed)");
  const out = await new Promise<string>((resolve, reject) => {
    execFile(
      path.join(DEPS_ROOT, "node_modules/.bin/tsx"),
      ["seed/review.ts", "--apply", "--member", emailOf(letter)],
      { cwd: path.join(DEPS_ROOT, "packages/db"), env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_NO_WARNINGS: "1", DIRECT_URL: url }, timeout: 300_000, maxBuffer: 1 << 24 },
      (err, stdout, stderr) => (err ? reject(new RigError(`seed/review.ts failed: ${(stderr || stdout).trim().split("\n").slice(-4).join(" | ")}`)) : resolve(stdout)),
    );
  });
  for (const line of out.split("\n")) if (/^\s+(GAME|CLEAN|LEGEND\S*|UNANALYSED|live)\s|^applied/.test(line)) print(`seed    ${line.trim()}`);
}

/** The first E2E member who already is an admin on dev (the rig never grants the role). */
async function adminSession(first: Session): Promise<Session> {
  const isAdmin = async (s: Session) => (await data(s, "GET", "/api/me")).user.role === "admin";
  if (await isAdmin(first)) return first;
  for (const letter of [...MEMBERS].reverse()) {
    if (letter === first.letter) continue;
    const s = await Session.open(letter);
    if (await isAdmin(s)) return s;
    await s.close();
  }
  throw new RigError("no E2E member has the admin role on dev, and only an admin can create an arena. Owner step: apps/web/e2e/scripts/provision-test-users.ts --admin (docs/qa/phase-12-signoff.md §9)");
}

/** A public arena that starts in 3 minutes with this user and the host in it, so it does go live. */
async function tournament(s: Session): Promise<void> {
  const admin = await adminSession(s);
  const list = await data<Array<{ ref: string; status?: string }>>(admin, "GET", "/api/admin/positions?status=published&limit=3");
  const positionRefs = list.map((p) => p.ref).slice(0, 2);
  if (!positionRefs.length) throw new RigError("dev has no published position to play from");
  const startsAt = new Date(Date.now() + 11 * 60_000);
  const name = `Rig Arena ${s.letter} ${startsAt.toISOString().slice(11, 16)}`;
  const { slug } = await data(admin, "POST", "/api/admin/tournaments", {
    name,
    description: "Native app test arena.",
    clock: "3+2",
    durationMinutes: 30,
    startsAt: startsAt.toISOString(),
    maxParticipants: 8,
    positionRefs,
    visibility: "public",
  }, { "Idempotency-Key": randomUUID() });
  const partner = admin.letter !== s.letter ? admin : await Session.open(MEMBERS.find((l) => l !== s.letter && !readLock(l) && l >= "I")!);
  for (const player of [s, partner]) {
    const r = await call(player, "POST", `/api/tournaments/${slug}/participants`, {});
    if (r.status >= 300) throw new RigError(`joining ${slug} as ${player.letter} answered ${r.status} ${errorCode(r)}`);
  }
  // The API wants 10 minutes' notice; the dev test hook (TH-1, as the web e2e suite uses it) moves the start closer.
  const moved = await call(admin, "POST", `/api/test/tournaments/${slug}/time`, { startsInSec: 180 }, { "x-e2e-token": env().E2E_TEST_TOKEN ?? "" });
  const at = moved.status < 300 ? "in 3 minutes" : `at ${startsAt.toISOString()} (the test hook answered ${moved.status})`;
  print(`SLUG=${slug}`);
  print(`URL=${SITE}/t/${slug}`);
  print(`arena   "${name}", 3+2, 30 min, starts ${at}; players ${s.letter} and ${partner.letter} (host ${admin.letter})`);
  print(`play it: rig opponent ${partner.letter} --mode arena --slug ${slug}`);
  print(`end it:  rig api ${admin.letter} POST /api/tournaments/${slug}/end '{}'`);
}

export async function seed(letter: string, what: { home: boolean; train: boolean; review: boolean; tournament: boolean; archive: boolean }): Promise<void> {
  if (!what.home && !what.train && !what.review && !what.tournament) throw new RigError("say what to seed: --home, --train, --review or --tournament", 2);
  if (!MEMBERS.includes(letter)) throw new RigError(`refusing: ${letter} must keep its exact state (Q and R read only, S by persona); seed a member A–P`, 2);
  takeLock(letter, "rig seed");
  const s = await Session.open(letter);
  if (what.home) await home(s);
  if (what.train) await train(s);
  if (what.review) await review(s, what.archive);
  if (what.tournament) await tournament(s);
}
