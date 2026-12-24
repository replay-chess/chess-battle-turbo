// `rig live-check A B`: one complete game between two scripted players, so a team can blame the right side.
import { randomUUID } from "node:crypto";
import { call } from "./api";
import { print, RigError, sleep, SOCKET, WEB } from "./env";
import { takeLock } from "./locks";
import { Player } from "./player";

// Légal's trap: captures, a check and mate in 15 plies.
const GAME = "e2e4 e7e5 g1f3 b8c6 f1c4 d7d6 b1c3 c8g4 h2h3 g4h5 f3e5 h5d1 c4f7 e8e7 c3d5".split(" ");

type Check = { name: string; ok: boolean; note: string };
let players: Player[] = [];
export async function stopLiveCheck(): Promise<void> {
  await Promise.all(players.splice(0).map((p) => p.close()));
}

const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

export async function liveCheck(a: string, b: string, thinkMs: number): Promise<boolean> {
  if (a === b) throw new RigError("live-check needs two different letters", 2);
  takeLock(a, "rig live-check");
  takeLock(b, "rig live-check");
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, note = "") => {
    checks.push({ name, ok, note });
    print(`${ok ? "pass" : "FAIL"}  ${name.padEnd(28)} ${note}`);
  };
  const t0 = Date.now();
  try {
    const health = await call(null, "GET", "/api/health?deep=1");
    const h = health.json?.data;
    add("web and database", health.status === 200 && h?.db?.ok === true, `${WEB.replace(/^https?:\/\//, "")} build ${String(h?.buildId).slice(0, 8)}, db ${h?.db?.ms} ms`);
    const ws = await fetch(`${SOCKET.replace("wss:", "https:")}/health`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json(), () => null);
    add("socket server", ws?.ok === true, ws ? `loop lag ${ws.loopLagMs} ms` : "no answer");
    const notice = (await call(null, "GET", "/api/system/notice")).json?.data?.notice;
    add("no maintenance", !notice || notice.mode !== "active", notice ? `${notice.mode}: ${notice.message}` : "");

    const opts = { think: thinkMs, onRematch: "ignore" as const };
    players = await Promise.all([Player.open(a, opts), Player.open(b, opts)]);
    const [white, black] = players as [Player, Player];
    add("sign-in and socket", true, `${white.socket.connectMs} ms and ${black.socket.connectMs} ms`);
    for (const p of players) {
      const me = await p.api("GET", "/api/me");
      add(`${p.letter} is a member`, me.entitlement.member && me.user.onboarded, me.entitlement.state);
    }

    const accepted = new Promise<string>((r) => white.socket.on("challenge:accepted", (e) => r(e.gameRef)));
    const c = await white.api("POST", "/api/challenges", { startFrom: "start", tc: "3+2", color: "white", rated: false }, { "Idempotency-Key": randomUUID() });
    const { gameRef } = await black.api("POST", `/api/challenges/${c.code}/accept`, {});
    const event = await Promise.race([accepted, sleep(8_000).then(() => null)]);
    add("challenge and accept", event === gameRef, event ? `game ${gameRef}` : "no challenge:accepted event within 8 s");

    white.useScript(GAME.filter((_, i) => i % 2 === 0));
    black.useScript(GAME.filter((_, i) => i % 2 === 1));
    await Promise.all([white.join(gameRef), black.join(gameRef)]);
    const limit = GAME.length * (thinkMs + 3_000) + 30_000;
    const ends = await Promise.race([Promise.all([white.waitEnd(), black.waitEnd()]), sleep(limit).then(() => null)]);
    add("the game finished", ends !== null, ends ? `${ends[0].method}, ${ends[0].winner === "w" ? "White" : "Black"} won` : `still ${white.phase} after ${white.plies} plies`);
    if (!ends) return false;
    add("both saw the same end", ends.every((e) => e.method === "checkmate" && e.winner === "w" && e.ply === GAME.length));
    add("no gap in the events", white.gaps + black.gaps === 0, `${white.gaps + black.gaps} gaps, ${white.drops + black.drops} drops`);
    const rtt = [...white.moveMs, ...black.moveMs];
    add("move acks", median(rtt) < 1_500, `median ${median(rtt)} ms, slowest ${Math.max(...rtt)} ms, ${rtt.length} moves`);
    for (let i = 0; i < 20 && !ends[0].result; i++) await sleep(500);
    add("game:result saved", ends[0].result !== null, ends[0].result ? `review ${ends[0].result.review.status}` : "no game:result within 10 s");
    const stored = await white.api("GET", `/api/games/${gameRef}`);
    add("stored game", stored.snapshot.status === "COMPLETED" && stored.snapshot.moves === GAME.join(" "), stored.snapshot.status);
  } catch (err) {
    if (/already_in_game/.test((err as Error).message)) {
      throw new RigError(`not a backend fault: ${a} or ${b} is still in a live game. Run rig reset ${a} and rig reset ${b}, or use two other letters`, 75);
    }
    add("stopped early", false, (err as Error).message);
  } finally {
    await stopLiveCheck();
  }
  const failed = checks.filter((c) => !c.ok).length;
  print(`${failed ? "FAIL" : "PASS"}  live-check ${a} ${b}: ${checks.length - failed} of ${checks.length} checks in ${Math.round((Date.now() - t0) / 1000)} s`);
  return failed === 0;
}
