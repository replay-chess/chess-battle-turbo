// Phase 13 launch switch and the launch's production flag defaults (phase-13 plan §2.4, §7.10, D10; interface check
// R1, AD-5). Client-safe data: no imports, no env reads (./index.ts reads the switch once, as a literal Next inlines).
//
// `launch-edge` is NOT a PostHog flag. Like P11's deploy switches it is listed here, every column `false`, so the
// registry tests, FLAGS_OVERRIDE parsing and the flags-off project know its name and `flagFromMe()` never reads it as
// on by accident; a PostHog flag of the same key must never be created. What really switches it:
//   launch-edge  NEXT_PUBLIC_LAUNCH_EDGE=on  (deploy-scoped, inlined at build) — the P13 middleware rules (prelaunch gate,
//                non-canonical noindex, legacy tombstones), the legacy service-worker eviction, the one-time
//                legacy-storage migration, the welcome toast, and the production rollout below.
//
// Production rollout (D10): with the switch on, every flag of the selected variant's `flags[]` defaults to ON in the
// `production` column only (a PostHog outage then cannot hide a launched surface). The dev, test and local columns are
// never touched (p13.test.ts proves them byte-identical with the switch on and off). Keys absent from the registry
// are ignored (AD-5; Phase 12's `tournaments-v3` / `admin-v3` are registered since the Phase 13 merge onto dev). Never rolled out here:
// `review-lapsed-read` (B26, default off), `analysis-live-prewarm` (P3 stretch), `csp-enforce` (report-only for 7 days),
// P11's deploy switches (they have their own env names) and `launch-edge` itself.
//
// `analysis-redirect` (P3 H3, phase-03 plan §7.2 R1) is rolled out in every variant although plan §7.10 does not name it:
// plan §1 promises "old bookmarks keep working: /analysis/* → /review/*" in one 308, and the legacy /analysis page
// still answers 200 while the flag is off (P3's H4 removal of that page never landed). Found by INTEGRATE-FULL's owner
// row 6 on the rehearsed data (decision P13-D27).
//
// The lists mirror `REPO/launch/variants/<variant>.json` `flags[]` and the selected variant mirrors
// `REPO/launch/variant.json` (package D1's files); p13.test.ts fails when they differ, so the owner's switch to `full` at
// T−21 d (OD-21) is one edit in each place. While those files are absent the lists are plan §2.4 / §7.10 verbatim.

export const P13_FLAGS = {
  /** Off: the dev site exactly as before Phase 13. On (production and the `launch` preview only): see above. */
  "launch-edge": { default: { dev: false, test: false, production: false, local: false } },
} as const;

/** The env variable that really switches each entry (not PostHog). */
export const P13_SWITCH_SOURCES = {
  "launch-edge": { kind: "deploy", env: "NEXT_PUBLIC_LAUNCH_EDGE" },
} as const satisfies Record<keyof typeof P13_FLAGS, { kind: "deploy"; env: string }>;

/** The launch variants (D20; `launch/variants/{full,early,launch-a}.json`). */
export const P13_LAUNCH_VARIANTS = ["full", "early", "launch-a"] as const;
export type P13LaunchVariant = (typeof P13_LAUNCH_VARIANTS)[number];

/**
 * The variant when none is given. The build's variant comes from configuration (config/build/launch-variant.mjs:
 * RC_LAUNCH_VARIANT, else `launch/variant.json`), inlined as `process.env.RC_LAUNCH_VARIANT` and read in ./index.ts;
 * switching to `full` is one edit of launch/variant.json, no code change (verify-1 plan-completeness F14).
 */
export const P13_LAUNCH_VARIANT: P13LaunchVariant = "full";

/**
 * The production rollout of a deployment: the variant's flags with the switch on, in production only (the registry's
 * production column; dev, test and local never change). For the code that retires legacy surfaces with the rollout
 * (lib/launch/legacy-tombstones.ts, lib/storage/migrate.ts). `env` holds the inlined values.
 */
export function productionRolloutOf(env: Readonly<Record<string, string | undefined>>): ReadonlySet<string> {
  if ((env.NEXT_PUBLIC_APP_ENV ?? "").trim() !== "production") return new Set();
  return p13ProductionRollout(env.NEXT_PUBLIC_LAUNCH_EDGE, launchVariantOf(env.RC_LAUNCH_VARIANT));
}

/** A configured variant id, or the default for anything else (the build already refused an unknown value). */
export function launchVariantOf(value: string | undefined): P13LaunchVariant {
  return (P13_LAUNCH_VARIANTS as readonly string[]).includes(value ?? "") ? (value as P13LaunchVariant) : P13_LAUNCH_VARIANT;
}

/** Flags at 100 % in production per variant (plan §2.4 "Flags at 100 %", §7.10). Early = full without Phase 12's two. */
export const P13_PRODUCTION_ROLLOUT = {
  full: [
    "shell-v3",
    "live-protocol-v2",
    "game-v3",
    "review-v3",
    "analysis-redirect",
    "import-v3",
    "onboarding-v3",
    "train",
    "home",
    "weakness",
    "coach",
    "learn-v3",
    "play-hub-v3",
    "account-v3",
    "tournaments-v3",
    "admin-v3",
  ],
  early: [
    "shell-v3",
    "live-protocol-v2",
    "game-v3",
    "review-v3",
    "analysis-redirect",
    "import-v3",
    "onboarding-v3",
    "train",
    "home",
    "weakness",
    "coach",
    "learn-v3",
    "play-hub-v3",
    "account-v3",
  ],
  "launch-a": [
    "shell-v3",
    "live-protocol-v2",
    "game-v3",
    "review-v3",
    "analysis-redirect",
    "import-v3",
    "onboarding-v3",
    "train",
    "home",
    "coach",
    "account-v3",
  ],
} as const satisfies Record<P13LaunchVariant, readonly string[]>;

/** Keys the production rollout must never contain (asserted by p13.test.ts, whatever the variant files say). */
export const P13_NEVER_ROLLED_OUT = [
  "review-lapsed-read",
  "analysis-live-prewarm",
  "csp-enforce",
  "public-v3",
  "consent",
  "pwa-v3",
  "auth-v3",
  "launch-edge",
] as const;

/** The launch switch is on only for the exact value `on` (as P11's deploy switches). */
export function launchEdgeOn(value: string | undefined): boolean {
  return value === "on";
}

/**
 * The keys whose `production` default the launch turns on: the selected variant's rollout when the switch is on,
 * nothing otherwise. The caller applies it to registry keys only (unknown keys are ignored, AD-5).
 */
export function p13ProductionRollout(
  launchEdge: string | undefined,
  variant: P13LaunchVariant = P13_LAUNCH_VARIANT,
): ReadonlySet<string> {
  if (!launchEdgeOn(launchEdge)) return new Set();
  const never: readonly string[] = P13_NEVER_ROLLED_OUT;
  return new Set(P13_PRODUCTION_ROLLOUT[variant].filter((key) => !never.includes(key)));
}
