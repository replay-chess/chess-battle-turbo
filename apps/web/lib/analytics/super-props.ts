// PostHog super properties (phase-11 plan §10.1): registered once PostHog has loaded after consent (lib/consent/apply.ts)
// so every event carries the context the dashboards slice by. Pure helpers plus one browser reader; no ids, no URLs.
//
//   app_env            NEXT_PUBLIC_APP_ENV (local | dev | test | production)
//   app_build          the first 7 characters of the deployment's commit, or "local"
//   device_class       desktop | ipad_l | ipad_p | phone (the layout the shell picks, lib/layout/media-queries.ts)
//   viewport_w_bucket  lt600 | 600_899 | 900_1099 | 1100_1439 | 1440_plus
//   zoom_bucket        80 | 100 | 110 | 125 | 150 | other (desktop browser zoom; touch devices report 100)
//   signed_in          from the Clerk cookie hint (display only, lib/auth/auth-hint.ts)
//   member_state       unknown | member | trial | free (fix-r29: the person property's words, lib/billing/fanout.ts;
//                      `none` became `free`). Known at init from the page's seeded viewer (`noteMemberState`, set by
//                      the identify island) or from the value PostHog kept from this browser's last identified load;
//                      `unknown` only for a signed-out visitor or a first signed-in load of a page with no viewer.
//   is_pwa             display-mode standalone (or iOS navigator.standalone)

export const DEVICE_CLASSES = ["desktop", "ipad_l", "ipad_p", "phone"] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];
export const VIEWPORT_W_BUCKETS = ["lt600", "600_899", "900_1099", "1100_1439", "1440_plus"] as const;
export type ViewportWBucket = (typeof VIEWPORT_W_BUCKETS)[number];
export const ZOOM_BUCKETS = ["80", "100", "110", "125", "150", "other"] as const;
export type ZoomBucket = (typeof ZOOM_BUCKETS)[number];
export const MEMBER_STATES = ["unknown", "member", "trial", "free"] as const;
export type MemberState = (typeof MEMBER_STATES)[number];

// fix-r29: every full page load registered `member_state: "unknown"` at init and only the identify island corrected it,
// after clerk-js had loaded, so the first events of each load (and every event of a page without a viewer) said
// `unknown` for members too. The island now notes the viewer's state as soon as the page has it (the layout's seeded
// qk.me(), at hydration, before PostHog's idle init); init reads it, and falls back to what PostHog persisted.
let noted: MemberState = "unknown";

/** The viewer's state as this page knows it (the identify island; `unknown` clears it). */
export function noteMemberState(state: MemberState): void {
  noted = state;
}

export function notedMemberState(): MemberState {
  return noted;
}

/**
 * The `member_state` to register at init: the page's own knowledge first; else, for a signed-in browser, the value
 * PostHog persisted on an earlier load (identify resets it at sign-out); else `unknown`. `none` (the word before
 * fix-r29) is read as `free`.
 */
export function initialMemberState(signedIn: boolean, persisted: unknown, known: MemberState = noted): MemberState {
  if (known !== "unknown") return known;
  if (!signedIn) return "unknown";
  if (persisted === "none") return "free";
  return persisted === "member" || persisted === "trial" || persisted === "free" ? persisted : "unknown";
}

export type SuperProps = {
  app_env: string;
  app_build: string;
  device_class: DeviceClass;
  viewport_w_bucket: ViewportWBucket;
  zoom_bucket: ZoomBucket;
  signed_in: boolean;
  member_state: MemberState;
  is_pwa: boolean;
};

/**
 * The shell's layout class: phones (≤ 600 px, or ≤ 900 px portrait on a phone-sized height) and iPad portrait
 * (601–900 px portrait) use the tab bar (TABBAR_MQ); a coarse pointer up to 1366 px wide in landscape is an iPad
 * landscape; everything else is desktop.
 */
export function deviceClassOf(width: number, height: number, coarse: boolean): DeviceClass {
  const portrait = height >= width;
  if (width <= 600) return "phone";
  if (width <= 900 && portrait) return "ipad_p";
  if (coarse && width <= 1366) return "ipad_l";
  return "desktop";
}

export function viewportWBucketOf(width: number): ViewportWBucket {
  if (width < 600) return "lt600";
  if (width < 900) return "600_899";
  if (width < 1100) return "900_1099";
  if (width < 1440) return "1100_1439";
  return "1440_plus";
}

const ZOOMS: readonly [number, ZoomBucket][] = [
  [0.8, "80"],
  [1, "100"],
  [1.1, "110"],
  [1.25, "125"],
  [1.5, "150"],
];

/** Desktop browser zoom = outer window width / CSS viewport width, within 3 % of a tested level; touch → 100. */
export function zoomBucketOf(outerWidth: number, innerWidth: number, device: DeviceClass): ZoomBucket {
  if (device !== "desktop" || !(outerWidth > 0) || !(innerWidth > 0)) return "100";
  const ratio = outerWidth / innerWidth;
  for (const [z, b] of ZOOMS) if (Math.abs(ratio - z) <= z * 0.03) return b;
  return "other";
}

export function appBuildOf(sha: string | undefined): string {
  return sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7).toLowerCase() : "local";
}

/** The super properties of this tab now (browser only; on the server it returns the neutral values). */
export function currentSuperProps(signedIn: boolean, memberState: MemberState = "unknown"): SuperProps {
  const appEnv = process.env.NEXT_PUBLIC_APP_ENV || process.env.NODE_ENV || "development";
  const appBuild = appBuildOf(process.env.NEXT_PUBLIC_BUILD_ID || process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA);
  if (typeof window === "undefined") {
    return {
      app_env: appEnv,
      app_build: appBuild,
      device_class: "desktop",
      viewport_w_bucket: "1440_plus",
      zoom_bucket: "100",
      signed_in: signedIn,
      member_state: memberState,
      is_pwa: false,
    };
  }
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const device = deviceClassOf(window.innerWidth, window.innerHeight, coarse);
  const standalone =
    (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return {
    app_env: appEnv,
    app_build: appBuild,
    device_class: device,
    viewport_w_bucket: viewportWBucketOf(window.innerWidth),
    zoom_bucket: zoomBucketOf(window.outerWidth, window.innerWidth, device),
    signed_in: signedIn,
    member_state: memberState,
    is_pwa: standalone,
  };
}
