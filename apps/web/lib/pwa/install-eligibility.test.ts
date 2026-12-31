// lib/pwa/install-eligibility.ts (phase-11 plan §12.1 `install-eligibility.test.ts`, §8.7): standalone, snooze, visits,
// first game, immersive routes, in-app browsers (6 UA strings), iPadOS as Macintosh, Firefox desktop → unsupported,
// CriOS/FxiOS/EdgiOS excluded, explicit opens, the stored state and the telemetry trigger.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countVisit,
  DISMISSED_KEY,
  INSTALL_SNOOZE_MS,
  installEligibility,
  isInAppBrowser,
  isIOSDevice,
  isIOSSafari,
  parseDismissed,
  readDismissed,
  readVisits,
  resolvePlatform,
  snoozeInstall,
  triggerFor,
  VISIT_MARK_KEY,
  VISITS_KEY,
  type EligibilityInput,
  type PlatformInput,
} from "./install-eligibility";

const UA = {
  chromeMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  chromeAndroid:
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  ipadMobileUa:
    "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  // iPadOS 13+ Safari asks for the desktop site by default: a Macintosh UA, told apart only by touch points.
  ipadOsDesktop:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  safariMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  firefoxDesktop: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:131.0) Gecko/20100101 Firefox/131.0",
  crios:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  fxios:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/131.0 Mobile/15E148 Safari/605.1.15",
  edgios:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/605.1.15",
};

const IN_APP = {
  facebook:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/475.0.0.37.106;FBBV/636183375]",
  instagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 345.0.0.32.97",
  line: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.10.0",
  googleApp:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/340.0.689497006 Mobile/15E148 Safari/604.1",
  linkedin:
    "Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 LinkedInApp",
  twitter:
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 TwitterAndroid",
  gmail:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Gmail/6.0.240512",
};

function platform(p: Partial<PlatformInput>): ReturnType<typeof resolvePlatform> {
  return resolvePlatform({ promptCaptured: false, coarsePointer: false, ua: UA.chromeMac, maxTouchPoints: 0, shortSide: 900, ...p });
}

const NOW = Date.UTC(2026, 10, 19, 12, 0, 0);

function input(p: Partial<EligibilityInput> = {}): EligibilityInput {
  return {
    platform: "chromium",
    standalone: false,
    ua: UA.chromeMac,
    pathname: "/home",
    otherPromptOpen: false,
    now: NOW,
    snoozeUntil: null,
    visits: 2,
    firstGameDone: false,
    explicit: false,
    ...p,
  };
}

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, v);
  }
}

class ThrowingStorage {
  getItem(): string | null {
    throw new Error("SecurityError");
  }
  setItem(): void {
    throw new Error("SecurityError");
  }
}

describe("platform", () => {
  it("a captured beforeinstallprompt: chromium with a fine pointer, android with a coarse one", () => {
    assert.equal(platform({ promptCaptured: true }), "chromium");
    assert.equal(platform({ promptCaptured: true, coarsePointer: true, ua: UA.chromeAndroid, shortSide: 412 }), "android");
  });

  it("Chromium without the event yet (or never): unsupported (nothing to show)", () => {
    assert.equal(platform({ ua: UA.chromeMac }), "unsupported");
    assert.equal(platform({ ua: UA.chromeAndroid, coarsePointer: true }), "unsupported");
  });

  it("iPhone Safari → ios; iPad Safari (mobile UA) → ipad", () => {
    assert.equal(platform({ ua: UA.iphoneSafari, maxTouchPoints: 5, shortSide: 393, coarsePointer: true }), "ios");
    assert.equal(platform({ ua: UA.ipadMobileUa, maxTouchPoints: 5, shortSide: 834, coarsePointer: true }), "ipad");
  });

  it("iPadOS desktop UA (Macintosh + touch points) → ipad; iPad mini's 744 px short side is an iPad", () => {
    assert.equal(platform({ ua: UA.ipadOsDesktop, maxTouchPoints: 5, shortSide: 834 }), "ipad");
    assert.equal(platform({ ua: UA.ipadOsDesktop, maxTouchPoints: 5, shortSide: 744 }), "ipad");
  });

  it("Safari on a Mac (no touch points) and Firefox desktop → unsupported", () => {
    assert.equal(platform({ ua: UA.safariMac, maxTouchPoints: 0 }), "unsupported");
    assert.equal(platform({ ua: UA.firefoxDesktop }), "unsupported");
  });

  it("Chrome, Firefox and Edge on iOS are excluded (no Add to Home Screen steps)", () => {
    for (const ua of [UA.crios, UA.fxios, UA.edgios]) {
      assert.equal(isIOSDevice(ua, 5), true, "still an iOS device");
      assert.equal(isIOSSafari(ua, 5), false, ua);
      assert.equal(platform({ ua, maxTouchPoints: 5, shortSide: 393 }), "unsupported");
    }
  });

  it("in-app browsers are unsupported even with a captured event", () => {
    for (const [name, ua] of Object.entries(IN_APP)) {
      assert.equal(isInAppBrowser(ua), true, name);
      assert.equal(platform({ ua, maxTouchPoints: 5, shortSide: 393 }), "unsupported", name);
      assert.equal(platform({ ua, promptCaptured: true, coarsePointer: true }), "unsupported", name);
    }
    for (const ua of [UA.chromeMac, UA.chromeAndroid, UA.iphoneSafari, UA.firefoxDesktop]) assert.equal(isInAppBrowser(ua), false, ua);
  });
});

describe("eligibility", () => {
  it("second visit on an (app) page, nothing else open: eligible", () => {
    assert.deepEqual(installEligibility(input()), { eligible: true });
  });

  it("already installed (standalone): never, not even explicitly", () => {
    assert.deepEqual(installEligibility(input({ standalone: true })), { eligible: false, reason: "standalone" });
    assert.deepEqual(installEligibility(input({ standalone: true, explicit: true })), { eligible: false, reason: "standalone" });
  });

  it("first visit: too early, unless the first game is done", () => {
    assert.deepEqual(installEligibility(input({ visits: 1 })), { eligible: false, reason: "too_early" });
    assert.deepEqual(installEligibility(input({ visits: 0 })), { eligible: false, reason: "too_early" });
    assert.deepEqual(installEligibility(input({ visits: 1, firstGameDone: true })), { eligible: true });
  });

  it("snoozed for 14 days; eligible again once the snooze has passed", () => {
    const until = NOW + INSTALL_SNOOZE_MS;
    assert.deepEqual(installEligibility(input({ snoozeUntil: until })), { eligible: false, reason: "snoozed" });
    assert.deepEqual(installEligibility(input({ snoozeUntil: until, now: until - 1 })), { eligible: false, reason: "snoozed" });
    assert.deepEqual(installEligibility(input({ snoozeUntil: until, now: until })), { eligible: true });
  });

  it("board routes never show it (§8.6 immersive list); the automatic prompt asks on Home only, explicit opens anywhere", () => {
    for (const p of ["/game/abc", "/review/g1", "/train/bank/session", "/train/puzzles", "/learn/lessons/x", "/practice", "/queue", "/play/online"]) {
      assert.deepEqual(installEligibility(input({ pathname: p })), { eligible: false, reason: "immersive" }, p);
      assert.deepEqual(installEligibility(input({ pathname: p, explicit: true })), { eligible: false, reason: "immersive" }, p);
    }
    // fix-r9 item 6: the popover is drawn for Home; elsewhere it covered page content (the profile's membership card).
    assert.deepEqual(installEligibility(input({ pathname: "/home" })), { eligible: true });
    for (const p of ["/play", "/train", "/train/bank", "/profile", "/settings"]) {
      assert.deepEqual(installEligibility(input({ pathname: p })), { eligible: false, reason: "not_home" }, p);
      assert.deepEqual(installEligibility(input({ pathname: p, explicit: true })), { eligible: true }, p);
    }
  });

  it("another prompt is open: wait", () => {
    assert.deepEqual(installEligibility(input({ otherPromptOpen: true })), { eligible: false, reason: "other_prompt" });
  });

  it("in-app browsers and unsupported platforms: never", () => {
    for (const ua of Object.values(IN_APP)) {
      assert.deepEqual(installEligibility(input({ ua, explicit: true })), { eligible: false, reason: "in_app_browser" });
    }
    assert.deepEqual(installEligibility(input({ platform: "unsupported", ua: UA.firefoxDesktop })), { eligible: false, reason: "unsupported" });
    assert.deepEqual(installEligibility(input({ platform: "unsupported", explicit: true })), { eligible: false, reason: "unsupported" });
  });

  it("an explicit open skips the visits and snooze rules", () => {
    assert.deepEqual(installEligibility(input({ explicit: true, visits: 0, snoozeUntil: NOW + 1000 })), { eligible: true });
    assert.deepEqual(installEligibility(input({ explicit: true, platform: "ios", ua: UA.iphoneSafari, visits: 1 })), { eligible: true });
  });
});

describe("telemetry trigger", () => {
  it("menu, settings and the automatic triggers", () => {
    assert.equal(triggerFor("account_menu", 1), "menu");
    for (const s of ["settings", "settings_notifications", "notifications", "notifications_ios", "notif_prompt"]) assert.equal(triggerFor(s, 0), "settings", s);
    assert.equal(triggerFor("auto", 2), "visit2");
    assert.equal(triggerFor("auto", 5), "visit2");
    assert.equal(triggerFor("auto", 1), "first_game");
  });
});

describe("stored state", () => {
  it("snooze writes rc:dismissed:v1 and keeps other fields; the iOS steps record when they were closed", () => {
    const s = new MemoryStorage();
    s.setItem(DISMISSED_KEY, JSON.stringify({ iosStepsDismissedAt: 5 }));
    assert.deepEqual(snoozeInstall(s, NOW), { iosStepsDismissedAt: 5, pwaInstallSnoozeUntil: NOW + INSTALL_SNOOZE_MS });
    assert.deepEqual(readDismissed(s), { iosStepsDismissedAt: 5, pwaInstallSnoozeUntil: NOW + INSTALL_SNOOZE_MS });
    assert.deepEqual(snoozeInstall(s, NOW + 1, { iosSteps: true }), { iosStepsDismissedAt: NOW + 1, pwaInstallSnoozeUntil: NOW + 1 + INSTALL_SNOOZE_MS });
  });

  it("garbage in rc:dismissed:v1 reads as nothing stored", () => {
    for (const raw of [null, "", "x", "[]", "null", "42", JSON.stringify({ pwaInstallSnoozeUntil: "soon" })]) assert.deepEqual(parseDismissed(raw), {}, String(raw));
  });

  it("visits count once per browser session", () => {
    const local = new MemoryStorage();
    assert.equal(readVisits(local), 0);
    const tab1 = new MemoryStorage();
    assert.equal(countVisit(local, tab1), 1);
    assert.equal(countVisit(local, tab1), 1, "same session: not counted again");
    assert.equal(tab1.getItem(VISIT_MARK_KEY), "1");
    assert.equal(countVisit(local, new MemoryStorage()), 2, "a new session");
    assert.equal(local.getItem(VISITS_KEY), "2");
    local.setItem(VISITS_KEY, "garbage");
    assert.equal(readVisits(local), 0);
  });

  it("blocked storage never throws", () => {
    const t = new ThrowingStorage();
    assert.deepEqual(readDismissed(t), {});
    assert.equal(readVisits(t), 0);
    assert.equal(countVisit(t, t), 0);
    assert.equal(countVisit(null, null), 0);
    assert.deepEqual(snoozeInstall(t, NOW), { pwaInstallSnoozeUntil: NOW + INSTALL_SNOOZE_MS });
  });
});
