// Records what the web's own reducers answer, so that the Kotlin ports can be compared with them call by call.
//
//   node vectors/record.mjs          (from apps/android/core/realtime, after `pnpm install` at the root)
//
// It runs the web's unit tests with every reducer wrapped: each distinct call is written with its input and its answer to
// src/test/resources/vectors/<name>.json.gz. Nothing in the web packages is changed. Run it again after a reducer changed.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../../..");
const out = resolve(here, "../src/test/resources/vectors");

/** name of the vector file → where the tests run and which of them */
const suites = {
  game: [
    ["packages/game-core", ["test/client-reducer.test.ts", "test/viewState.test.ts"]],
    ["apps/web", ["features/game/live/useGameSocket.test.ts"]],
  ],
  queue: [["apps/web", ["features/play/queue/queue-machine.test.ts"]]],
  arena: [["apps/web", [
    "features/tournaments/arenaStore.test.ts",
    "features/tournaments/standings.test.ts",
    "features/tournaments/useTournamentRoom.test.ts",
  ]]],
};

for (const [name, runs] of Object.entries(suites)) {
  const dir = mkdtempSync(join(tmpdir(), "rc-vectors-"));
  for (const [cwd, tests] of runs) {
    const r = spawnSync("npx", ["tsx", "--import", join(here, "hooks.mjs"), "--test", ...tests], {
      cwd: join(root, cwd),
      env: { ...process.env, RC_VECTORS: dir, TZ: "UTC" },
      encoding: "utf8",
    });
    if (r.status !== 0) {
      process.stderr.write(r.stdout + r.stderr);
      throw new Error(`${name}: the web tests failed`);
    }
  }
  // Every value once; calls name them by index.
  const values = [];
  const index = new Map();
  const at = (v) => {
    const key = JSON.stringify(v);
    if (!index.has(key)) index.set(key, values.push(v) - 1);
    return index.get(key);
  };
  const calls = new Map();
  for (const file of readdirSync(dir).sort()) {
    for (const line of readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean)) {
      const c = JSON.parse(line);
      const call = { fn: c.fn, args: c.args.map(at), result: at(c.result) };
      calls.set(JSON.stringify(call), call);
    }
  }
  rmSync(dir, { recursive: true });
  const body = JSON.stringify({ values, calls: [...calls.values()] });
  writeFileSync(join(out, `${name}.json.gz`), gzipSync(body, { level: 9 }));
  const per = {};
  for (const c of calls.values()) per[c.fn] = (per[c.fn] ?? 0) + 1;
  console.log(name, per, `${values.length} values, ${(body.length / 1e6).toFixed(1)} MB`);
}
