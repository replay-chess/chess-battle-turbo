// Phase 11 switches (phase-11 plan §7.10, D15; interface check R0.1). Client-safe data: no imports, no env reads.
//
// These four are NOT PostHog flags: static marketing pages cannot be evaluated per visitor, and the auth kill switch
// must work without PostHog. They are listed here, every column `false`, so the registry tests, FLAGS_OVERRIDE parsing
// and the `flags-off` project know their names, and so that `flagFromMe()` never reads one as on by accident. A
// PostHog flag of the same key must never be created. The values that take effect come from:
//   public-v3  NEXT_PUBLIC_PUBLIC_V3=on     (deploy-scoped; read only through lib/p11/switches.ts PUBLIC_V3)
//   consent    NEXT_PUBLIC_CONSENT_BAR=on   (deploy-scoped; lib/p11/switches.ts CONSENT_BAR)
//   pwa-v3     NEXT_PUBLIC_PWA_V3=on        (deploy-scoped; lib/p11/switches.ts PWA_V3)
//   auth-v3    Edge Config `replay-ops`.flags.auth_custom_flows (runtime kill switch, ≤ 300 s; lib/system/ops.ts
//              getOps().flags.auth_custom_flows; false when Edge Config has no value)
// All off (the default) = the dev site exactly as before Phase 11; legacy files stay until the post-flip cleanup.

export const P11_FLAGS = {
  /**
   * Off: today's marketing pages, root providers, error/404/500/global pages and SEO metadata. On: the v3 marketing
   * site in app/(marketing), the provider split (no Clerk/TanStack on static pages), the new error pages.
   */
  "public-v3": { default: { dev: false, test: false, production: false, local: false } },
  /** Off: today's telemetry exactly (PostHog and GA as before). On: the consent bar; PostHog/Replay load only after consent. */
  consent: { default: { dev: false, test: false, production: false, local: false } },
  /** Off: today's service worker and install/update UI. On: the P11 worker, `/offline`, per-user page cache, prompts. */
  "pwa-v3": { default: { dev: false, test: false, production: false, local: false } },
  /** Off: the prebuilt Clerk `<SignIn>` / `<SignUp>` on /sign-in and /sign-up. On: the custom auth flows. */
  "auth-v3": { default: { dev: false, test: false, production: false, local: false } },
} as const;

/** The env variable or Edge Config key that really switches each entry (not PostHog). */
export const P11_SWITCH_SOURCES = {
  "public-v3": { kind: "deploy", env: "NEXT_PUBLIC_PUBLIC_V3" },
  consent: { kind: "deploy", env: "NEXT_PUBLIC_CONSENT_BAR" },
  "pwa-v3": { kind: "deploy", env: "NEXT_PUBLIC_PWA_V3" },
  "auth-v3": { kind: "ops", edgeConfig: "flags.auth_custom_flows" },
} as const satisfies Record<keyof typeof P11_FLAGS, { kind: "deploy"; env: string } | { kind: "ops"; edgeConfig: string }>;
