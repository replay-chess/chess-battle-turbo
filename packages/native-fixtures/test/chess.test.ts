// Is it real chess? Everything here is checked with chess.js alone, wherever it appears in an answer.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { Chess, validateFen } from "chess.js";
import { HERO } from "../src/library";
import { get, NAMES, none, readJson, ROOT, ROUTE_FILES, walk, walkFiles, type Json, type Obj } from "./support/read";

const FEN = /^[pnbrqkPNBRQK1-8]+(\/[pnbrqkPNBRQK1-8]+){7}( [wb] (-|K?Q?k?q?) (-|[a-h][36])( \d+ \d+)?)?$/;
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const isObj = (v: Json | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: Json | undefined): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const words = (v: string): string[] => v.split(" ").filter(Boolean);

/** Why a position cannot occur, or null. */
function illegal(fen: string): string | null {
  const full = fen.includes(" ") ? fen : `${fen} w - - 0 1`;
  const valid = validateFen(full.split(" ").length === 4 ? `${full} 0 1` : full);
  if (!valid.ok) return valid.error ?? "invalid";
  const [board = "", turn = "w", castling = "-"] = full.split(" ");
  const count = (c: string) => board.split(c).length - 1;
  if (count("K") !== 1 || count("k") !== 1) return "not one king each";
  if (count("P") > 8 || count("p") > 8) return "too many pawns";
  const flipped = new Chess(full.split(" ").length === 4 ? `${full} 0 1` : full, { skipValidation: true });
  if (!fen.includes(" ")) return null;
  const king = (c: "w" | "b") => flipped.findPiece({ type: "k", color: c })[0];
  const idle = turn === "w" ? "b" : "w";
  const square = king(idle);
  if (square && flipped.isAttacked(square, turn as "w" | "b")) return "the side that just moved is in check";
  const at = (sq: "e1" | "h1" | "a1" | "e8" | "h8" | "a8", piece: string) => {
    const p = flipped.get(sq);
    return p ? (p.color === "w" ? p.type.toUpperCase() : p.type) === piece : false;
  };
  for (const [flag, k, r, K, R] of [["K", "e1", "h1", "K", "R"], ["Q", "e1", "a1", "K", "R"], ["k", "e8", "h8", "k", "r"], ["q", "e8", "a8", "k", "r"]] as const) {
    if (castling.includes(flag) && !(at(k, K) && at(r, R))) return `castling right ${flag} without king and rook at home`;
  }
  return null;
}

const move = (chess: Chess, uci: string) => chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });
/** Plays UCI moves; returns the SAN of each and the board, or what went wrong. */
function play(fen: string, ucis: readonly string[]): { sans: string[]; chess: Chess; fens: string[]; error: string | null } {
  const chess = new Chess(fen);
  const sans: string[] = [];
  const fens = [chess.fen()];
  for (const uci of ucis) {
    try {
      sans.push(move(chess, uci).san);
      fens.push(chess.fen());
    } catch {
      return { sans, chess, fens, error: `${uci} is not legal in ${chess.fen()}` };
    }
  }
  return { sans, chess, fens, error: null };
}
/** Clocks of the fen may differ (a position from a database); the board, the side and the rights may not. */
const same = (a: string, b: string) => a.split(" ").slice(0, 3).join(" ") === b.split(" ").slice(0, 3).join(" ");

/** All JSON of the package: answers, streams and socket scripts. */
const ALL: { file: string; json: Json }[] = NAMES.flatMap((n) => walkFiles(ROOT, `${n}/`))
  .filter((f) => !f.endsWith("/index.json"))
  .map((file) => ({ file, json: readJson<Json>(file) }));

test("every position is legal", () => {
  const verdicts = new Map<string, string | null>();
  const problems: string[] = [];
  for (const { file, json } of ALL) {
    walk(json, (v, path) => {
      if (typeof v !== "string" || !FEN.test(v)) return;
      if (!verdicts.has(v)) verdicts.set(v, illegal(v));
      const verdict = verdicts.get(v);
      if (verdict) problems.push(`${file}${path}: ${v}: ${verdict}`);
    });
  }
  none(problems, "illegal positions");
  assert.ok(verdicts.size > 300, `only ${verdicts.size} positions found`);
});

test("every game, line and lesson can be played, and its SAN, UCI and positions agree", () => {
  const problems: string[] = [];
  const count = { games: 0, lines: 0, steps: 0, openings: 0, rows: 0, positions: 0 };
  for (const { file, json } of ALL) {
    const say = (path: string, text: string) => problems.push(`${file}${path}: ${text}`);
    walk(json, (v, path) => {
      if (!isObj(v)) return;
      const game = isObj(v.game) && typeof v.game.startFen === "string" ? v.game.startFen : v.startFen;

      // A whole game: startFen + "e2e4 e7e5 …", with SAN, a last position and clocks where there are some.
      if (typeof game === "string" && typeof v.moves === "string") {
        count.games++;
        const r = play(game, words(v.moves));
        if (r.error) return say(path, r.error);
        if (typeof v.san === "string" && v.san !== r.sans.join(" ")) say(path, "san and moves are different games");
        if (typeof v.fen === "string" && v.fen !== r.chess.fen()) say(path, `fen is not the position after the moves: ${v.fen}`);
        if (Array.isArray(v.clocksMs) && v.clocksMs.length && v.clocksMs.length !== r.sans.length) say(path, "clocksMs has another length than moves");
        if (v.turn === "w" || v.turn === "b") {
          if (v.turn !== r.chess.turn()) say(path, "wrong side to move");
          if (v.inCheck !== r.chess.inCheck()) say(path, "inCheck is wrong");
        }
        if (isObj(v.prefix) && typeof v.prefix.sans === "string" && v.prefix.sans && v.prefix.startMoveNo === 1) {
          const before = new Chess();
          for (const san of words(v.prefix.sans)) before.move(san);
          if (!same(before.fen(), game)) say(path, "the moves before the position do not lead to it");
        }
      }
      // A line: fen + uci[] + san[].
      if (typeof v.fen === "string" && strings(v.uci) && strings(v.san)) {
        count.lines++;
        const r = play(v.fen, v.uci);
        if (r.error) say(path, r.error);
        else if (r.sans.join(" ") !== v.san.join(" ")) say(path, `san is ${v.san.join(" ")}, the moves are ${r.sans.join(" ")}`);
      }
      // An opening: plies from the start position, then the position of the opening among them.
      if (isObj(v.plies) && strings(v.plies.uci) && strings(v.plies.san) && strings(v.plies.fens)) {
        count.openings++;
        const r = play(START, v.plies.uci);
        if (r.error) say(path, r.error);
        else {
          if (r.sans.join(" ") !== v.plies.san.join(" ")) say(path, "opening: san and uci differ");
          if (v.plies.fens.some((f, i) => f !== r.fens[i + 1])) say(path, "opening: a position is not the one after its move");
          if (typeof v.fen === "string" && !r.fens.includes(v.fen)) say(path, "opening: its position is not on its line");
        }
      }
      // A lesson: each step is one move further.
      if (typeof v.startFen === "string" && Array.isArray(v.steps)) {
        const chess = new Chess(v.startFen);
        for (const s of v.steps as Obj[]) {
          count.steps++;
          try {
            const m = move(chess, String(s.uci));
            if (m.san !== s.san) say(path, `lesson: ${String(s.san)} is ${m.san}`);
            if (chess.fen() !== s.fen) say(path, `lesson: wrong position after ${m.san}`);
          } catch {
            say(path, `lesson: ${String(s.uci)} is not legal`);
          }
        }
      }
      // A famous position: the score that leads to it.
      if (typeof v.fen === "string" && typeof v.prefixSans === "string" && v.prefixSans) {
        count.positions++;
        const chess = new Chess();
        for (const san of words(v.prefixSans)) chess.move(san);
        if (!same(chess.fen(), v.fen)) say(path, "prefixSans does not lead to fen");
      }
      // A card, a row, a moment of a public link: a position and the move that was played there.
      if (typeof v.fen === "string" && typeof v.playedSan === "string") {
        count.rows++;
        if (!new Chess(v.fen).moves().includes(v.playedSan)) say(path, `${v.playedSan} is not legal in ${v.fen}`);
      }
      if (typeof v.fen === "string" && Array.isArray(v.lastMove) && v.lastMove.length === 2) {
        const [from, to] = v.lastMove as [Parameters<Chess["get"]>[0], Parameters<Chess["get"]>[0]];
        const chess = new Chess(v.fen);
        const moved = chess.get(to);
        if (chess.get(from) || !moved || moved.color === chess.turn()) say(path, `lastMove ${from}${to} cannot lead to ${v.fen}`);
      }
    });
  }
  none(problems, "chess problems");
  for (const [what, n] of Object.entries(count)) assert.ok(n > 3, `only ${n} ${what} found`);
});

type Item = { itemId: string; kind: string; puzzleId: string | null; fen: string; setup: string[]; solution: string[]; accept: string[]; orient: string; theme: { key: string }; context: { playedUci: string; playedSan: string } | null };
function items(): { file: string; item: Item }[] {
  const out: { file: string; item: Item }[] = [];
  for (const { file, json } of ALL) {
    walk(json, (v) => {
      if (isObj(v) && typeof v.itemId === "string" && Array.isArray(v.solution)) out.push({ file, item: v as unknown as Item });
    });
  }
  return out;
}

test("every training item has a solution that works", () => {
  const known = new Map<string, string>();
  const dir = new URL("../../chess-fixtures/puzzles/", import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    const rows = (JSON.parse(readFileSync(new URL(f, dir), "utf8")) as { with?: [string, string, string][] }).with ?? [];
    for (const [id, fen, moves] of rows) known.set(id, `${fen} | ${moves}`);
  }
  const problems: string[] = [];
  const all = items();
  for (const { file, item } of all) {
    const say = (text: string) => problems.push(`${file} ${item.itemId}: ${text}`);
    const before = play(item.fen, item.setup);
    if (before.error) {
      say(before.error);
      continue;
    }
    const position = before.chess.fen();
    if (before.chess.turn() !== item.orient) say(`the solver plays ${before.chess.turn()}, the board shows ${item.orient}`);
    const r = play(position, item.solution);
    if (r.error) say(r.error);
    if (item.solution.length % 2 !== 1) say("the solution does not end with the solver's move");
    if (/^mate/.test(item.theme.key) && !r.chess.isCheckmate()) say(`${item.theme.key} does not end in mate`);
    for (const uci of item.accept) if (play(position, [uci]).error) say(`accepts ${uci}, which is not legal`);
    if (item.puzzleId && known.get(item.puzzleId) !== `${item.fen} | ${[...item.setup, ...item.solution].join(" ")}`) say(`puzzle ${item.puzzleId} is not the published one`);
    if (item.context) {
      const played = play(position, [item.context.playedUci]);
      if (played.sans[0] !== item.context.playedSan) say(`played ${item.context.playedSan} is ${played.sans[0]}`);
      if (item.context.playedUci === item.solution[0]) say("the move that was wrong in the game is the solution");
    }
  }
  none(problems, "bad training items");
  assert.ok(all.length > 50 && all.some((i) => i.item.puzzleId) && all.some((i) => i.item.context));
});

type Moment = { ply: number; playedUci: string; playedSan: string; bestUci: string; bestSan: string; accept: string[]; line: string; lineSan: string; winBefore: number; winAfter: number };
test("every review fits its game: evaluations, best moves, key moments", () => {
  const problems: string[] = [];
  let moments = 0;
  const reviews = ROUTE_FILES.filter((r) => /^\/api\/review\/[^/]+$/.test(r.route.path) && r.route.method === "GET" && r.answer.status === 200);
  for (const { file, answer } of reviews) {
    const d = (answer.body as { data: Obj }).data;
    const say = (text: string) => problems.push(`${file}: ${text}`);
    const g = d.game as { startFen: string; result: string };
    const ucis = words(String(d.moves));
    const { fens, chess } = play(g.startFen, ucis);
    const a = d.analysis as { evals: number[]; best: string; j: string; gradedPlies: number; totalPlies: number; accuracy: { w: number | null; b: number | null } } | null;
    if (chess.isCheckmate() && g.result !== (chess.turn() === "w" ? "0-1" : "1-0")) say(`mate, but the result is ${g.result}`);
    if (!a) continue;
    if (a.totalPlies !== ucis.length) say(`totalPlies ${a.totalPlies}, moves ${ucis.length}`);
    if (a.gradedPlies > 0 && a.evals.length !== a.gradedPlies + 1) say(`${a.evals.length} evaluations for ${a.gradedPlies} plies`);
    if (a.j.length !== a.gradedPlies) say(`${a.j.length} judgements for ${a.gradedPlies} plies`);
    const best = words(a.best);
    if (best.length !== a.gradedPlies) say(`${best.length} best moves for ${a.gradedPlies} plies`);
    best.forEach((uci, ply) => {
      if (uci !== "-" && play(String(fens[ply]), [uci]).error) say(`best move ${uci} at ply ${ply} is not legal`);
    });
    if (chess.isCheckmate() && a.gradedPlies === a.totalPlies) {
      const last = a.evals.at(-1) ?? 0;
      if (last !== (chess.turn() === "w" ? -30_000 : 30_000)) say(`mate on the board, last evaluation ${last}`);
    }
    for (const m of ((d.review as Obj | null)?.moments ?? []) as unknown as Moment[]) {
      moments++;
      const fen = String(fens[m.ply]);
      const where = `ply ${m.ply}`;
      if (ucis[m.ply] !== m.playedUci) say(`${where}: played ${m.playedUci}, the game has ${ucis[m.ply]}`);
      if (play(fen, [m.playedUci]).sans[0] !== m.playedSan) say(`${where}: playedSan ${m.playedSan}`);
      if (play(fen, [m.bestUci]).sans[0] !== m.bestSan) say(`${where}: bestSan ${m.bestSan}`);
      const line = play(fen, words(m.line));
      if (line.error) say(`${where}: ${line.error}`);
      else if (line.sans.join(" ") !== m.lineSan) say(`${where}: lineSan ${m.lineSan} is ${line.sans.join(" ")}`);
      if (words(m.line)[0] !== m.bestUci) say(`${where}: the line does not start with the best move`);
      if (!m.accept.includes(m.bestUci) || m.accept.some((uci) => play(fen, [uci]).error)) say(`${where}: accept ${m.accept.join(" ")}`);
      if (m.winAfter > m.winBefore) say(`${where}: the mistake makes the position better`);
    }
  }
  none(problems, "reviews that do not fit");
  assert.ok(reviews.length > 30 && moments > 50);
});

test("the summary page, the comparison with the legend and the PGN belong to the same game", () => {
  const problems: string[] = [];
  let checked = 0;
  for (const { route, file, answer } of ROUTE_FILES) {
    const [, ref, page] = /^\/api\/review\/([^/{]+)\/(complete|legend|pgn)$/.exec(route.path) ?? [];
    if (!ref || route.method !== "GET" || answer.status !== 200) continue;
    checked++;
    const scenario = file.split("/")[0] as string;
    const review = get(scenario, `/api/review/${ref}`);
    const game = review.game as { startFen: string; result: string };
    const { fens, sans } = play(game.startFen, words(String(review.moves)));
    const say = (text: string) => problems.push(`${file}: ${text}`);
    if (page === "pgn") {
      const chess = new Chess();
      chess.loadPgn(String(answer.body));
      if (chess.history().join(" ") !== sans.join(" ")) say("the PGN has other moves");
      if (chess.getHeaders().Result !== game.result) say(`the PGN says ${chess.getHeaders().Result}, the review ${game.result}`);
      continue;
    }
    const d = (answer.body as { data: Obj }).data;
    if (page === "complete") {
      for (const m of d.moments as { ply: number; playedSan: string; fenAfter: string }[]) if (sans[m.ply] !== m.playedSan || fens[m.ply + 1] !== m.fenAfter) say(`moment at ply ${m.ply}`);
      for (const m of d.standouts as { san: string; fenAfter: string }[]) if (!sans.some((san, i) => san === m.san && fens[i + 1] === m.fenAfter)) say(`standout ${m.san}`);
      continue;
    }
    for (const line of [d.yourLine, d.legendLine] as { uci: string; rows: { w: string | null; b: string | null }[] }[]) {
      const r = play(String(d.startFen), words(line.uci));
      const rows = line.rows.flatMap((x) => [x.w, x.b]).filter((x) => x !== null);
      if (r.error) say(r.error);
      else if (!r.sans.join(" ").startsWith(rows.join(" "))) say("the rows are not the line");
    }
    const at = d.divergence as { fenBefore: string; userUci: string | null; userSan: string | null; legendUci: string; legendSan: string } | null;
    if (at && (play(at.fenBefore, [at.legendUci]).sans[0] !== at.legendSan || (at.userUci && play(at.fenBefore, [at.userUci]).sans[0] !== at.userSan))) say("divergence");
  }
  none(problems, "pages that do not fit their game");
  assert.ok(checked > 50);
});

test("every move the coach claims to have checked exists", () => {
  // All conversations are about one game: its positions, and those of the lines the coach shows.
  const problems: string[] = [];
  const legal = new Set<string>();
  const add = (fens: readonly string[]) => fens.forEach((fen) => new Chess(fen).moves().forEach((san) => legal.add(san)));
  const review = get("member-default", `/api/review/${HERO.ref}`);
  add(play((review.game as { startFen: string }).startFen, words(String(review.moves))).fens);
  for (const { file, json } of ALL) {
    if (!/coach/.test(file)) continue;
    walk(json, (v) => {
      if (isObj(v) && typeof v.fen === "string" && strings(v.uci) && strings(v.san)) add(play(v.fen, v.uci).fens);
    });
  }
  /** "After that, Qd2 and Raf1": a plan, the member's moves in a row without the replies. */
  const planned = (fen: string, sans: readonly string[]): boolean => {
    const chess = new Chess(fen);
    const me = chess.turn();
    return sans.every((san) => {
      const [board, , castling] = chess.fen().split(" ");
      chess.load(`${board} ${me} ${castling} - 0 1`);
      if (!chess.moves().includes(san)) return false;
      chess.move(san);
      return true;
    });
  };
  let n = 0;
  for (const { file, json } of ALL) {
    const line = JSON.stringify(json).match(/"fen":"([^"]+)"/)?.[1];
    const claims = isObj(json) && Array.isArray(json.events) ? json.events.flatMap((e) => ((e as { data: { checks?: { san: string }[] } }).data.checks ?? []).map((c) => c.san)) : [];
    if (line && claims.length && planned(line, claims)) {
      n += claims.length;
      continue;
    }
    walk(json, (v, path) => {
      if (isObj(v) && typeof v.san === "string" && (/checks\[\d+\]$/.test(path) || /\.c\[\d+\]$/.test(path))) {
        n++;
        if (!legal.has(v.san)) problems.push(`${file}${path}: ${v.san}`);
      }
    });
  }
  none(problems, "moves the coach invented");
  assert.ok(n > 20);
});
