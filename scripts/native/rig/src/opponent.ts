// `rig opponent`: a scripted second player, so one team can play a whole live game alone.
import { randomUUID } from "node:crypto";
import { call, errorCode } from "./api";
import { log, print, RigError, sleep } from "./env";
import { readLock, takeLock } from "./locks";
import { Player, type Ended, type PlayerOptions } from "./player";

export const MODES = ["queue", "friend", "accept", "arena"] as const;
export type Mode = (typeof MODES)[number];
export const TIMES = ["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"];
const poolOf = (tc: string): string => (tc === "1+0" || tc === "2+1" ? "bullet" : /^[35]\+/.test(tc) ? "blitz" : "rapid");

export type OpponentArgs = {
  letter: string;
  mode: Mode;
  tc: string;
  color: "white" | "black" | "random";
  rated: boolean;
  position?: string;
  code?: string;
  slug?: string;
  inviteCode?: string;
  /** Seconds to wait for someone to turn up. */
  waitSec: number;
  /** Seconds to stay after the last game (a rematch is possible for 60 s). */
  lingerSec: number;
  player: Partial<PlayerOptions>;
};

/** `ABCD1234` from a code or a /join link. */
export const challengeCode = (s: string): string => s.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").at(-1)!.toUpperCase();

export async function createChallenge(p: Player, a: Pick<OpponentArgs, "tc" | "color" | "rated" | "position">): Promise<{ code: string; url: string }> {
  if (a.position) {
    const known = await call(null, "GET", `/api/positions/${encodeURIComponent(a.position)}`);
    if (known.status === 404) throw new RigError(`dev has no public position "${a.position}". List them: rig api - GET '/api/positions?collection=legend-practice'`, 2);
  }
  return p.api("POST", "/api/challenges", {
    startFrom: a.position ? "legend" : "start",
    ...(a.position ? { positionSlug: a.position } : {}),
    tc: a.tc,
    color: a.color,
    rated: a.rated,
  }, { "Idempotency-Key": randomUUID() });
}

let undo: (() => Promise<unknown>) | null = null;
let current: Player | null = null;

/** Called on every way out (done, Ctrl-C, time limit): withdraws the offer, leaves the game, closes the session. */
export async function leaveCleanly(): Promise<void> {
  const [u, p] = [undo, current];
  undo = null;
  current = null;
  await u?.().catch(() => undefined);
  await p?.close();
}

function timeout<T>(work: Promise<T>, sec: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RigError(`${what} within ${sec} s`, 3)), sec * 1000);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function byQueue(p: Player, a: OpponentArgs): Promise<string> {
  const pool = `queue-${poolOf(a.tc)}`;
  while (readLock(pool)) {
    log(`another rig opponent is in the ${poolOf(a.tc)} pool; waiting for it to be matched`);
    await sleep(5_000);
  }
  takeLock(pool, `rig opponent ${a.letter} --mode queue --time ${a.tc}`);
  let matched!: (ref: string) => void;
  const found = new Promise<string>((r) => (matched = r));
  p.socket.on("queue:matched", (e) => {
    p.say(`matched with ${e.opponent.displayName} (${e.opponent.rating}${e.opponent.provisional ? "?" : ""}), ${e.preset}, ${e.rated ? "rated" : "casual"}, I play ${e.you}`);
    matched(e.gameRef);
  });
  p.socket.on("queue:status", (e) => p.say(`search widened to ±${e.range?.plusMinus ?? "?"}${e.merged ? ", other time controls included" : ""}`));
  p.socket.on("queue:held", (e) => p.say(`held (${e.reason}): the only other player is the one just played`));
  p.socket.on("queue:timeout", () => void search());
  const search = async (): Promise<void> => {
    for (;;) {
      const color = a.color === "random" ? "random" : a.color[0];
      const ack = await p.socket.emit("queue:join", { tc: a.tc, position: a.position === "legend" ? "legend" : "start", color });
      if (ack.ok) return void p.say(`searching ${a.tc}, rating ${ack.rating.value}${ack.rating.provisional ? "?" : ""}, range ${ack.range.min}–${ack.range.max}`);
      if (ack.code === "already_in_game") throw new RigError(`${a.letter} is already in game ${ack.gameRef}; run: rig reset ${a.letter}`);
      if (ack.code !== "rate_limited" && ack.code !== "draining" && ack.code !== "timeout") throw new RigError(`queue:join answered ${ack.code}`);
      if ((ack.retryAfterMs ?? 0) > 30_000) throw new RigError(`queue:join: ${a.letter} is cooling down for ${Math.ceil(ack.retryAfterMs / 1000)} s after several aborts`);
      await sleep(ack.retryAfterMs ?? 2_500);
    }
  };
  undo = () => p.socket.emit("queue:leave", {});
  await search();
  const ref = await timeout(found, a.waitSec, "nobody was matched");
  undo = null;
  return ref;
}

async function byFriendLink(p: Player, a: OpponentArgs): Promise<string> {
  let accepted!: (ref: string) => void;
  const joined = new Promise<string>((r) => (accepted = r));
  const c = await createChallenge(p, a);
  undo = () => p.api("DELETE", `/api/challenges/${c.code}`);
  p.socket.on("challenge:accepted", (e) => {
    if (e.code !== c.code) return;
    p.say(`${e.by.displayName} accepted`);
    accepted(e.gameRef);
  });
  p.socket.on("challenge:declined", (e) => e.code === c.code && p.say("the challenge was declined; the link still works"));
  print(`CODE=${c.code}`);
  print(`URL=${c.url}`);
  const poll = setInterval(async () => {
    const r = await call(null, "GET", `/api/challenges/${c.code}`).catch(() => null);
    if (r?.json?.data?.gameRef) accepted(r.json.data.gameRef);
  }, 15_000);
  try {
    const ref = await timeout(joined, a.waitSec, "nobody accepted the challenge");
    undo = null;
    return ref;
  } finally {
    clearInterval(poll);
  }
}

async function byAccepting(p: Player, a: OpponentArgs): Promise<string> {
  if (!a.code) throw new RigError("--mode accept needs --code <the code or link the app shows>", 2);
  const code = challengeCode(a.code);
  const r = await call(p.session, "POST", `/api/challenges/${code}/accept`, {});
  if (r.status !== 200) throw new RigError(`accepting ${code} answered ${r.status} ${errorCode(r)}`);
  p.say(`accepted ${code}: I play ${r.json.data.you}, ${r.json.data.rated ? "rated" : "casual"}`);
  return r.json.data.gameRef;
}

async function byArena(p: Player, a: OpponentArgs): Promise<string> {
  if (!a.slug) throw new RigError("--mode arena needs --slug <tournament>", 2);
  const slug = a.slug;
  const join = await call(p.session, "POST", `/api/tournaments/${slug}/participants`, a.inviteCode ? { inviteCode: a.inviteCode } : {});
  if (join.status >= 300) throw new RigError(`joining ${slug} answered ${join.status} ${errorCode(join)}`);
  p.say(`in the arena ${slug}`);
  let paired!: (ref: string) => void;
  const found = new Promise<string>((r) => (paired = r));
  p.socket.on("tournament:paired", (e) => {
    if (e.slug !== slug) return;
    p.say(`paired with ${e.opponent.displayName}, I play ${e.color}, ${e.positionLabel}`);
    paired(e.gameRef);
  });
  undo = () => p.socket.emit("tournament:cancel_search", { slug });
  const deadline = Date.now() + a.waitSec * 1000;
  let told = false;
  for (;;) {
    const watch = await p.socket.emit("tournament:watch", { slug });
    if (!watch.ok) throw new RigError(`tournament:watch answered ${watch.code}`);
    if (watch.me?.inGameRef) return watch.me.inGameRef;
    const ack = await p.socket.emit("tournament:find_match", { slug });
    if (ack.ok) break;
    if (ack.code === "already_in_game" && ack.gameRef) return ack.gameRef;
    if (!["phase", "rate_limited", "timeout", "not_connected"].includes(ack.code ?? "")) throw new RigError(`tournament:find_match answered ${ack.code}`);
    if (ack.code === "phase" && !told) p.say("the arena is not live yet; waiting for the start");
    told = true;
    if (Date.now() > deadline) throw new RigError("the arena did not start in time", 3);
    await sleep(ack.retryAfterMs ?? 5_000);
  }
  p.say("searching for an arena match");
  const ref = await timeout(found, Math.max(5, (deadline - Date.now()) / 1000), "no arena pairing");
  undo = null;
  return ref;
}

export async function runOpponent(a: OpponentArgs): Promise<void> {
  takeLock(a.letter, `rig opponent --mode ${a.mode} --style ${a.player.style ?? "normal"}`);
  const p = (current = await Player.open(a.letter, a.player));
  p.say(`online (socket ${p.socket.connectMs} ms), style ${p.opts.style}`);
  const find = { queue: byQueue, friend: byFriendLink, accept: byAccepting, arena: byArena }[a.mode];
  let ref: string | null = await find(p, a);
  let last: Ended | null = null;
  while (ref) {
    print(`GAME=${ref}`);
    await p.join(ref);
    p.say(`in the game: I play ${p.color}, phase ${p.phase}`);
    last = await ended(p);
    if (!last) return;
    print(`RESULT=${last.method} ${last.winner === null ? "none" : last.winner === last.mine ? "rig" : "app"}`);
    if (a.mode === "arena" && p.gamesPlayed < p.opts.games) {
      await sleep(3_000);
      ref = await byArena(p, a).catch((err: Error) => (p.say(err.message), null));
      continue;
    }
    if (a.mode === "arena" || last.method === "aborted") break;
    const offer = p.opts.style === "rematch" && p.gamesPlayed < p.opts.games;
    if (a.lingerSec > 0) p.say(`staying ${a.lingerSec} s for a rematch (--linger 0 to leave at once)`);
    if (offer) await sleep(2_500);
    ref = a.lingerSec > 0 || offer ? await p.waitRematch(offer, Math.max(a.lingerSec, offer ? 35 : 0) * 1000) : null;
  }
}

/** The game's end; for a player who left for good, what the server says about it. */
async function ended(p: Player): Promise<Ended | null> {
  const over = p.waitEnd();
  for (;;) {
    const e = await Promise.race([over, sleep(3_000).then(() => null)]);
    if (e) {
      await sleep(1_500);
      return e;
    }
    if (!p.gone) continue;
    await sleep(35_000);
    const { snapshot } = await p.api("GET", `/api/games/${p.ref}`);
    const r = snapshot.result;
    print(`RESULT=${r ? `${r.method} ${r.winner === p.color ? "rig" : r.winner ? "app" : "none"}` : `still ${snapshot.phase}`}`);
    return null;
  }
}
