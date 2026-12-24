// Rejected consent sends nothing from the browser (phase-11 plan D6, §10.2, §12.0 X6, §12.3 row `consent-reject.spec.ts`).
// @p11 @local-only
//
// A leased `puzzles-fresh` persona (reset on lease), consent cookie `v1:0:0:0` set before sign-in and the same choice
// stored on the account, a real P5 drill on desktop-1440 with puzzles from the CI shard server: the member solves the
// first puzzle and grades it, and the server applies the attempt (the row in the database). Then:
//   - the client sink holds ZERO events (every P1–P6 client event is consent-gated: lib/consent/store.ts);
//   - the server sink holds NO event with the member's ref (docs/native/BACKEND-COMPLIANCE.md C1; the service events of
//     @repo/analytics go out without it), although the drill would have sent `train_attempts_applied`;
//   - no PostHog, Google Analytics or Sentry Replay request was made, and no consent bar showed.
import { storeAccountConsent } from "../../fixtures/auth";
import {
  DEVICES,
  expect,
  gotoOk,
  grade,
  itemOf,
  itemsById,
  nextItem,
  sessionPayload,
  poolUserEmail,
  solveItem,
  test,
  trainDb,
  viewerRef,
  waitForSession,
} from "../train/_lib/train";
import { watchTelemetry } from "./_lib/consent";

test.use({ ...DEVICES["desktop-1440"], timezoneId: "UTC", consentCookie: false });

test("consent v1:0:0:0: a P5 puzzle drill sends no client event and no server event that names the member", { tag: ["@p11", "@p5", "@local-only"] }, async ({ page, context, telemetry, baseURL, persona, reviewDb }, testInfo) => {
  test.setTimeout(300_000);
  test.skip(!process.env.E2E_POOL_01_EMAIL, "E2E pool users are not provisioned (E2E_POOL_01_EMAIL)");
  const reject = () => context.addCookies([{ name: "rc_consent", value: `v1:0:0:0:${Math.floor(Date.now() / 1000)}:rejectSpecAnon01`, url: baseURL! }]);
  await reject();
  const vendor = await watchTelemetry(context);

  // A leased `puzzles-fresh` persona (puzzle rating 1512, a band the committed shard subset serves), reset on every lease
  // (FIX-1, verify-1 tests B1). The shared member N drifted: each run's two solved puzzles raised N's rating until its
  // band (19) had no shard and the session never started ("Puzzles Are Unavailable"), before any consent step.
  await persona("puzzles-fresh");
  // The lease signs in afresh (its cookies cleared, the shared fixture's default consent added back): the rejection is
  // set again and the assertions cover everything from the next document on.
  await context.clearCookies({ name: "rc_consent" });
  await reject();
  const email = poolUserEmail(testInfo);
  await storeAccountConsent(email, false);
  const db = trainDb(reviewDb);
  const userId = await db.userId(email);
  const before = (await db.attempts(userId)).n;
  const expectStored = (n: number) =>
    expect.poll(async () => (await db.attempts(userId)).n - before, { timeout: 30_000, message: `the server stored ${n} attempt(s)` }).toBe(n);
  const since = Date.now();
  const vendorBefore = vendor.all().length;
  const ref = await viewerRef(page);
  await gotoOk(page, "/train/puzzles?theme=fork");
  expect((await context.cookies()).find((c) => c.name === "rc_consent")?.value, "the drill runs with the rejection").toMatch(/^v1:0:0:0:/);
  const session = await waitForSession(page);
  const items = itemsById(await sessionPayload(page.request, session));
  const id = await nextItem(page, null);
  await solveItem(page, itemOf(items, id));
  await grade(page, "good");
  await expectStored(1);

  // A second position on the same session: more client activity that would have produced events.
  const id2 = await nextItem(page, id);
  await solveItem(page, itemOf(items, id2));
  await grade(page, "good");
  await expectStored(2);

  await expect(page.getByRole("region", { name: "Cookie consent" })).toHaveCount(0);
  expect((await telemetry.events("client")).filter((e) => e.ts >= since), "the client sink holds zero events").toEqual([]);
  // `train_attempts_applied` goes out right after the answer of the attempts' request: give a wrong one time to arrive.
  await page.waitForTimeout(3_000);
  const server = (await telemetry.events("server")).filter((e) => e.ts >= since);
  expect(server.filter((e) => e.distinctId === ref).map((e) => e.event), "no server event names the member").toEqual([]);
  expect(JSON.stringify(server), "nor carries the ref in a property").not.toContain(ref);
  expect(vendor.all().slice(vendorBefore), "no PostHog, GA or Replay request").toEqual([]);
});
