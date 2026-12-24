// Who reads a legal document (docs/native R28, docs/native/BACKEND-COMPLIANCE.md C4). Each document is one function of
// its reader, so the website's pages and the apps' native screens (GET /api/content/legal/{id}) share one text and
// differ only where the difference is written down:
//   web            the pages on playchess.tech
//   ios, android   an app: no price, no checkout and no guarantee of the website, no link to /pricing, and only the
//                  store that charges this reader is named
//   app            an app that did not say which: both stores are named
export const LEGAL_READERS = ["web", "app", "ios", "android"] as const;
export type LegalReader = (typeof LEGAL_READERS)[number];

export const inApp = (reader: LegalReader): boolean => reader !== "web";

/** The words that change with the store. The web page describes purchases in both. */
export type StoreWords = {
  /** "You buy from …" */
  seller: string;
  /** Where to cancel. */
  cancel: string;
  /** Who decides on refunds, and where to ask. */
  refunds: string;
  /** "… in the App Store". */
  store: string;
};

const APPLE: StoreWords = {
  seller: "Apple",
  cancel: "in the settings of your Apple Account",
  refunds: "Apple (reportaproblem.apple.com)",
  store: "in the App Store",
};
const GOOGLE: StoreWords = {
  seller: "Google",
  cancel: "in Google Play",
  refunds: "Google Play",
  store: "on Google Play",
};
const BOTH: StoreWords = {
  seller: "Apple or Google",
  cancel: "in the settings of your Apple Account or in Google Play",
  refunds: "Apple (reportaproblem.apple.com) or by Google Play",
  store: "in the App Store or on Google Play",
};

export function storeWords(reader: LegalReader): StoreWords {
  return reader === "ios" ? APPLE : reader === "android" ? GOOGLE : BOTH;
}
