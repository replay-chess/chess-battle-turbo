// Flag registry (plan §7.10). Client-safe: imported by lib/flags/index.ts (server) and lib/flags/client.ts.
// Client code imports types and the pure helpers below; it never evaluates PostHog.

import { P01_FLAGS } from "./p01";
import { P02_FLAGS } from "./p02";
import { P03_FLAGS } from "./p03";
import { P04_FLAGS } from "./p04";
import { P05_FLAGS } from "./p05";
import { P06_FLAGS } from "./p06";
import { P07_FLAGS } from "./p07";
import { P08_FLAGS } from "./p08";
import { P09_FLAGS } from "./p09";
import { P10_FLAGS } from "./p10";
import { P11_FLAGS } from "./p11";
import { P12_FLAGS } from "./p12";
import { launchVariantOf, P13_FLAGS, p13ProductionRollout } from "./p13";

/** Every phase file, in phase order. `flags.test.ts` asserts no key appears in two of them. */
export const FLAG_REGISTRIES = { p01: P01_FLAGS, p02: P02_FLAGS, p03: P03_FLAGS, p04: P04_FLAGS, p05: P05_FLAGS, p06: P06_FLAGS, p07: P07_FLAGS, p08: P08_FLAGS, p09: P09_FLAGS, p11: P11_FLAGS, p10: P10_FLAGS, p12: P12_FLAGS, p13: P13_FLAGS } as const;

export const FLAGS = { ...P01_FLAGS, ...P02_FLAGS, ...P03_FLAGS, ...P04_FLAGS, ...P05_FLAGS, ...P06_FLAGS, ...P07_FLAGS, ...P08_FLAGS, ...P09_FLAGS, ...P11_FLAGS, ...P10_FLAGS, ...P12_FLAGS, ...P13_FLAGS } as const;

export type FlagKey = keyof typeof FLAGS;
export type FlagEnv = "dev" | "test" | "production" | "local";
export type FlagValues = Record<FlagKey, boolean>;

export const FLAG_KEYS = Object.keys(FLAGS) as FlagKey[];

export function isFlagKey(key: string): key is FlagKey {
  return Object.prototype.hasOwnProperty.call(FLAGS, key);
}

/**
 * The column of `default` that applies. `NEXT_PUBLIC_APP_ENV` is "dev" | "test" | "production" on deployed
 * builds; unset is a local `next dev` (or a unit test). Fails closed: an unknown value, or unset in a
 * production Node build, reads the production column.
 */
export function flagEnv(
  appEnv: string | undefined = process.env.NEXT_PUBLIC_APP_ENV,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): FlagEnv {
  if (appEnv === "dev" || appEnv === "test" || appEnv === "production") return appEnv;
  if (!appEnv && nodeEnv !== "production") return "local";
  return "production";
}

/**
 * P13 (phase-13 plan §7.10, D10; ./p13.ts): with NEXT_PUBLIC_LAUNCH_EDGE=on the selected launch variant's rollout flags
 * default to on in the `production` column only; dev, test and local never change. Read once, as a literal (inlined).
 */
const P13_PRODUCTION_ON = p13ProductionRollout(process.env.NEXT_PUBLIC_LAUNCH_EDGE, launchVariantOf(process.env.RC_LAUNCH_VARIANT));

export function defaultFlag(key: FlagKey, env: FlagEnv): boolean {
  if (env === "production" && P13_PRODUCTION_ON.has(key)) return true;
  return FLAGS[key].default[env];
}

export function defaultFlags(env: FlagEnv): FlagValues {
  const out = {} as FlagValues;
  for (const key of FLAG_KEYS) out[key] = defaultFlag(key, env);
  return out;
}

/**
 * The flag value a client reads from the viewer payload (`qk.me()` data, `MeData.flags`).
 * No viewer (signed out, or the cache not seeded yet) or a key the server did not ship → registry default.
 */
export function flagFromMe(
  me: { flags?: Record<string, boolean> | null } | null | undefined,
  key: FlagKey,
  env: FlagEnv,
): boolean {
  const value = me?.flags?.[key];
  return typeof value === "boolean" ? value : defaultFlag(key, env);
}
