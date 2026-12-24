// Calibrates ladder/ladder-native.json against the web's bot ladder (docs/native/analysis/04-chess-engine-logic.md, 4.5):
// a native rung is right when it scores about 50 % against the web rung of the same number.
//
//   T="../../apps/web/node_modules/.bin/tsx calibration/calibrate.ts"      # from packages/native-engine, after `make`
//   $T sweep  --out <dir> --elo 800 --knob randomPct --values 0.2,0.25,0.3 [--games 400]
//             plays the rung with each value and prints the value that would score 50 %
//   $T verify --out <dir> [--elo 800,1000] [--minutes 20]
//             the final measurement: fresh games for every rung, then the cross-checks; --minutes stops it early
//   $T report --out <dir> [--write]            the table; --write: ladder/calibration-native.json
//
// Common options: --workers 10, --ladder <file.json>. Results go to <dir>/games.jsonl (outside the repository); a
// stopped run goes on where it was, and a rung whose knobs change needs new games.
//
// Never run it on the Oracle servers. Every budget is in nodes, so the results hold on any device.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadOpenings } from "../../../apps/web/scripts/calibrate-bots";
import { NativeEngine, PACKAGE, REPO, webEngine } from "./engines";
import { matchGames, matchKey, native, type NativeRow, Pool, type Result, type Score, scoreOf, show, type Side, web } from "./match";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    elo: { type: "string" },
    knob: { type: "string" },
    values: { type: "string" },
    games: { type: "string" },
    workers: { type: "string", default: "10" },
    ladder: { type: "string", default: path.join(PACKAGE, "ladder", "ladder-native.json") },
    minutes: { type: "string" },
    write: { type: "boolean", default: false },
  },
});
const command = positionals[0];
if (!values.out || !["sweep", "verify", "report"].includes(command ?? "")) {
  console.error("usage: calibrate.ts sweep|verify|report --out <dir>   (see the head of the file)");
  process.exit(2);
}

export interface NativeLadder {
  engine: string;
  rows: NativeRow[];
}
const ladder = JSON.parse(readFileSync(values.ladder, "utf8")) as NativeLadder;
const openings = loadOpenings();
const rowOf = (elo: number): NativeRow => {
  const row = ladder.rows.find((r) => r.elo === elo);
  if (!row) throw new Error(`no rung ${elo}`);
  return row;
};
const elos = values.elo ? values.elo.split(",").map(Number) : ladder.rows.map((r) => r.elo);

/** Final games per rung. The low rungs cost nothing; a game at 2200 takes about half a minute of Stockfish. */
const VERIFY_GAMES: Record<number, number> = { 400: 1000, 600: 1000, 800: 1000, 1000: 1000, 1200: 1000, 1400: 300, 1600: 240, 1800: 160, 2000: 120, 2200: 100 };
/** Cross-checks: against the web rungs one step away (the cheap ones only), and between neighbours of the native ladder. */
const CROSS_GAMES = (webElo: number) => (webElo <= 1200 ? 300 : webElo === 1400 ? 100 : 0);
const LADDER_GAMES = 400;
/** The first games of a match are for tuning; the final measurement starts here, with other seeds. */
const VERIFY_FROM = 100_000;

interface Match { kind: "same" | "cross" | "ladder"; elo: number; against: number; a: Side; b: Side; games: number }

function matches(rungs: readonly number[]): Match[] {
  const all = ladder.rows.map((r) => r.elo);
  const list: Match[] = rungs.map((elo) => ({ kind: "same", elo, against: elo, a: native(rowOf(elo)), b: web(elo), games: VERIFY_GAMES[elo] ?? 300 }));
  for (const elo of rungs)
    for (const against of [elo - 200, elo + 200]) if (all.includes(against) && CROSS_GAMES(against)) list.push({ kind: "cross", elo, against, a: native(rowOf(elo)), b: web(against), games: CROSS_GAMES(against) });
  for (const elo of rungs) if (all.includes(elo + 200)) list.push({ kind: "ladder", elo, against: elo + 200, a: native(rowOf(elo)), b: native(rowOf(elo + 200)), games: LADDER_GAMES });
  return list;
}
const gamesOf = (m: Match) => matchGames(m.a, m.b, openings, m.games, VERIFY_FROM);

mkdirSync(values.out, { recursive: true });
if (path.resolve(values.out).startsWith(`${REPO}${path.sep}`)) throw new Error("--out must be outside the repository");
const pool = new Pool(path.join(values.out, "games.jsonl"), command === "report" ? 0 : Number(values.workers));

// ── Sweep ───────────────────────────────────────────────────────────────────────────────────────────────────────

const KNOBS: Record<string, { x: (v: number) => number; back: (x: number) => number; set: (r: NativeRow, v: number) => NativeRow }> = {
  nodes: { x: Math.log2, back: (x) => 2 ** x, set: (r, v) => ({ ...r, nodes: v }) },
  randomPct: { x: (v) => v, back: (x) => x, set: (r, v) => ({ ...r, weaken: { ...r.weaken!, randomPct: v, altPct: Math.min(r.weaken!.altPct, Number((1 - v).toFixed(2))) } }) },
  altPct: { x: (v) => v, back: (x) => x, set: (r, v) => ({ ...r, weaken: { ...r.weaken!, altPct: v } }) },
  maxLossCp: { x: (v) => v, back: (x) => x, set: (r, v) => ({ ...r, weaken: { ...r.weaken!, maxLossCp: v } }) },
};

/** Maximum likelihood of `Elo = a + b x` over all games: the x with Elo 0, the slope b, and the Elo at any x. */
function fitLine(points: { x: number; results: Result[] }[]): { zero: number; slope: number; at: (x: number) => { elo: number; ci95: number } } {
  const mean = points.reduce((s, p) => s + p.x, 0) / points.length;
  const elo = 400 / Math.LN10;
  let a = 0;
  let b = 0;
  let variance = (_u: number) => 0;
  for (let i = 0; i < 100; i++) {
    let ga = 0, gb = 0, haa = 1e-9, hab = 0, hbb = 1e-9;
    for (const { x, results } of points) {
      const u = x - mean;
      const p = 1 / (1 + Math.exp(-(a + b * u)));
      const g = results.reduce((s, r) => s + r.score, 0) - results.length * p;
      const h = results.length * p * (1 - p);
      ga += g; gb += g * u; haa += h; hab += h * u; hbb += h * u * u;
    }
    const det = haa * hbb - hab * hab;
    const da = (ga * hbb - gb * hab) / det;
    const db = (gb * haa - ga * hab) / det;
    a += da;
    b += db;
    // Of a + b u, from the information matrix. It counts a draw as half a win and half a loss, so it is on the safe side.
    variance = (u) => (hbb - 2 * hab * u + haa * u * u) / det;
    if (Math.abs(da) + Math.abs(db) < 1e-9) break;
  }
  return { zero: mean - a / b, slope: b * elo, at: (x) => ({ elo: elo * (a + b * (x - mean)), ci95: 1.96 * elo * Math.sqrt(variance(x - mean)) }) };
}

async function sweep() {
  const knob = KNOBS[values.knob ?? ""];
  if (!knob || !values.values || elos.length !== 1) throw new Error("sweep needs --elo <one rung>, --knob nodes|randomPct|altPct|maxLossCp and --values a,b,c");
  const elo = elos[0]!;
  const points: { x: number; results: Result[] }[] = [];
  for (const v of values.values.split(",").map(Number)) {
    const row = knob.set(rowOf(elo), v);
    const results = await pool.play(matchGames(native(row), web(elo), openings, Number(values.games ?? 400)));
    points.push({ x: knob.x(v), results });
    console.log(`${elo} ${values.knob} ${v}: ${show(scoreOf(results))}  ${JSON.stringify(row)}`);
  }
  if (points.length > 1) {
    const fit = fitLine(points);
    console.log(`${elo}: 50 % at ${values.knob} ${knob.back(fit.zero).toFixed(3)} (${fit.slope.toFixed(0)} Elo per unit${values.knob === "nodes" ? ", a doubling" : ""})`);
  }
}

// ── Final measurement ───────────────────────────────────────────────────────────────────────────────────────────

async function verify() {
  const started = Date.now();
  const deadline = values.minutes ? started + Number(values.minutes) * 60_000 : Infinity;
  for (const kind of ["same", "ladder", "cross"] as const)
    for (const m of matches(elos).filter((x) => x.kind === kind)) {
      const s = scoreOf(await pool.play(gamesOf(m), { deadline }));
      console.log(`${((Date.now() - started) / 60_000).toFixed(1)} min  native ${m.elo} against ${kind === "ladder" ? "native" : "web"} ${m.against}: ${show(s)}`);
    }
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** "Within about 75 Elo" of the web rung: the same tolerance as the web's own calibration. */
const TOLERANCE = 75;

interface Setting { nodes: number; weaken: { altPct: number; maxLossCp: number; randomPct: number }; results: Result[] }

/**
 * The games a sweep played for this rung: the same lines and maxLossCp, and either other node budgets or other values
 * of randomPct (a sweep lowers altPct when the two would pass 1).
 */
function tuningOf(row: NativeRow): { knob: "nodes" | "randomPct"; settings: Setting[] } | null {
  if (!row.weaken) return null;
  const settings = new Map<string, Setting>();
  for (const r of pool.results.values()) {
    const m = /^n(\d+):(\d+)x(\d+):a([\d.]+)l(\d+)r([\d.]+) vs /.exec(r.match);
    if (!m) continue;
    const [elo, nodes, multiPv, altPct, maxLossCp, randomPct] = m.slice(1).map(Number) as [number, number, number, number, number, number];
    if (elo !== row.elo || multiPv !== row.multiPv || maxLossCp !== row.weaken.maxLossCp) continue;
    if (r.match !== matchKey(native({ elo, nodes, multiPv, weaken: { altPct, maxLossCp, randomPct } }), web(elo))) continue;
    const s = settings.get(r.match) ?? { nodes, weaken: { altPct, maxLossCp, randomPct }, results: [] };
    s.results.push(r);
    settings.set(r.match, s);
  }
  const all = [...settings.values()];
  const byNodes = all.filter((s) => s.weaken.altPct === row.weaken!.altPct && s.weaken.randomPct === row.weaken!.randomPct);
  const byRandom = all.filter((s) => s.nodes === row.nodes);
  const [knob, list] = byRandom.length > byNodes.length ? (["randomPct", byRandom] as const) : (["nodes", byNodes] as const);
  const value = (s: Setting) => (knob === "nodes" ? s.nodes : s.weaken.randomPct);
  return list.length ? { knob, settings: [...list].sort((x, y) => value(x) - value(y)) } : null;
}

/** The strength of the row itself, read from the line through all its games; null when it is not between two settings. */
function interpolate(row: NativeRow, tuning: ReturnType<typeof tuningOf>): { games: number; elo: number; ci95: number } | null {
  if (!tuning || tuning.settings.length < 2) return null;
  const x = (nodes: number, randomPct: number) => (tuning.knob === "nodes" ? Math.log2(nodes) : randomPct);
  const points = tuning.settings.map((s) => ({ x: x(s.nodes, s.weaken.randomPct), results: s.results }));
  const here = x(row.nodes, row.weaken!.randomPct);
  if (here < points[0]!.x || here > points.at(-1)!.x) return null;
  const at = fitLine(points).at(here);
  return { games: points.reduce((n, p) => n + p.results.length, 0), elo: Math.round(at.elo), ci95: Math.round(at.ci95) };
}

async function report() {
  const webScale = new Map<number, { measured: number; ci95: number }>(
    JSON.parse(readFileSync(path.join(REPO, "packages", "game-core", "src", "bot", "calibration.json"), "utf8")).rows.map((r: { shown: number; measured: number; ci95: number }) => [r.shown, r]),
  );
  const plain = (s: Score) => ({ games: s.games, wins: s.wins, draws: s.draws, losses: s.losses, score: Number(s.score.toFixed(4)), elo: Math.round(s.elo), ci95: Math.round(s.ci95) });
  const measured = matches(ladder.rows.map((r) => r.elo)).map((m) => {
    const results = gamesOf(m).flatMap((g) => pool.results.get(g.id) ?? []);
    return { m, results, score: scoreOf(results) };
  });
  const rows = ladder.rows.map((row) => {
    const same = measured.find((x) => x.m.kind === "same" && x.m.elo === row.elo)!;
    const tuning = tuningOf(row);
    const interpolated = interpolate(row, tuning);
    const finished = same.score.games >= (VERIFY_GAMES[row.elo] ?? 300);
    const best = finished ? { elo: same.score.elo, ci95: same.score.ci95 } : interpolated;
    const ofWeb = webScale.get(row.elo)!;
    return {
      elo: row.elo,
      row,
      /** measured: all final games played; interpolated: from tuning games on both sides of the row; provisional: a guess. */
      status: finished ? "measured" : interpolated ? "interpolated" : "provisional",
      /** Elo against the web rung of the same number, and whether it is inside the tolerance. */
      estimate: best && { elo: Math.round(best.elo), ci95: Math.round(best.ci95), within75: Math.abs(best.elo) <= TOLERANCE },
      finalGames: same.score.games ? plain(same.score) : null,
      tuningGames: tuning && {
        knob: tuning.knob,
        games: tuning.settings.reduce((n, t) => n + t.results.length, 0),
        settings: tuning.settings.map((t) => ({ nodes: t.nodes, weaken: t.weaken, ...plain(scoreOf(t.results)) })),
      },
      /** On the web's scale (1400 pinned): the web rung's own measurement plus the difference; the errors add up. */
      webScale: best && { measured: Math.round(ofWeb.measured + best.elo), ci95: Math.round(Math.hypot(ofWeb.ci95, best.ci95)) },
    };
  });
  const cross = measured.filter((x) => x.m.kind === "cross" && x.score.games).map((x) => ({ native: x.m.elo, web: x.m.against, expected: x.m.elo - x.m.against, ...plain(x.score) }));
  const steps = measured.filter((x) => x.m.kind === "ladder" && x.score.games).map((x) => ({ native: x.m.elo, againstNative: x.m.against, expected: -200, ...plain(x.score) }));
  console.table(rows.map((r) => ({ rung: r.elo, nodes: r.row.nodes, ...r.row.weaken, status: r.status, "elo against the web rung": r.estimate ? `${r.estimate.elo} ± ${r.estimate.ci95}` : "unknown", "final games": r.finalGames?.games ?? 0, "tuning games": r.tuningGames?.games ?? 0 })));
  if (cross.length) console.table(cross);
  if (steps.length) console.table(steps);
  if (!values.write) return;
  const engine = await NativeEngine.start();
  if (engine.version !== ladder.engine) throw new Error(`the ladder is for ${ladder.engine}, the binary is ${engine.version}`);
  engine.close();
  let scale: unknown;
  try {
    const { nativeGo, webGo, rows: scaleRows } = JSON.parse(readFileSync(path.join(values.out!, "scale.json"), "utf8"));
    scale = { note: "calibration/scale.ts: Stockfish centipawns = factor x rc-uci centipawns; 1.0 is the goal", nativeGo, webGo, rows: scaleRows };
  } catch {
    scale = null;
  }
  const file = path.join(PACKAGE, "ladder", "calibration-native.json");
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        engine: ladder.engine,
        opponent: `${webEngine().build}, the rungs of packages/game-core/src/bot/strength.ts`,
        date: new Date().toISOString().slice(0, 10),
        method:
          "Native rungs play the web rung of the same number from the 50 openings of packages/chess-fixtures/calibration/openings.epd, both colours, with the move choice, resignation (three searches above 1000 cp) and 200-ply limit of apps/web/scripts/calibrate-bots.ts. elo is the native side's advantage, ci95 half of its 95 % interval; the goal is 0 within 75.",
        status: {
          measured: "all final games were played with exactly this row, after tuning, with fresh seeds",
          interpolated: "no final games; the estimate is a line (Elo against randomPct, or against log2 of the nodes) through tuning games on both sides of this row",
          provisional: "too few games for an estimate; the row is a guess",
        },
        rows,
        crossChecks: cross,
        nativeSteps: steps,
        centipawnScale: scale,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`wrote ${path.relative(REPO, file)}`);
}

await (command === "sweep" ? sweep() : command === "verify" ? verify() : report());
pool.close();
process.exit(0);
