/* global process */
// The launch variant a build uses (phase-13 plan D20, §7.10; verify-1 plan-completeness F14: the variant is chosen by
// configuration, not by a code edit). next.config.js inlines the result as `process.env.RC_LAUNCH_VARIANT` (its `env`
// option), read by lib/flags/registry/index.ts (the production rollout) and lib/launch/legacy-tombstones.ts (which legacy
// prefixes the rollout retires). Preflight P24 calls the same function, so the build and the checks cannot disagree.
//
// Source, in order: the RC_LAUNCH_VARIANT environment variable (an explicit override for one build), else
// `REPO/launch/variant.json` `{ "variant": … }` (package D1's file: the owner's switch to `full` at T−21 d is one edit
// there), else `full` (Phase 12 is merged: AD-3, the Phase 13 merge onto dev switched the file and this fallback from
// `early`). An unknown value fails the build.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LAUNCH_VARIANTS = ["full", "early", "launch-a"];
export const LAUNCH_VARIANT_FALLBACK = "full";
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [root] the repository root (tests)
 * @returns {"full" | "early" | "launch-a"}
 */
export function launchVariantOfBuild(env = process.env, root = REPO) {
  const fromEnv = (env.RC_LAUNCH_VARIANT ?? "").trim();
  let id = fromEnv;
  let source = "RC_LAUNCH_VARIANT";
  if (!id) {
    const file = path.join(root, "launch", "variant.json");
    source = "launch/variant.json";
    id = existsSync(file) ? String(JSON.parse(readFileSync(file, "utf8")).variant ?? "") : LAUNCH_VARIANT_FALLBACK;
  }
  if (!LAUNCH_VARIANTS.includes(id)) throw new Error(`${source} names an unknown launch variant "${id}" (one of ${LAUNCH_VARIANTS.join(", ")})`);
  return /** @type {"full" | "early" | "launch-a"} */ (id);
}
