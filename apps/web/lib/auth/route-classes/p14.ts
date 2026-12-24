// Route classes of the native apps' public pages (docs/native R2, R8, R13; 10-play-tournaments-social.md §11.2).
// Pure data; the classifier is ./index.ts.
//
// All static (`public_static`: Clerk never runs). Apple's and Google's fetchers follow no redirect, so the two
// association files must never meet Clerk's handshake; the Lichess return page holds an authorization code in its URL,
// which a redirect to sign-in would copy into another URL; the account-deletion page must open signed out (Google Play).

export const publicPages: readonly string[] = [];

export const staticPages: readonly string[] = [
  "/.well-known/apple-app-site-association",
  "/.well-known/assetlinks.json",
  "/native/lichess",
  "/delete-account",
];

export const memberPages: readonly string[] = [];

export const signedInPages: readonly string[] = [];

export const noClerkApi: readonly string[] = [];
