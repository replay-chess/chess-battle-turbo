// Loaded by record.mjs into the web's test runner: wraps the exported functions of a few modules.
import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";

const modules = {
  "/packages/game-core/src/client/reducer.ts": ["createClientGame", "reduceClient"],
  "/packages/game-core/src/client/viewState.ts": ["deriveViewState"],
  "/apps/web/features/play/queue/queue-machine.ts": [
    "initialModel", "queueReducer", "tcLine", "clockText", "presetClock", "rangeText", "positionShort", "positionDetail",
    "boardLabel", "colorWish", "elapsedMs", "matchRemainingMs", "countdownTotalMs", "timeRow", "announcement", "errorTitle",
    "fallbackTarget",
  ],
  "/apps/web/features/tournaments/arenaStore.ts": ["reduceArena", "needsReEmit", "shouldAutoNavigate", "matchedCountdownMs"],
  "/apps/web/features/tournaments/standings.ts": ["applyStandingsDelta", "shiftRank"],
};

// The web's server clock adds half a round trip. With even times that is a whole number, as it always is on the phone.
const clock = Date.now;
Date.now = () => 2 * Math.floor(clock() / 2);

const file = join(process.env.RC_VECTORS, `${process.pid}.jsonl`);
/** Undefined is written as the string below inside an argument list; inside an object the key is left out, as JSON does. */
const plain = (v) => (v === undefined ? "@undefined" : v === Infinity ? "@infinity" : v);
const seen = new Set();
globalThis.__rcRecord = (fn, real) => (...args) => {
  const before = args.map((a) => JSON.stringify(plain(a), jsonable));
  const result = real(...args);
  const line = `{"fn":${JSON.stringify(fn)},"args":[${before.join(",")}],"result":${JSON.stringify(plain(result), jsonable)}}\n`;
  if (!seen.has(line)) {
    seen.add(line);
    appendFileSync(file, line);
  }
  return result;
};
function jsonable(_key, v) {
  if (v instanceof Set) return [...v].sort();
  if (v instanceof Map) return Object.fromEntries(v);
  if (typeof v === "function") return undefined;
  return v;
}

registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context);
    const clean = r.url.split("?")[0];
    const names = Object.entries(modules).find(([path]) => clean.endsWith(path))?.[1];
    if (!names || context.parentURL?.includes("rc-recorded")) return r;
    return { url: `${clean}?rc-recorded`, format: "module", shortCircuit: true };
  },
  load(url, context, next) {
    if (!url.endsWith("?rc-recorded")) return next(url, context);
    const real = url.slice(0, -"?rc-recorded".length);
    const names = Object.entries(modules).find(([path]) => real.endsWith(path))[1];
    const source = [
      `export * from ${JSON.stringify(real)};`,
      `import * as real from ${JSON.stringify(real)};`,
      ...names.map((n) => `const w_${n} = real.${n} === undefined ? undefined : globalThis.__rcRecord(${JSON.stringify(n)}, real.${n});`),
      `export { ${names.map((n) => `w_${n} as ${n}`).join(", ")} };`,
    ].join("\n");
    return { format: "module", source, shortCircuit: true };
  },
});
