// Phase 11 deploy switches (P11 interface check R0.1; phase-11 plan §7.10, D15). The ONLY module that reads them.
//
// Three deploy-scoped switches, all OFF unless the build sets the exact value "on":
// - NEXT_PUBLIC_PUBLIC_V3   the v3 marketing pages and chrome, the provider split (D2), the error/404/500/global
//                           pages, SEO metadata and the landing JSON-LD;
// - NEXT_PUBLIC_CONSENT_BAR the consent bar and consent-gated PostHog/Replay (off = today's telemetry exactly);
// - NEXT_PUBLIC_PWA_V3      the service-worker rewrite, /offline, the per-user page cache, the install and update
//                           prompts and the offline chip's "Back online".
//
// They are build-time constants (`next build` inlines NEXT_PUBLIC_* in client and server code), so a static page
// picks its variant at build time and each build compiles one tree. They are NOT PostHog flags: a static page cannot
// be evaluated per visitor. The runtime auth kill switch `auth-v3` (Edge Config `replay-ops.flags.auth_custom_flows`,
// default false) is server-only and lives in ./auth-v3.server.ts, so this file stays safe to import from client code.
// next.config.js cannot import TypeScript: config/build/p11.mjs applies the same rule (`p11SwitchesOf`), and
// switches.test.ts checks the two agree.

/** The exact value that turns a switch on. Anything else (unset, "1", "true", "ON") is off. */
export const SWITCH_ON = "on";

export type P11Switches = {
  publicV3: boolean;
  consentBar: boolean;
  pwaV3: boolean;
};

/** The rule, for tests and tools that hold an env object. Production code reads the constants below. */
export function p11SwitchesOf(
  env: Record<string, string | undefined>,
): P11Switches {
  return {
    publicV3: env.NEXT_PUBLIC_PUBLIC_V3 === SWITCH_ON,
    consentBar: env.NEXT_PUBLIC_CONSENT_BAR === SWITCH_ON,
    pwaV3: env.NEXT_PUBLIC_PWA_V3 === SWITCH_ON,
  };
}

// Each name is spelled out (not read through p11SwitchesOf(process.env)): Next only inlines a literal
// `process.env.NEXT_PUBLIC_X`, and the inlined `false` is what lets the bundler drop the other variant.

/** v3 marketing site, provider split, error pages, SEO metadata. */
export const PUBLIC_V3: boolean =
  process.env.NEXT_PUBLIC_PUBLIC_V3 === SWITCH_ON;
/** Consent bar and consent-gated client telemetry. */
export const CONSENT_BAR: boolean =
  process.env.NEXT_PUBLIC_CONSENT_BAR === SWITCH_ON;
/** Service-worker rewrite, offline page, install and update prompts. */
export const PWA_V3: boolean = process.env.NEXT_PUBLIC_PWA_V3 === SWITCH_ON;

/**
 * A switch read when a server request runs (FIX-1, verify-1 security F1). In a build it is the same inlined constant as
 * above (Next inlines the literal `process.env.NEXT_PUBLIC_*`); under node:test it is read when called, so a contract
 * test can serve the route with its switch on and prove the 404 with it off.
 */
export function switchOnNow(name: keyof P11Switches): boolean {
  switch (name) {
    case "publicV3":
      return process.env.NEXT_PUBLIC_PUBLIC_V3 === SWITCH_ON;
    case "consentBar":
      return process.env.NEXT_PUBLIC_CONSENT_BAR === SWITCH_ON;
    case "pwaV3":
      return process.env.NEXT_PUBLIC_PWA_V3 === SWITCH_ON;
  }
}
