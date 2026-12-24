// Why a store purchase was refused. The routes turn these into the envelope (./purchases.server.ts purchaseError); the
// message names the rule, never the purchase.
export type PurchaseRefusal =
  /** Not a genuine, readable purchase of this app. */
  | "purchase_invalid"
  /** A product this server does not sell. */
  | "purchase_product_unknown"
  /** A test purchase on the live server, or a live one on a test server. */
  | "purchase_wrong_environment"
  /** The app did not tell the store whose purchase it is. */
  | "purchase_unbound"
  /** It belongs to another ReplayChess account. */
  | "purchase_in_use"
  /** A signed transaction too old to be trusted on its own. */
  | "purchase_stale";

export class PurchaseRefusedError extends Error {
  constructor(readonly reason: PurchaseRefusal) {
    super(`store purchase refused: ${reason}`);
    this.name = "PurchaseRefusedError";
  }
}
