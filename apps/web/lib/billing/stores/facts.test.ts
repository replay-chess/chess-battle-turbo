// The merge and holder rules: any order, any number of deliveries, one result.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideHolder, subscriptionIdOf, type HolderRow, type MemberPurchase } from "./decide";
import { mergePurchase, purchaseEntitled, purchaseFromFacts, storeTokenOf, type StoredPurchase, type StoreFacts } from "./facts";
import { managedByOf, parseStoreProductId, purchaseKeyOf, storeOf } from "./ids";

const T = (iso: string) => new Date(iso);
const NOW = T("2026-12-24T12:00:00Z");
const DAY = 86_400_000;

const facts = (over: Partial<StoreFacts> = {}): StoreFacts => ({
  store: "app_store",
  purchaseKey: "1000",
  productId: "coaching.monthly",
  planKey: "monthly",
  environment: "production",
  accountToken: "token-a",
  status: "active",
  rawStatus: "active",
  purchasedAt: T("2026-12-10T00:00:00Z"),
  periodStartAt: T("2026-12-10T00:00:00Z"),
  currentPeriodEnd: T("2027-01-10T00:00:00Z"),
  cancelAtPeriodEnd: false,
  scheduled: null,
  transactionId: "1000",
  sourceAt: T("2026-12-10T00:00:05Z"),
  complete: true,
  ...over,
});
const renewed = (over: Partial<StoreFacts> = {}) =>
  facts({ transactionId: "1001", periodStartAt: T("2027-01-10T00:00:00Z"), currentPeriodEnd: T("2027-02-10T00:00:00Z"), sourceAt: T("2027-01-09T23:00:00Z"), ...over });

const run = (list: StoreFacts[]): StoredPurchase =>
  list.slice(1).reduce((stored, f) => mergePurchase(stored, f) ?? stored, purchaseFromFacts(list[0]!));

function permutations<X>(xs: X[]): X[][] {
  return xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}

describe("store purchase facts", () => {
  it("ends in the same state whatever the delivery order, with repeats", () => {
    const life = [
      facts({ trial: { start: T("2026-12-10T00:00:00Z"), end: T("2027-01-10T00:00:00Z") } }),
      facts({ cancelAtPeriodEnd: true, sourceAt: T("2026-12-20T00:00:00Z"), rawStatus: "active_autorenew_off" }),
      facts({ cancelAtPeriodEnd: false, sourceAt: T("2026-12-21T00:00:00Z") }),
      renewed(),
      renewed({ status: "past_due", rawStatus: "grace", currentPeriodEnd: T("2027-02-26T00:00:00Z"), sourceAt: T("2027-02-10T00:00:00Z") }),
      renewed({ status: "expired", rawStatus: "expired", sourceAt: T("2027-02-26T00:00:00Z") }),
    ];
    const expected = run(life);
    assert.equal(expected.status, "expired");
    assert.equal(expected.latestTransactionId, "1001");
    for (const order of permutations(life)) {
      const got = run([...order, ...order]);
      // The trial and the first purchase date are only known once their own statement arrived, which every order includes.
      assert.deepEqual({ ...got, trialStartedAt: null, trialEndsAt: null }, { ...expected, trialStartedAt: null, trialEndsAt: null });
    }
  });

  it("a later period wins even when it was signed before a late message about the old one", () => {
    const old = run([facts(), facts({ status: "expired", rawStatus: "expired", sourceAt: T("2027-03-01T00:00:00Z") })]);
    const next = mergePurchase(old, renewed({ sourceAt: T("2027-02-01T00:00:00Z") }));
    assert.equal(next?.status, "active");
    assert.equal(mergePurchase(next!, facts({ sourceAt: T("2027-04-01T00:00:00Z"), status: "cancelled" })), null, "a refund of the old period");
  });

  it("a replayed or bare transaction cannot bring back what ended", () => {
    const grace = run([facts(), facts({ status: "past_due", rawStatus: "grace", currentPeriodEnd: T("2027-01-26T00:00:00Z"), sourceAt: T("2027-01-10T01:00:00Z") })]);
    const bare = facts({ complete: false, cancelAtPeriodEnd: undefined, scheduled: undefined, sourceAt: T("2027-01-11T00:00:00Z"), status: "expired" });
    assert.equal(mergePurchase(grace, bare), null, "a bare transaction does not know about the grace period");
    const refunded = run([facts(), facts({ status: "cancelled", rawStatus: "revoked", revokedTransactionId: "1000", sourceAt: T("2026-12-15T00:00:00Z") })]);
    assert.equal(refunded.status, "cancelled");
    assert.equal(mergePurchase(refunded, facts()), null, "the original transaction, replayed");
    assert.equal(mergePurchase(refunded, { ...bare, status: "active", sourceAt: T("2026-12-16T00:00:00Z") }), null, "re-signed later, still only the same period");
  });

  it("a bare transaction starts a new period with renewal on, and can report its own refund", () => {
    const ending = run([facts({ cancelAtPeriodEnd: true, scheduled: { planKey: "yearly", at: T("2027-01-10T00:00:00Z") } })]);
    const next = mergePurchase(ending, renewed({ complete: false, cancelAtPeriodEnd: undefined, scheduled: undefined }));
    assert.equal(next?.cancelAtPeriodEnd, false);
    assert.equal(next?.scheduledPlanKey, null);
    const back = mergePurchase(ending, facts({ complete: false, status: "cancelled", rawStatus: "revoked", sourceAt: T("2026-12-22T00:00:00Z"), cancelAtPeriodEnd: undefined, scheduled: undefined }));
    assert.equal(back?.status, "cancelled");
    assert.equal(back?.cancelAtPeriodEnd, false, "a refund ends access now, not at the period end");
  });

  it("Google: a refunded order stays refunded although the store still answers purchased; a new order does not", () => {
    const g = (over: Partial<StoreFacts>) => facts({ store: "google_play", transactionId: "GPA.1", ...over });
    const voided = run([g({}), g({ status: "cancelled", rawStatus: "voided", revokedTransactionId: "GPA.1", sourceAt: T("2026-12-15T00:00:00Z") })]);
    assert.equal(mergePurchase(voided, g({ sourceAt: T("2026-12-16T00:00:00Z") })), null);
    assert.equal(mergePurchase(voided, g({ transactionId: "GPA.1..0", sourceAt: T("2027-01-10T00:00:00Z") }))?.status, "active");
  });

  it("Apple: a reversed refund gives access back (the newer payload no longer carries the revocation)", () => {
    const refunded = run([facts(), facts({ status: "cancelled", revokedTransactionId: "1000", sourceAt: T("2026-12-15T00:00:00Z") })]);
    assert.equal(mergePurchase(refunded, facts({ sourceAt: T("2026-12-20T00:00:00Z") }))?.status, "active");
  });

  it("keeps the first trial, and takes the account id of the latest period", () => {
    const first = purchaseFromFacts(facts({ trial: { start: T("2026-12-10T00:00:00Z"), end: T("2026-12-17T00:00:00Z") } }));
    const next = mergePurchase(first, renewed({ accountToken: "token-b" }))!;
    assert.deepEqual([next.trialStartedAt, next.trialEndsAt], [first.trialStartedAt, first.trialEndsAt]);
    assert.equal(next.accountToken, "token-b");
    assert.equal(mergePurchase(first, renewed({ accountToken: null }))!.accountToken, "token-a");
  });

  it("entitlement is the ordinary rule: grace until its end, a refund at once, lifetime for ever", () => {
    const p = (over: Partial<StoreFacts>) => purchaseEntitled(purchaseFromFacts(facts(over)), NOW);
    assert.equal(p({}), true);
    assert.equal(p({ status: "past_due", currentPeriodEnd: new Date(NOW.getTime() + DAY) }), true);
    assert.equal(p({ status: "past_due", currentPeriodEnd: new Date(NOW.getTime() - DAY) }), false);
    assert.equal(p({ status: "cancelled", cancelAtPeriodEnd: false }), false);
    assert.equal(p({ status: "expired" }), false);
    assert.equal(p({ planKey: "lifetime", currentPeriodEnd: null }), true);
  });

  it("the store token is a stable UUID that depends on the server's secret", () => {
    const token = storeTokenOf("cmgmember000000000000001", "pepper-pepper-pepper-pepper-pepper");
    assert.match(token, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(token, storeTokenOf("cmgmember000000000000001", "pepper-pepper-pepper-pepper-pepper"));
    assert.notEqual(token, storeTokenOf("cmgmember000000000000002", "pepper-pepper-pepper-pepper-pepper"));
    assert.notEqual(token, storeTokenOf("cmgmember000000000000001", "another-another-another-another-xx"));
  });
});

describe("ids", () => {
  it("only our prefixes read as a store", () => {
    assert.equal(storeOf("app_store:2000000123"), "app_store");
    assert.equal(storeOf("google_play:ab"), "google_play");
    for (const web of [null, undefined, "", "sub_1", "9c3f1f2e-0000-4000-8000-000000000000", "paypal:1", ":x"]) assert.equal(storeOf(web), null);
    assert.deepEqual(purchaseKeyOf("app_store:2000000123"), { store: "app_store", purchaseKey: "2000000123" });
    assert.deepEqual(parseStoreProductId("google_play:lifetime"), { store: "google_play", planKey: "lifetime" });
    assert.equal(parseStoreProductId("google_play:weekly"), null);
    assert.equal(managedByOf({ subscriptionId: null, billingCustomerId: null }), null);
    assert.equal(managedByOf({ subscriptionId: "sub_1" }), "web");
    assert.equal(managedByOf({ subscriptionId: "app_store:1", billingCustomerId: "cus" }), "app_store");
  });
});

describe("decideHolder", () => {
  const free: HolderRow = { planInterval: null, subscriptionId: null, subscriptionStatus: null, currentPeriodEnd: null, cancelAtPeriodEnd: false };
  const web = (over: Partial<HolderRow> = {}): HolderRow => ({ planInterval: "month", subscriptionId: "sub_web", subscriptionStatus: "active", currentPeriodEnd: new Date(NOW.getTime() + 20 * DAY), cancelAtPeriodEnd: false, ...over });
  const buy = (id: string, over: Partial<StoreFacts> = {}): MemberPurchase => ({ id, ...purchaseFromFacts(facts({ purchaseKey: id, ...over })) });
  const heldBy = (p: MemberPurchase): HolderRow => ({ ...web(), subscriptionId: subscriptionIdOf(p), subscriptionStatus: p.status, currentPeriodEnd: p.currentPeriodEnd });

  it("an empty row takes a live purchase, or shows one that already ended", () => {
    const p = buy("1");
    assert.deepEqual(decideHolder(free, [p], NOW), { kind: "hold", purchase: p, replacesWeb: null, beside: [] });
    const old = buy("2", { status: "expired" });
    assert.equal((decideHolder(free, [old], NOW) as { purchase: MemberPurchase }).purchase, old);
    assert.deepEqual(decideHolder(free, [], NOW), { kind: "keep", beside: [] });
    assert.deepEqual(decideHolder(free, [buy("3", { status: "pending" })], NOW), { kind: "keep", beside: [] }, "an unpaid purchase is nothing yet");
  });

  it("a live web membership keeps the row; the store purchase is beside it", () => {
    const p = buy("1");
    assert.deepEqual(decideHolder(web(), [p], NOW), { kind: "keep", beside: [p] });
    assert.deepEqual(decideHolder(web({ cancelAtPeriodEnd: true }), [p], NOW), { kind: "keep", beside: [p] }, "paid until its end");
  });

  it("takes over when the web membership ends, without cancelling what already ended", () => {
    const p = buy("1");
    const ended = decideHolder(web({ subscriptionStatus: "expired", currentPeriodEnd: new Date(NOW.getTime() - DAY) }), [p], NOW);
    assert.deepEqual(ended, { kind: "hold", purchase: p, replacesWeb: null, beside: [] });
  });

  it("ends a web subscription that could still charge when it takes the row from it", () => {
    const p = buy("1");
    const past = { currentPeriodEnd: new Date(NOW.getTime() - DAY) };
    assert.equal((decideHolder(web({ subscriptionStatus: "past_due", ...past }), [p], NOW) as { replacesWeb: string }).replacesWeb, "sub_web");
    const paused = web({ pausedFrom: new Date(NOW.getTime() - DAY), pausedUntil: new Date(NOW.getTime() + DAY) });
    assert.equal((decideHolder(paused, [p], NOW) as { replacesWeb: string }).replacesWeb, "sub_web");
  });

  it("a store lifetime beats a web subscription (which is ended), never a web lifetime", () => {
    const life = buy("9", { planKey: "lifetime", currentPeriodEnd: null });
    assert.deepEqual(decideHolder(web(), [life], NOW), { kind: "hold", purchase: life, replacesWeb: "sub_web", beside: [] });
    assert.equal((decideHolder(web({ cancelAtPeriodEnd: true }), [life], NOW) as { replacesWeb: string | null }).replacesWeb, null, "already ending");
    assert.deepEqual(decideHolder(web({ planInterval: "lifetime", currentPeriodEnd: null }), [life], NOW), { kind: "keep", beside: [life] });
  });

  it("a refunded web lifetime gives way", () => {
    const p = buy("1");
    const refunded = web({ planInterval: "lifetime", subscriptionStatus: "cancelled", currentPeriodEnd: new Date(NOW.getTime() - DAY) });
    assert.deepEqual(decideHolder(refunded, [p], NOW), { kind: "hold", purchase: p, replacesWeb: null, beside: [] });
  });

  it("between store purchases: lifetime, then the one shown, then the longest", () => {
    const month = buy("1");
    const year = buy("2", { planKey: "yearly", currentPeriodEnd: T("2027-12-01T00:00:00Z") });
    const life = buy("3", { planKey: "lifetime", currentPeriodEnd: null, store: "google_play" });
    const pick = (row: HolderRow, ps: MemberPurchase[]) => (decideHolder(row, ps, NOW) as { purchase: MemberPurchase }).purchase.id;
    assert.equal(pick(free, [month, year]), "2");
    assert.equal(pick(heldBy(month), [month, year]), "1", "the shown one stays while it lasts");
    assert.equal(pick(heldBy(month), [month, year, life]), "3");
    const monthEnded = { ...month, status: "expired" };
    assert.equal(pick(heldBy(month), [monthEnded, year]), "2", "the other takes over");
    assert.equal(pick(heldBy(month), [monthEnded]), "1", "and without another, the row records its end");
  });

  it("lets go of a purchase that moved to another account", () => {
    assert.deepEqual(decideHolder(heldBy(buy("1")), [], NOW), { kind: "release" });
  });
});
