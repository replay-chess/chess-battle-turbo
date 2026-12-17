// Phase 7 e2e helpers (phase-07 plan §12.5; testing X4–X11). Every spec under e2e/specs/coach/** imports `test` and
// `expect` from here: the P3 review fixtures (`member`, `userPage`, `persona`, `reviewDb`, `seeded`, the console guard
// and the telemetry recorder) plus what the coach specs share:
//
//   - `coach.lease(name)`: signs `page` in as this worker's pool user, resets it to a P7 persona
//     (scripts/dev/personas.ts → packages/db/seed/p07-personas.ts, the product's own writers) and empties its coach
//     rate-limit windows (P1's UNLOGGED `rate_limit_buckets` outlive a persona reset; an owner walking the script a
//     minute apart starts with an empty window too). Returns the user's id and its G-01 game (vs tal_fan_77);
//   - the screen: `openCoach`, `composer`, `ask`, `settled`, `boardMove`, `chip`;
//   - `withCoachFault(page, mode)`: the `x-rc-fault` coach modes on CO-3 / CO-4 (lib/coach/faults.ts), honoured only by
//     a test server with the e2e token;
//   - reads of the coach tables (`coachDb`): the question's answer row, the fair-use meter, the latest answer;
//   - `flipMembership`: scripts/dev/set-membership.ts in-process (local database only), with or without the
//     `entitlement:changed` emit;
//   - design-state tags (`coachStateTags`) for scripts/qa/state-coverage.ts.
//
// The provider is the mock (COACH_LLM_PROVIDER=mock): scripted, grounded answers through the real CO-3 pipeline (the
// engine-grounded verifier, the quota, the usage rows). Nothing here mocks the database, the DAL, the queue or the
// worker.
import type { BrowserContextOptions, Locator, Page } from "@playwright/test";
import type { PrismaClient } from "@repo/db";
import { DEVICES, expect, gotoOk, test as reviewTest, type DeviceName } from "../specs/review/_lib/review";
import { isLocalDatabase } from "../specs/review/_lib/review";

export { expect, gotoOk, DEVICES, type DeviceName };

// ── Devices ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** The plan's §12.5 device column. `desktop-1280` is P1's desktop at 1280 × 800 (no row of its own in DEVICES). */
export type CoachDevice = DeviceName | "desktop-1280";

export function coachDevice(id: CoachDevice): BrowserContextOptions {
  if (id === "desktop-1280") return { ...DEVICES["desktop-1440"], viewport: { width: 1280, height: 800 }, screen: { width: 1280, height: 800 } };
  return DEVICES[id];
}

export const isPhone = (id: CoachDevice) => id === "iphone" || id === "android";

// ── Design-state tags (docs/qa/design-states.json, phase 7) ─────────────────────────────────────────────────────
export const COACH_STATES = ["suggested", "explain", "typing", "streaming", "error", "ratelimit", "paywall"] as const;
export type CoachBoardState = (typeof COACH_STATES)[number];

/** The desktop boards draw one screen in seven highlighted states: a state reached on desktop is reached on each. */
export const COACH_DESKTOP_BOARDS = [
  "V3CoachSuggested",
  "V3CoachExplain",
  "V3CoachTyping",
  "V3CoachStreaming",
  "V3CoachError",
  "V3CoachRateLimit",
  "V3CoachPaywall",
] as const;

const DEVICE_BOARD: Record<DeviceName, string | null> = {
  "desktop-1440": null,
  iphone: "V3iPhoneCoach",
  android: "V3AndroidCoach",
  "ipad-portrait": "V3iPadPCoach",
  "ipad-landscape": "V3iPadLCoach",
};

/** `@state:` tags (real route, real rows) for the states a test reaches on `device`. */
export function coachStateTags(device: CoachDevice, ...states: CoachBoardState[]): string[] {
  const board = device === "desktop-1280" ? null : DEVICE_BOARD[device];
  const boards = board ? [board] : [...COACH_DESKTOP_BOARDS];
  return states.flatMap((s) => boards.map((b) => `@state:${b}.${s}`));
}

/** `@demo:` tags (the /dev/ui/coach demo) for the same boards. */
export function coachDemoTags(device: CoachDevice, ...states: CoachBoardState[]): string[] {
  return coachStateTags(device, ...states).map((t) => t.replace("@state:", "@demo:"));
}

// ── The screen ──────────────────────────────────────────────────────────────────────────────────────────────────
export const visibleTestId = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true }).first();

/** Opens a coach URL and waits until the screen left its loading phase. */
export async function openCoach(page: Page, url: string): Promise<void> {
  await gotoOk(page, url);
  await expect(page.getByTestId("coach-root")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId("coach-root")).not.toHaveAttribute("data-phase", /loading/, { timeout: 60_000 });
  // (Round 9 clean-up: the production server render already has a resting data-phase; a question typed or a board move
  // made before React hydrated the screen was lost: coach-stop and coach-whatif on a loaded run showed an empty composer.)
  await expect(page.getByTestId("coach-root")).toHaveAttribute("data-hydrated", "", { timeout: 60_000 });
}

/** The question box; on phones the sheet is expanded first when it is collapsed. */
export async function composer(page: Page): Promise<Locator> {
  const input = visibleTestId(page, "coach-input");
  if (!(await input.isVisible().catch(() => false))) {
    const toggle = page.getByTestId("coach-sheet-toggle");
    if (await toggle.isVisible().catch(() => false)) await toggle.click();
  }
  await expect(visibleTestId(page, "coach-input")).toBeVisible({ timeout: 15_000 });
  return visibleTestId(page, "coach-input");
}

/**
 * Types a question and sends it with Enter. The question is registered with `telemetry.forbid` first (plan §12.5: every
 * spec that types a question proves it never reaches an event), so no caller can forget it.
 */
export async function ask(page: Page, question: string, telemetry: { forbid(text: string): void }): Promise<void> {
  telemetry.forbid(question);
  const input = await composer(page);
  await input.fill(question);
  await input.press("Enter");
}

/** Waits for answer bubble number `count` (1-based) to settle; returns it. */
export async function settled(page: Page, count: number, timeout = 90_000): Promise<Locator> {
  await expect(page.getByTestId("coach-bubble")).toHaveCount(count, { timeout });
  const bubble = page.getByTestId("coach-bubble").nth(count - 1);
  await expect(bubble).toHaveAttribute("data-status", /^(complete|fallback|failed|stopped)$/, { timeout });
  return bubble;
}

/** A visible suggestion chip by its key (`plan`, `why_marked`, `what_if`, …), or the first one. */
export function chip(page: Page, key?: string): Locator {
  return page.locator(key ? `[data-testid^="coach-chip-"][data-key="${key}"]:visible` : '[data-testid^="coach-chip-"]:visible').first();
}

/** On phones the chips live in the sheet: expands it when it is collapsed. */
export async function openSheet(page: Page): Promise<void> {
  const toggle = page.getByTestId("coach-sheet-toggle");
  if ((await toggle.isVisible().catch(() => false)) && (await page.getByTestId("coach-root").getAttribute("data-sheet")) !== "expanded") await toggle.click();
}

/** Plays a what-if move on the coach board (click from, click to). */
export async function boardMove(page: Page, from: string, to: string): Promise<void> {
  const square = (s: string) => page.locator(`[data-testid="coach-board"] [data-square="${s}"]`).first();
  if (!(await square(from).isVisible().catch(() => false))) {
    const toggle = page.getByTestId("coach-sheet-toggle");
    if (await toggle.isVisible().catch(() => false)) await toggle.click();
  }
  await square(from).click();
  await square(to).click();
}

/** Records every label the thinking row shows from now on ("ANALYSING…", "Checking Nd5 with the engine", …). */
export async function recordThinkingLabels(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __coachLabels: string[] };
    w.__coachLabels = [];
    new MutationObserver(() => {
      const t = document.querySelector('[data-testid="coach-thinking"]')?.textContent?.trim();
      if (t && w.__coachLabels[w.__coachLabels.length - 1] !== t) w.__coachLabels.push(t);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { __coachLabels: string[] }).__coachLabels);
}

// ── Faults (x-rc-fault, lib/coach/faults.ts) ────────────────────────────────────────────────────────────────────
export type CoachFault =
  | "normal"
  | "unverified_once"
  | "unverified_twice"
  | "slow"
  | "tool_round"
  | "refusal"
  | "llm_down"
  | "timeout"
  | "max_tokens"
  | "injection_echo"
  | "engine_down";

const ASK_ROUTES = /\/api\/coach\/messages(?:\/[^/?]+\/retry)?(?:\?|$)/;

/**
 * Adds `x-rc-fault: <mode>` (and the e2e token) to the page's CO-3 / CO-4 requests until the returned function is
 * called. `at` is `x-rc-fault-at` (the failing sentence of `unverified_twice`'s second draft).
 */
export async function withCoachFault(page: Page, mode: CoachFault, at?: number): Promise<() => Promise<void>> {
  const token = process.env.E2E_TEST_TOKEN;
  if (!token) throw new Error("E2E_TEST_TOKEN is not set: the coach faults need it (.env.test)");
  const handler = async (route: import("@playwright/test").Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const headers = { ...route.request().headers(), "x-e2e-token": token, "x-rc-fault": mode, ...(at !== undefined ? { "x-rc-fault-at": String(at) } : {}) };
    await route.fallback({ headers });
  };
  await page.route(ASK_ROUTES, handler);
  return () => page.unroute(ASK_ROUTES, handler);
}

// ── Database reads (the e2e database: local Docker in CI, never a production database) ─────────────────────────
export type CoachUser = { uid: bigint; clerkId: string | null; ref: string };

export async function coachUserOf(db: PrismaClient, email: string): Promise<CoachUser> {
  const rows = await db.$queryRaw<{ uid: bigint; clerk: string | null; ref: string | null }[]>`
    SELECT u.id AS uid, u."googleId" AS clerk,
      (SELECT g."referenceId" FROM games g WHERE u.id IN (g."creatorId", g."opponentId") ORDER BY g."createdAt" ASC LIMIT 1) AS ref
    FROM users u WHERE u.email = ${email}`;
  const row = rows[0];
  if (!row) throw new Error(`no users row for ${email}`);
  return { uid: row.uid, clerkId: row.clerk, ref: row.ref ?? "" };
}

/** Empties the user's coach windows (`coach-burst`, `coach-feedback`, `coach-stop`, `coach-hint`). */
export async function clearCoachWindows(db: PrismaClient, clerkId: string | null): Promise<void> {
  if (!clerkId) return;
  await db.$executeRaw`DELETE FROM rate_limit_buckets WHERE key LIKE 'rl:coach-%' AND key LIKE ${`%:${clerkId}`}`;
}

/** The fair-use meter: questions counted over every local day. */
export async function questionsUsed(db: PrismaClient, uid: bigint): Promise<number> {
  const r = await db.$queryRaw<{ q: number }[]>`SELECT COALESCE(SUM(questions), 0)::int AS q FROM coach_usage_days WHERE "userId" = ${uid}`;
  return r[0]!.q;
}

/** Chat cost recorded over every local day (micro-USD). */
export async function chatCost(db: PrismaClient, uid: bigint): Promise<number> {
  const r = await db.$queryRaw<{ c: number }[]>`SELECT COALESCE(SUM("chatCostMicroUsd"), 0)::int AS c FROM coach_usage_days WHERE "userId" = ${uid}`;
  return r[0]!.c;
}

export type AnswerRow = {
  ref: string;
  status: string;
  verified: boolean;
  model: string | null;
  fallback: unknown;
  kind: string;
  text: string | null;
  regenerated: boolean | null;
  costMicroUsd: number | null;
  firstSentenceMs: number | null;
  stopRequestedAt: Date | null;
};

/** The answer rows to the user's question with this exact text (newest first). */
export async function answersTo(db: PrismaClient, uid: bigint, question: string): Promise<AnswerRow[]> {
  return db.$queryRaw<AnswerRow[]>`
    SELECT a."referenceId" AS ref, a.status::text AS status, a.verified, a.model, a.fallback, q.kind::text AS kind, a.text,
      a.regenerated, a."costMicroUsd"::int AS "costMicroUsd", a."firstSentenceMs", a."stopRequestedAt"
    FROM coach_messages q JOIN coach_messages a ON a."questionId" = q.id
    WHERE q."userId" = ${uid} AND q.text = ${question} ORDER BY a."createdAt" DESC`;
}

/** The user's newest coach answer. */
export async function latestAnswer(db: PrismaClient, uid: bigint): Promise<AnswerRow | undefined> {
  const rows = await db.$queryRaw<AnswerRow[]>`
    SELECT a."referenceId" AS ref, a.status::text AS status, a.verified, a.model, a.fallback, COALESCE(q.kind::text, '') AS kind, a.text,
      a.regenerated, a."costMicroUsd"::int AS "costMicroUsd", a."firstSentenceMs", a."stopRequestedAt"
    FROM coach_messages a LEFT JOIN coach_messages q ON q.id = a."questionId"
    WHERE a."userId" = ${uid} AND a.role = 'COACH' ORDER BY a."createdAt" DESC LIMIT 1`;
  return rows[0];
}

// ── Membership (scripts/dev/set-membership.ts, the owner's T9 tool) ─────────────────────────────────────────────
/**
 * Flips the pool user's membership as the owner's T9 does. `emit: false` writes the columns but sends no
 * `entitlement:changed` (the next question's 402 is then the only signal); local databases only.
 */
export async function flipMembership(pool: number, status: "active" | "trialing" | "expired" | "on_hold", opts: { emit?: boolean } = {}): Promise<{ emitted: boolean }> {
  if (!isLocalDatabase()) throw new Error("flipMembership runs only against a local e2e database");
  const { setMembership } = await import("../../scripts/dev/set-membership");
  const refuse: typeof fetch = async () => {
    throw new Error("emit disabled by the spec");
  };
  const res = await setMembership(String(pool), status, { log: () => undefined, ...(opts.emit === false ? { emitFetch: refuse } : {}) });
  return { emitted: res.emitted };
}

// ── The fixture ─────────────────────────────────────────────────────────────────────────────────────────────────
export type LeasedCoachUser = CoachUser & { email: string; pool: number; persona: string };

type CoachFixtures = {
  coach: {
    /** Signs `page` in as this worker's pool user reset to a P7 persona; empties its coach windows. */
    lease: (name: string) => Promise<LeasedCoachUser>;
  };
};

export const test = reviewTest.extend<CoachFixtures>({
  coach: async ({ persona, reviewDb, page }, provide) => {
    let leases = 0;
    await provide({
      lease: async (name) => {
        // A second lease in the same test signs in again: drop the first session (Clerk refuses a sign-in on top).
        // Leave the app first, so no running Clerk script sees its session vanish mid-request.
        if (leases++ > 0) {
          await page.goto("about:blank");
          await page.context().clearCookies();
        }
        const leased = await persona(name);
        const user = await coachUserOf(reviewDb, leased.email);
        await clearCoachWindows(reviewDb, user.clerkId);
        // The persona's billing changed after the sign-in: the next document reads it (as an owner's reload would).
        await page.goto("about:blank");
        return { ...leased, ...user };
      },
    });
  },
});

/** A short unique suffix so a question's text finds its own row. */
export function tag(): string {
  return Math.random().toString(36).slice(2, 7);
}
