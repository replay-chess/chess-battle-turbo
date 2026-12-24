// Random games: two clients and a spectator against the real server machine, with delays, lost connections, premoves,
// offers, server restarts and everything else a person can press.
import { Chess } from "chess.js";
import { createGame, projectState } from "./machine/create";
import { reduce } from "./machine/reduce";
import { DEFAULT_MACHINE_CONFIG, type MachineInput, type ServerGame } from "./machine/state";
import type { Ack, ServerEvent, Side } from "./machine/types";
import { createClientGame, reduceClient, type ClientAction, type ClientGame, type Command, type Out } from "./client/reducer";
import { deriveViewState } from "./client/viewState";
import { LEGEND_FEN, liveInput } from "./testing/scenarios";

const T0 = 1_700_000_000_000;
type Who = Side | "s";
type Mail = { at: number; action: (now: number) => ClientAction };

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function play(seed: number) {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const chance = (p: number) => r() < p;
  let now = T0;
  const promo = "8/P5k1/8/8/8/8/p5K1/8 w - - 0 40";
  const kind = pick(["legend", "initial", "promo", "short"] as const);
  let server: ServerGame = createGame(
    liveInput({
      startFen: kind === "promo" ? promo : kind === "initial" ? new Chess().fen() : LEGEND_FEN,
      ...(kind === "initial" ? { startKind: "initial" as const, studySeconds: 0, prefix: { sans: "", startMoveNo: 1, startsBlack: false } } : {}),
      tc: kind === "short" ? { initialMs: 20_000, incrementMs: 0 } : { initialMs: 300_000, incrementMs: 3_000 },
      mode: chance(0.5) ? "QUICK" : "FRIEND",
      rated: chance(0.5),
      rematchOf: chance(0.25) ? "cgame0000000000000000000000" : null,
    }),
    T0,
  );
  const client: Partial<Record<Who, ClientGame>> = {};
  const mail: Record<Who, Mail[]> = { w: [], b: [], s: [] };
  const online: Record<Who, boolean> = { w: false, b: false, s: false };
  const socket: Record<Who, number> = { w: 0, b: 0, s: 0 };
  let ids = 0;

  const post = (who: Who, action: Mail["action"]) => {
    const last = mail[who].at(-1)?.at ?? 0;
    mail[who].push({ at: Math.max(last, now + 20 + Math.floor(r() * 400)), action });
  };
  const serve = (input: MachineInput): Ack<Record<string, unknown>> | undefined => {
    const res = reduce(server, input, now, DEFAULT_MACHINE_CONFIG);
    server = res.state;
    for (const e of res.events)
      for (const who of (e.room === "game" ? ["w", "b"] : ["s"]) as Who[])
        if (online[who] && client[who]) post(who, (at) => ({ type: "event", event: structuredClone(e.event) as ServerEvent, now: at }));
    return res.ack as Ack<Record<string, unknown>> | undefined;
  };
  const input = (who: Side, cmd: Command, p: Record<string, unknown>): MachineInput | null => {
    switch (cmd) {
      case "game:move":
        return { type: "move", side: who, ply: p.ply as number, uci: p.uci as string, clientMoveId: p.clientMoveId as string, premove: p.premove as boolean };
      case "study:ready": return { type: "ready", side: who };
      case "game:abort": return { type: "abort", side: who };
      case "game:resign": return { type: "resign", side: who };
      case "draw:offer": return { type: "drawOffer", side: who };
      case "draw:accept": return { type: "drawAccept", side: who };
      case "draw:decline": return { type: "drawDecline", side: who };
      case "rematch:offer": return { type: "rematchOffer", side: who, ent: { w: 1, b: 1 } };
      case "rematch:accept": return { type: "rematchAccept", side: who, ent: { w: 1, b: 1 } };
      case "rematch:decline": return { type: "rematchDecline", side: who };
      case "rematch:cancel": return { type: "rematchCancel", side: who };
      default: return null;
    }
  };
  const run = (who: Who, out: Out[]) => {
    for (const o of out) {
      if (o.type === "navigate") continue;
      if (o.type === "sync" || o.cmd === "game:sync") {
        if (who === "s" || !online[who]) continue;
        if (chance(0.15)) post(who, (at) => ({ type: "syncFailed", now: at }));
        else {
          const state = structuredClone(projectState(server, { role: "player", color: who }, now));
          post(who, (at) => ({ type: "replace", state, reason: "sync", now: at }));
        }
        continue;
      }
      if (who === "s" || !online[who]) continue;
      const cmd = o.cmd;
      const id = o.payload.clientMoveId as string;
      const lost = chance(0.05);
      const code = chance(0.06) ? pick(["rate_limited", "internal", "draining", "phase", "not_your_turn", "paywall", "expired", "not_allowed", "no_offer", "draw_cooldown"] as const) : null;
      let ack: Ack<Record<string, unknown>> | undefined;
      if (code) ack = { ok: false, code } as Ack<Record<string, unknown>>;
      else {
        const i = input(who, cmd, o.payload);
        ack = i ? serve(i) : undefined;
      }
      const answer = lost || !ack ? ({ ok: false, code: "internal" } as Ack<Record<string, unknown>>) : structuredClone(ack);
      post(who, (at) =>
        cmd === "game:move" ? { type: "moveAck", clientMoveId: id, ack: answer, now: at } : { type: "cmdAck", cmd, ack: answer, now: at },
      );
    }
  };
  const act = (who: Who, a: ClientAction) => {
    const g = client[who];
    if (!g) return;
    const res = reduceClient(g, a);
    client[who] = res.store;
    run(who, res.out);
    if (chance(0.2)) deriveViewState(res.store, now + (chance(0.1) ? 27_000 : 0));
  };
  const connect = (who: Who) => {
    if (online[who]) return;
    online[who] = true;
    if (who !== "s") serve({ type: "attach", side: who, socketId: `${who}-${++socket[who]}` });
    const state = structuredClone(projectState(server, who === "s" ? { role: "spectator" } : { role: "player", color: who }, now));
    if (!client[who]) client[who] = createClientGame(state, { now, conn: "live", joined: false, acceptedRematch: chance(0.3) });
    else act(who, { type: "conn", conn: "live", now });
    post(who, (at) => ({ type: "replace", state, reason: "join", now: at }));
  };
  const drop = (who: Who) => {
    if (!online[who]) return;
    online[who] = false;
    mail[who] = []; // what was on the way is lost
    if (who !== "s") serve({ type: "detach", side: who, socketId: `${who}-${socket[who]}` });
    act(who, { type: "conn", conn: chance(0.5) ? "reconnecting" : "offline", now });
  };
  const press = (who: Who) => {
    const g = client[who];
    if (!g) return;
    const side: Side = who === "s" ? "w" : who;
    const chess = new Chess(g.state.fen);
    const legal = chess.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? ""));
    const other = new Chess(g.state.fen.replace(/ [wb] /, chess.turn() === "w" ? " b " : " w ").replace(/ [a-h][36] /, " - "));
    let theirs: string[] = [];
    try { theirs = other.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? "")); } catch { theirs = []; }
    const n = r();
    const move = (uci: string): ClientAction => ({ type: "move", uci, clientMoveId: `m-${++ids}`, now, serverNow: now });
    if (g.state.phase === "ended") {
      if (n < 0.3) return act(who, { type: "rematchOffer", now, serverNow: now });
      if (n < 0.5) return act(who, { type: "rematchAnswer", accept: chance(0.3), now });
      if (n < 0.6) return act(who, { type: "rematchCancel", now });
      if (n < 0.7) return act(who, { type: "toastClear" });
      if (n < 0.8) return act(who, { type: "view", ply: g.state.startPly + Math.floor(r() * 12) - 1 });
      return act(who, { type: "drawOffer", now });
    }
    if (g.state.phase === "study" && n < 0.5) return act(who, { type: "ready", now });
    if (n < 0.6 && legal.length) {
      if (chess.turn() === side) {
        const uci = pick(legal);
        return act(who, move(chance(0.2) ? uci.slice(0, 4) : uci));
      }
      if (chance(0.4) && theirs.length) return act(who, { type: "premove", uci: pick(theirs), now });
      return;
    }
    const squares = () => `${pick([..."abcdefgh"])}${pick([..."12345678"])}`;
    if (n < 0.64) return act(who, { type: "illegal", from: squares(), to: squares(), now });
    if (n < 0.66) return act(who, move(squares() + squares()));
    if (n < 0.68) return act(who, { type: "premove", uci: null, now, ...(chance(0.7) ? { reason: "cancelled" as const } : {}) });
    if (n < 0.74) return act(who, { type: "view", ply: chance(0.4) ? null : g.state.startPly + Math.floor(r() * 10) - 1 });
    if (n < 0.78) return act(who, { type: "select", square: chance(0.3) ? null : squares() });
    if (n < 0.8) return act(who, { type: "promotion", open: { from: "a7", to: "a8" } });
    if (n < 0.82) return act(who, { type: "promotion", open: null, cancelled: chance(0.5) });
    if (n < 0.84) return act(who, { type: "resign", open: chance(0.6) });
    if (n < 0.89) return act(who, { type: "drawOffer", now });
    if (n < 0.94) return act(who, { type: "drawAnswer", accept: chance(0.25), now });
    if (n < 0.96) return act(who, { type: "toastClear" });
    if (n < 0.965) return act(who, { type: "confirmResign", now });
    if (n < 0.97) return act(who, { type: "abort", now });
    return act(who, { type: "toast", code: "pair_cap", now });
  };

  connect("w");
  if (chance(0.8)) connect("b");
  if (chance(0.4)) connect("s");
  const turns = 45 + Math.floor(r() * 60);
  for (let i = 0; i < turns; i++) {
    now += Math.floor(r() * (chance(0.08) ? 12_000 : 700));
    while (server.timer && server.timer.at <= now) {
      const { at, kind } = server.timer;
      const later = now;
      now = at;
      serve({ type: "timer", kind });
      if (server.timer && server.timer.at <= at) break;
      now = later;
    }
    for (const who of ["w", "b", "s"] as Who[])
      while (mail[who][0] && mail[who][0]!.at <= now) act(who, mail[who].shift()!.action(now));
    const n = r();
    if (n < 0.04) drop(pick(["w", "b", "s"] as const));
    else if (n < 0.3) for (const who of ["w", "b"] as Who[]) connect(who);
    if (n > 0.985 && server.phase === "playing" && !server.frozen) {
      for (const who of ["w", "b"] as Who[])
        if (online[who]) post(who, (at) => ({ type: "event", event: { name: "server:restarting", payload: { restartAt: now + 5_000, reason: "deploy" } } as ServerEvent, now: at }));
      serve({ type: "freeze", reason: "drain" });
    } else if (server.frozen && n > 0.6) serve({ type: "resume" });
    if (chance(0.75)) press(pick(["w", "b", "w", "b", "s"] as const));
  }
}

for (let seed = 1; seed <= 40; seed++) play(seed);
