// The 27 preflight checks in plan §8.1 order (P13-D3). One module per check; this list is the only registry.
import p00 from "./p00-domain";
import p01 from "./p01-env";
import p02 from "./p02-migrations";
import p03 from "./p03-production-branch";
import p04 from "./p04-old-probe";
import p05 from "./p05-clerk";
import p06 from "./p06-payments";
import p07 from "./p07-r2";
import p08 from "./p08-edge-config";
import p09 from "./p09-dns";
import p10 from "./p10-oci";
import p11 from "./p11-monitoring";
import p12 from "./p12-email";
import p13 from "./p13-legal";
import p14 from "./p14-old-vercel";
import p15 from "./p15-tournaments";
import p16 from "./p16-vercel-plan";
import p17 from "./p17-neon";
import p18 from "./p18-licences";
import p19 from "./p19-chesscom";
import p20 from "./p20-repo-hygiene";
import p21 from "./p21-coach-cancel";
import p22 from "./p22-enum-gate";
import p23 from "./p23-journal";
import p24 from "./p24-variant";
import p25 from "./p25-ci-tooling";
import p26 from "./p26-supporting";
import type { PreflightCheck } from "./types";

export const PREFLIGHT_CHECKS: readonly PreflightCheck[] = [p00, p01, p02, p03, p04, p05, p06, p07, p08, p09, p10, p11, p12, p13, p14, p15, p16, p17, p18, p19, p20, p21, p22, p23, p24, p25, p26];

/** Plan §8.1: run at T−21 d (P0, P16–P20 only), T−7 d, T−1 d and T−15 min (all). */
export const PREFLIGHT_STAGES: Readonly<Record<string, readonly string[] | "all">> = {
  "t-21d": ["P0", "P16", "P17", "P18", "P19", "P20"],
  "t-7d": "all",
  "t-1d": "all",
  "t-15m": "all",
};
