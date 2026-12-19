// The Phase 13 launch switch and production rollout in the flag registry (phase-13 plan §2.4, §7.10, D10; interface
// check R1, AD-5): `launch-edge` is never on by default, the rollout touches the production column only and only with
// NEXT_PUBLIC_LAUNCH_EDGE=on, and the lists stay equal to package D1's launch/variant files.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { defaultFlag, defaultFlags, FLAG_KEYS, FLAG_REGISTRIES, FLAGS, flagFromMe, type FlagEnv, type FlagKey } from "./index";
import { launchVariantOfBuild } from "../../../config/build/launch-variant.mjs";
import {
  launchEdgeOn,
  P13_FLAGS,
  P13_LAUNCH_VARIANT,
  P13_LAUNCH_VARIANTS,
  launchVariantOf,
  P13_NEVER_ROLLED_OUT,
  P13_PRODUCTION_ROLLOUT,
  P13_SWITCH_SOURCES,
  p13ProductionRollout,
} from "./p13";

const REPO = join(import.meta.dirname, "..", "..", "..", "..", "..");
const ENVS = ["dev", "test", "production", "local"] as const satisfies readonly FlagEnv[];
/** Keys a later phase registers (Phase 12, interface check AD-5): allowed in a rollout list although not in FLAGS yet. */
const LATER_PHASE_KEYS = ["tournaments-v3", "admin-v3"];

/** The registry's own column, i.e. what `defaultFlag` answered before Phase 13 for every env. */
function rawColumn(env: FlagEnv): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const key of FLAG_KEYS) out[key] = FLAGS[key].default[env];
  return out;
}

type RegistryModule = typeof import("./index");

/** A fresh instance of ./index.ts evaluated with NEXT_PUBLIC_LAUNCH_EDGE set as given (the value is read at import). */
async function registryWith(launchEdge: string | undefined, tag: string): Promise<RegistryModule> {
  const saved = process.env.NEXT_PUBLIC_LAUNCH_EDGE;
  if (launchEdge === undefined) delete process.env.NEXT_PUBLIC_LAUNCH_EDGE;
  else process.env.NEXT_PUBLIC_LAUNCH_EDGE = launchEdge;
  try {
    return (await import(new URL(`./index.ts?p13=${tag}`, import.meta.url).href)) as RegistryModule;
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_LAUNCH_EDGE;
    else process.env.NEXT_PUBLIC_LAUNCH_EDGE = saved;
  }
}

test("P13 switch: launch-edge is registered once, false in every env, and reads off without a viewer", () => {
  assert.deepEqual(Object.keys(P13_FLAGS), ["launch-edge"]);
  assert.equal(FLAG_REGISTRIES.p13, P13_FLAGS);
  assert.ok(FLAG_KEYS.includes("launch-edge"));
  for (const env of ENVS) assert.equal(FLAGS["launch-edge"].default[env], false, `launch-edge.${env}`);
  assert.equal(flagFromMe(null, "launch-edge", "production"), false);
  assert.equal(flagFromMe({ flags: {} }, "launch-edge", "dev"), false);
});

test("P13 switch: names its real source, the deploy-scoped NEXT_PUBLIC_LAUNCH_EDGE (on only for `on`)", () => {
  assert.deepEqual(P13_SWITCH_SOURCES, { "launch-edge": { kind: "deploy", env: "NEXT_PUBLIC_LAUNCH_EDGE" } });
  assert.equal(launchEdgeOn("on"), true);
  for (const value of [undefined, "", "off", "ON", "1", "true", " on"]) assert.equal(launchEdgeOn(value), false, String(value));
});

test("rollout lists: plan §2.4 / §7.10 (full; early = full without P12; launch-a) + analysis-redirect (P13-D27), never a forbidden key", () => {
  assert.deepEqual(P13_LAUNCH_VARIANTS, ["full", "early", "launch-a"]);
  assert.deepEqual([...P13_PRODUCTION_ROLLOUT.full], [
    "shell-v3", "live-protocol-v2", "game-v3", "review-v3", "analysis-redirect", "import-v3", "onboarding-v3", "train", "home", "weakness",
    "coach", "learn-v3", "play-hub-v3", "account-v3", "tournaments-v3", "admin-v3",
  ]);
  assert.deepEqual(
    [...P13_PRODUCTION_ROLLOUT.early],
    P13_PRODUCTION_ROLLOUT.full.filter((k) => !LATER_PHASE_KEYS.includes(k)),
  );
  assert.deepEqual([...P13_PRODUCTION_ROLLOUT["launch-a"]], [
    "shell-v3", "live-protocol-v2", "game-v3", "review-v3", "analysis-redirect", "import-v3", "onboarding-v3", "train", "home", "coach", "account-v3",
  ]);
  // Plan §1: old /analysis/<ref> bookmarks land on /review/<ref> in one 308 in every variant (P3's flag; P13-D27).
  for (const variant of P13_LAUNCH_VARIANTS) assert.ok(P13_PRODUCTION_ROLLOUT[variant].includes("analysis-redirect" as never), variant);
  const never: readonly string[] = P13_NEVER_ROLLED_OUT;
  for (const variant of P13_LAUNCH_VARIANTS) {
    const list: readonly string[] = P13_PRODUCTION_ROLLOUT[variant];
    assert.equal(new Set(list).size, list.length, `${variant}: duplicate key`);
    for (const key of list) {
      assert.equal(never.includes(key), false, `${variant} rolls out ${key}`);
      assert.ok(FLAG_KEYS.includes(key as FlagKey) || LATER_PHASE_KEYS.includes(key), `${variant}: unknown key ${key}`);
    }
  }
  // P11's deploy switches and the launch switch are never in a rollout (they have their own env names).
  for (const key of ["public-v3", "consent", "pwa-v3", "auth-v3", "launch-edge", "review-lapsed-read", "analysis-live-prewarm", "csp-enforce"]) {
    assert.ok(never.includes(key), key);
  }
});

test("rollout lists and the selected variant equal launch/variant.json and launch/variants/*.json (D1) when present", () => {
  const selectedFile = join(REPO, "launch", "variant.json");
  if (existsSync(selectedFile)) {
    const selected = JSON.parse(readFileSync(selectedFile, "utf8")) as { variant?: unknown };
    assert.equal(selected.variant, launchVariantOfBuild({}, REPO), "the build reads launch/variant.json");
  } else {
    // Fallback while D1's files are absent: the branch ships `early` (Phase 12 not merged, interface check §3).
    assert.equal(P13_LAUNCH_VARIANT, "early");
  }
  for (const variant of P13_LAUNCH_VARIANTS) {
    const file = join(REPO, "launch", "variants", `${variant}.json`);
    if (!existsSync(file)) continue; // fallback: the plan's lists, asserted verbatim above
    const flags = (JSON.parse(readFileSync(file, "utf8")) as { flags?: unknown }).flags;
    assert.ok(Array.isArray(flags), `${variant}.json: flags[] missing`);
    assert.deepEqual(
      [...(flags as string[])].sort(),
      [...P13_PRODUCTION_ROLLOUT[variant]].sort(),
      `launch/variants/${variant}.json flags[] and P13_PRODUCTION_ROLLOUT.${variant} differ: change both`,
    );
  }
});

test("p13ProductionRollout: empty unless the switch is exactly `on`; then the variant's list", () => {
  for (const value of [undefined, "", "off", "1", "true", "ON"]) assert.equal(p13ProductionRollout(value).size, 0, String(value));
  for (const variant of P13_LAUNCH_VARIANTS) {
    assert.deepEqual([...p13ProductionRollout("on", variant)], [...P13_PRODUCTION_ROLLOUT[variant]]);
  }
  assert.deepEqual([...p13ProductionRollout("on")], [...P13_PRODUCTION_ROLLOUT[P13_LAUNCH_VARIANT]]);
});

test("switch off (every unit/e2e run and the dev site): defaultFlags equals the registry columns, all four envs", async () => {
  // This process: NEXT_PUBLIC_LAUNCH_EDGE is not set by the unit runner.
  if (process.env.NEXT_PUBLIC_LAUNCH_EDGE === undefined) {
    for (const env of ENVS) assert.equal(JSON.stringify(defaultFlags(env)), JSON.stringify(rawColumn(env)), env);
  }
  const off = await registryWith(undefined, "off");
  for (const env of ENVS) assert.equal(JSON.stringify(off.defaultFlags(env)), JSON.stringify(rawColumn(env)), env);
  const offValue = await registryWith("off", "off-value");
  for (const env of ENVS) assert.equal(JSON.stringify(offValue.defaultFlags(env)), JSON.stringify(rawColumn(env)), env);
});

test("switch on: dev, test and local byte-identical to before; production has the variant's flags on, nothing else changed", async () => {
  const on = await registryWith("on", "on");
  for (const env of ["dev", "test", "local"] as const) {
    assert.equal(JSON.stringify(on.defaultFlags(env)), JSON.stringify(rawColumn(env)), `${env} changed`);
  }
  const prod = on.defaultFlags("production");
  const rollout: readonly string[] = P13_PRODUCTION_ROLLOUT[P13_LAUNCH_VARIANT];
  assert.deepEqual(Object.keys(prod), FLAG_KEYS, "same keys, same order; unknown rollout keys are not added (AD-5)");
  for (const key of FLAG_KEYS) {
    const expected = rollout.includes(key) ? true : FLAGS[key].default.production;
    assert.equal(prod[key], expected, key);
  }
  // The launched surfaces of the selected variant are on, the never-list keeps its column.
  for (const key of ["shell-v3", "game-v3", "review-v3", "home", "coach", "account-v3"] as const) assert.equal(prod[key], true, key);
  for (const key of ["review-lapsed-read", "analysis-live-prewarm", "public-v3", "consent", "pwa-v3", "auth-v3", "launch-edge"] as const) {
    assert.equal(prod[key], FLAGS[key].default.production, key);
  }
  // Keys registered by a later phase are ignored until they exist (AD-5): the early list has none, the full one has two.
  for (const key of LATER_PHASE_KEYS) assert.equal(Object.prototype.hasOwnProperty.call(prod, key), FLAG_KEYS.includes(key as FlagKey));
  // flagFromMe falls back to the same production default.
  assert.equal(on.flagFromMe(null, "shell-v3", "production"), true);
  assert.equal(on.flagFromMe({ flags: { "shell-v3": false } }, "shell-v3", "production"), false, "PostHog / the viewer still win");
});

test("defaultFlag is the single place the production override applies", () => {
  for (const key of FLAG_KEYS) {
    for (const env of ["dev", "test", "local"] as const) assert.equal(defaultFlag(key, env), FLAGS[key].default[env], `${key}.${env}`);
  }
});

test("the variant is configuration: RC_LAUNCH_VARIANT, else launch/variant.json, else early; unknown fails the build (verify-1 F14)", () => {
  const fromFile = launchVariantOfBuild({}, REPO);
  assert.ok((P13_LAUNCH_VARIANTS as readonly string[]).includes(fromFile));
  assert.equal(launchVariantOfBuild({ RC_LAUNCH_VARIANT: "full" }, REPO), "full", "the env override wins");
  assert.equal(launchVariantOfBuild({}, join(REPO, "no-such-dir")), "early", "no file: the branch default");
  assert.throws(() => launchVariantOfBuild({ RC_LAUNCH_VARIANT: "fullest" }, REPO), /unknown launch variant "fullest"/);
  assert.equal(launchVariantOf("full"), "full");
  assert.equal(launchVariantOf("launch-a"), "launch-a");
  assert.equal(launchVariantOf(undefined), P13_LAUNCH_VARIANT);
  assert.equal(launchVariantOf("nope"), P13_LAUNCH_VARIANT);
  // a different variant really changes the rollout the registry would apply
  assert.ok(p13ProductionRollout("on", launchVariantOf("full")).has("tournaments-v3"));
  assert.ok(!p13ProductionRollout("on", launchVariantOf("early")).has("tournaments-v3"));
});
