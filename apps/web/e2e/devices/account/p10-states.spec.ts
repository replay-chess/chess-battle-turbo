// Phase 10 design states on the demo routes (phase-10 plan §12.11 "State coverage", §4.0 "Demo routes"; build plan
// P10-WPX). @p10
//
// Every enum value of the 39 P10 boards (docs/qa/design-states.json, phase 10) that has no `@state:` (real data) tag
// elsewhere is drawn by `/dev/ui/account/<screen>?state=` on the screen's real components over fixture DTOs (no
// network for the view, no Clerk call). One test per board walks its states on the board's device and proves for each
// state that:
//   - the route answers 200 and renders (no Next error overlay, no crashed client);
//   - the state is honoured: every state of a board draws a different visible tree (text, roles, aria-*, data-state),
//     except the pairs named in `sameAs` (with the reason);
//   - axe finds no violation inside the demo frame (light theme; the device specs next to this one run both themes on
//     the main states);
//   - a screenshot goes to P10_REVIEW_DIR (when set) for the comparison with the board.
// Titles carry `@demo:<Board>.<state>` for scripts/qa/state-coverage.ts. The reasons why each state is proven here (and
// where the same state is also reached on Postgres rows) are in docs/qa/design-states.overrides.json (`demoOnly`).
//
// Devices: the desktop boards on desktop-1440@100, the iPhone boards on iphone@100, the iPad portrait boards on
// ipad-portrait@100 and the iPad landscape boards on the same iPad project turned to 1194×834 (the PR tier has no
// ipad-landscape project), the Android boards on android@100 (full tier: nightly devices-full, or
// `--project=android@100` locally). Every other project skips.
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test, waitForStable } from "../helpers";
import { expectNoAxeViolations } from "../a11y";

type Device = "desktop" | "iphone" | "android" | "ipad-portrait" | "ipad-landscape";
type State = {
  /** The design-states key after `<Board>.` (`tab=` form not needed: the profile boards' values are unambiguous). */
  tag: string;
  url: string;
};
type Board = {
  board: string;
  device: Device;
  states: State[];
  /** States whose visible tree may equal another's: `{ state: "<twin> (reason)" }`. */
  sameAs?: Record<string, string>;
};

const PROJECT_FOR: Record<Device, string> = {
  desktop: "desktop-1440@100",
  iphone: "iphone@100",
  android: "android@100",
  "ipad-portrait": "ipad-portrait@100",
  "ipad-landscape": "ipad-portrait@100",
};
const IPAD_LANDSCAPE = { width: 1194, height: 834 };

const demo = (screen: string, query: string) => `/dev/ui/account/${screen}?${query}`;
const each = (screen: string, values: readonly string[], map: (v: string) => string = (v) => v): State[] =>
  values.map((v) => ({ tag: v, url: demo(screen, `state=${map(v)}`) }));

const TABS = ["overview", "games", "stats", "milestones"] as const;
/** The own profile: the four page states and the four tabs (V4Profile and its device frames). */
const OWN_PROFILE: State[] = [
  ...each("profile", ["default", "loading", "new_user", "not_linked"]),
  ...TABS.map((t) => ({ tag: t, url: demo("profile", `state=default&tab=${t}`) })),
];
const OWN_PROFILE_SAME = { overview: "default (the profile opens on its Overview tab)" };
/** The membership page's 12 board states (§4.15; `paused` is P10's own 13th state, not on the boards). */
const MEMBERSHIP = ["active", "active_yearly", "trial", "cancelling", "switching", "past_due", "legacy", "expired", "free", "loading", "error", "trial_cancelled"] as const;
// fix-r20 item 13: the board's `legacy` (a member keeping an older plan) is the owned Lifetime plan since 8e10a7de
// replaced the $8 legacy plan; the demo has no `legacy` state (it drew the screen index, without `account-demo`).
const MEMBERSHIP_DEMO_STATE: Record<string, string> = { legacy: "lifetime" };
const membershipStates = (): State[] => MEMBERSHIP.map((tag) => ({ tag, url: demo("membership", `state=${MEMBERSHIP_DEMO_STATE[tag] ?? tag}`) }));

const DEVICES = [
  ["iPhone", "iphone"],
  ["Android", "android"],
  ["iPadL", "ipad-landscape"],
  ["iPadP", "ipad-portrait"],
] as const;

export const P10_BOARDS: Board[] = [
  // ── Profile (§4.1-§4.4; WP1) ──────────────────────────────────────────────────────────────────────────────────────
  { board: "V4Profile", device: "desktop", states: OWN_PROFILE, sameAs: OWN_PROFILE_SAME },
  { board: "V4ProfileGames", device: "desktop", states: [{ tag: "games", url: demo("profile", "state=default&tab=games") }] },
  { board: "V4ProfileStats", device: "desktop", states: [{ tag: "stats", url: demo("profile", "state=default&tab=stats") }] },
  {
    board: "V4ProfileOther",
    device: "desktop",
    states: [
      ...each("profile", ["public", "online", "private", "not_found", "loading"]),
      ...TABS.map((t) => ({ tag: t, url: demo("profile", `state=public&tab=${t}`) })),
    ],
    sameAs: { overview: "public (another player's profile opens on its Overview tab)" },
  },
  { board: "V4ProfilePrivate", device: "desktop", states: each("profile", ["private"]) },
  // The guest board's tab values are the shared tab panels (covered under V4ProfileOther; overrides `ignore`): the
  // guest demo has no fixture behind its tabs (they read the public player endpoints), so only its two states run here.
  {
    board: "V4ProfileOtherGuest",
    device: "desktop",
    states: [
      { tag: "public", url: demo("profile", "state=guest_public") },
      { tag: "private", url: demo("profile", "state=guest_private") },
    ],
  },
  {
    board: "V4ProfileEdit",
    device: "desktop",
    states: each("profile", ["default", "dirty", "invalid", "uploading", "upload_error", "saving", "saved", "error"], (s) => (s === "default" ? "edit" : `edit_${s}`)),
  },
  // ── Settings (§4.5-§4.9; WP2) ─────────────────────────────────────────────────────────────────────────────────────
  { board: "V4Settings", device: "desktop", states: each("settings", ["default"]) },
  { board: "V4SettingsBoard", device: "desktop", states: [{ tag: "default", url: demo("settings", "state=board") }] },
  { board: "V4SettingsPieces", device: "desktop", states: [{ tag: "default", url: demo("settings", "state=pieces") }] },
  {
    board: "V4SettingsSounds",
    device: "desktop",
    states: each("settings", ["default", "autoplay_blocked", "muted"], (s) => (s === "default" ? "sounds" : `sounds_${s}`)),
  },
  { board: "V4SettingsAppearance", device: "desktop", states: [{ tag: "default", url: demo("settings", "state=appearance") }] },
  // ── Account (§4.12-§4.13; WP5) ────────────────────────────────────────────────────────────────────────────────────
  {
    board: "V4SettingsAccount",
    device: "desktop",
    states: each("delete", ["default", "verifying_email", "exporting", "error"], (s) => (s === "default" ? "account" : `account_${s}`)),
  },
  { board: "V4DeleteAccount", device: "desktop", states: each("delete", ["default", "active_sub", "typed", "deleting", "error", "deleted"]) },
  // ── Notifications (§4.10-§4.11; WP3B) ─────────────────────────────────────────────────────────────────────────────
  { board: "V3NotifPrompt", device: "desktop", states: each("notif-prompt", ["ask", "waiting", "granted", "denied", "ios_install_first"]) },
  // ── Membership (§4.15-§4.17; WP4) ─────────────────────────────────────────────────────────────────────────────────
  { board: "V4Membership", device: "desktop", states: membershipStates() },
  { board: "V4MembershipCancelling", device: "desktop", states: each("membership", ["cancelling"]) },
  { board: "V4MembershipFree", device: "desktop", states: each("membership", ["free"]) },
  { board: "V4MembershipPastDue", device: "desktop", states: each("membership", ["past_due"]) },
  { board: "V4MembershipTrial", device: "desktop", states: each("membership", ["trial"]) },
  {
    board: "V4PlanSwitch",
    device: "desktop",
    states: each("plan-switch", ["preview", "loading_preview", "preview_unavailable", "downgrade", "same_plan", "confirming", "error", "done", "trial"]),
  },
  { board: "V4CancelSub", device: "desktop", states: each("cancel", ["offer", "reason", "submitting", "error", "done", "paused", "trial_offer", "trial_done"]) },
  // ── Device frames: the membership page, the own profile, the Settings list and Settings › Board ─────────────────
  ...DEVICES.flatMap(([prefix, device]): Board[] => [
    { board: `V4${prefix}Membership`, device, states: membershipStates() },
    { board: `V4${prefix}Profile`, device, states: OWN_PROFILE, sameAs: OWN_PROFILE_SAME },
    { board: `V4${prefix}Settings`, device, states: each("settings", ["default"]) },
    { board: `V4${prefix}SettingsBoard`, device, states: [{ tag: "default", url: demo("settings", "state=board") }] },
  ]),
];

const REVIEW = process.env.P10_REVIEW_DIR;

/** `@demo:<Board>.<value>` (scripts/qa/state-coverage.ts). */
const tagOf = (board: string, state: string) => `@demo:${board}.${state}`;

/**
 * The demo frame's visible tree as a string: text, roles, aria-* states, data-state and disabled, for every rendered
 * element. Two states that draw the same thing give the same string.
 */
async function visibleTree(page: Page): Promise<string> {
  return page.evaluate(() => {
    const out: string[] = [];
    const ATTRS = ["role", "aria-busy", "aria-disabled", "aria-invalid", "aria-pressed", "aria-checked", "aria-selected", "aria-expanded", "aria-current", "aria-label", "data-state", "disabled"];
    const walk = (el: Element, depth: number) => {
      if (el.matches("script, style, template, noscript, next-route-announcer, [data-nextjs-toast]")) return;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return;
      const r = el.getBoundingClientRect();
      const parts = [el.tagName.toLowerCase()];
      // The demo frame's own data-state is the URL's `state` (not drawn): leave it out, or every state would differ.
      const frame = depth === 0 && el.getAttribute("data-testid") === "account-demo";
      for (const a of ATTRS) if (el.hasAttribute(a) && !(frame && a === "data-state")) parts.push(`${a}=${el.getAttribute(a)}`);
      let text = "";
      for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) text += n.textContent ?? "";
      text = text.replace(/\s+/g, " ").trim();
      if (text) parts.push(JSON.stringify(text));
      if (r.width > 0 || r.height > 0 || text) out.push(`${depth}:${parts.join(" ")}`);
      for (const c of el.children) walk(c, depth + 1);
    };
    // The demo frame and the portals a dialog or sheet renders into (outside the frame).
    for (const root of document.querySelectorAll('[data-testid="account-demo"], [role="dialog"], [role="alertdialog"]')) walk(root, 0);
    return out.join("\n");
  });
}

test.describe("P10 board states on the demo routes", { tag: ["@p10"] }, () => {
  for (const b of P10_BOARDS) {
    const tags = b.states.map((s) => tagOf(b.board, s.tag)).join(" ");
    test(`${b.board} (${b.states.length} states) ${tags}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== PROJECT_FOR[b.device], `${b.board} is a ${b.device} board (project ${PROJECT_FOR[b.device]})`);
      test.setTimeout(60_000 + b.states.length * 30_000);
      if (b.device === "ipad-landscape") await page.setViewportSize(IPAD_LANDSCAPE);
      const seen = new Map<string, string>();
      for (const s of b.states) {
        await test.step(`${b.board}.${s.tag}`, async () => {
          const res = await page.goto(s.url, { waitUntil: "domcontentloaded", timeout: 90_000 });
          expect(res?.status(), `${s.url} status`).toBe(200);
          await expect(page.getByTestId("account-demo")).toBeVisible({ timeout: 60_000 });
          await waitForStable(page);
          await expect(page.locator("nextjs-portal"), `${s.url}: no Next error overlay`).toHaveCount(0);
          await expect(page.getByText(/Application error: a (client|server)-side exception/i), `${s.url}: the demo did not crash`).toHaveCount(0);
          await expect(page.getByTestId("account-demo"), `${s.url}: a built screen`).not.toContainText(/not built yet/i);
          const tree = await visibleTree(page);
          expect(tree.length, `${s.url}: renders something`).toBeGreaterThan(40);
          const twin = [...seen.entries()].find(([, t]) => t === tree)?.[0];
          if (twin && !(b.sameAs?.[s.tag]?.startsWith(twin) || b.sameAs?.[twin]?.startsWith(s.tag))) {
            throw new Error(`${b.board}: state ${s.tag} draws exactly what ${twin} draws (${s.url})`);
          }
          seen.set(s.tag, tree);
          await expectNoAxeViolations(page, { include: '[data-testid="account-demo"]', theme: "light" });
          // A dialog or sheet renders into a portal outside the frame: checked on its own.
          if (await page.locator('[role="dialog"]:visible, [role="alertdialog"]:visible').count()) {
            await expectNoAxeViolations(page, { include: '[role="dialog"], [role="alertdialog"]', theme: "light" });
          }
          if (REVIEW) {
            mkdirSync(REVIEW, { recursive: true });
            await page.screenshot({ path: `${REVIEW}/states-${b.board}-${s.tag}-${testInfo.project.name}.png` });
          }
        });
      }
    });
  }
});
