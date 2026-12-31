/**
 * P10 (phase-10 plan §12.8; verify-2 B1): whether `account-v3` is on for the server under test, read the way
 * playwright.config.ts reads it (P10_FLAGS_ON): withP4Flags() turns it on for every e2e server unless the run's
 * FLAGS_OVERRIDE says `account-v3:off` (the flags-off project, P10_FLAGS=off) or a remote site declares it off
 * (E2E_ACCOUNT_V3=off). Earlier phases' specs that assert behaviour P10 changes behind the flag branch on it, so they
 * test today's behaviour with the flag off and P10's with it on.
 */
export const ACCOUNT_V3_ON = !/(?:^|,)\s*account-v3:off\b/.test(process.env.FLAGS_OVERRIDE ?? "") && process.env.E2E_ACCOUNT_V3 !== "off";
