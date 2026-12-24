// How a store purchase is written on the member's users row (pure and client-safe; docs/runbooks/store-billing.md):
//
//   subscriptionId        "app_store:<original transaction id>" | "google_play:<sha256 of the purchase token>"
//   subscriptionProductId "app_store:monthly" … our plan, not the store's product id (that one is in store_purchases)
//   billingProvider       "app_store" | "google_play" while the store holds the row
//
// The prefix is what every reader goes by: a web provider's ids are UUIDs, so an id with a store prefix can never be
// mistaken for one, no reader needs another column, and no code path can send a store purchase to the web provider.
import { STORE_IDS, VIEW_PLAN_KEYS, type MembershipManager, type StoreId, type ViewPlanKey } from "@repo/contracts/http/billing.plain";

export { STORE_IDS, type MembershipManager, type StoreId };

/** Is this value (users."billingProvider", store_purchases.store) one of the stores? */
export function isStoreId(v: string | null | undefined): v is StoreId {
  return typeof v === "string" && (STORE_IDS as readonly string[]).includes(v);
}

/** The store of an id written by this module, or null for a web provider's id (and for no id at all). */
export function storeOf(id: string | null | undefined): StoreId | null {
  if (!id) return null;
  const colon = id.indexOf(":");
  if (colon <= 0) return null;
  const prefix = id.slice(0, colon);
  return isStoreId(prefix) ? prefix : null;
}

/** users."subscriptionId" of a store purchase. */
export function storeSubscriptionId(store: StoreId, purchaseKey: string): string {
  return `${store}:${purchaseKey}`;
}

/** The store_purchases."purchaseKey" of a users."subscriptionId", or null for a web subscription. */
export function purchaseKeyOf(subscriptionId: string | null | undefined): { store: StoreId; purchaseKey: string } | null {
  const store = storeOf(subscriptionId);
  return store ? { store, purchaseKey: subscriptionId!.slice(store.length + 1) } : null;
}

/** users."subscriptionProductId" of a store purchase. */
export function storeProductId(store: StoreId, planKey: ViewPlanKey): string {
  return `${store}:${planKey}`;
}

/** The plan of a `storeProductId`, or null for any other product id. */
export function parseStoreProductId(productId: string | null | undefined): { store: StoreId; planKey: ViewPlanKey } | null {
  const store = storeOf(productId);
  if (!store) return null;
  const key = productId!.slice(store.length + 1);
  return (VIEW_PLAN_KEYS as readonly string[]).includes(key) ? { store, planKey: key as ViewPlanKey } : null;
}

/** Who bills the membership of a users row: a store, the web provider, or null when it never held one. */
export function managedByOf(row: { subscriptionId?: string | null; billingCustomerId?: string | null }): MembershipManager | null {
  return storeOf(row.subscriptionId) ?? (row.subscriptionId || row.billingCustomerId ? "web" : null);
}

const MAY_CHARGE: ReadonlySet<string> = new Set(["on_hold", "past_due", "paused"]);

/** Statuses in which a store may still charge or resume its subscription although access may be over (retry, hold, pause). */
export function storeMayStillCharge(status: string | null | undefined): boolean {
  return MAY_CHARGE.has(status ?? "");
}
