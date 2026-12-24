// The two association files that let the apps open this site's links (docs/native R2, R8;
// 10-play-tournaments-social.md §11). Pure: the ids come from lib/native/config.ts, the routes in app/.well-known/ only
// answer. Neither Apple nor Google follows a redirect for these files, so they are served by the host that serves the
// site (www; the apex redirects) and by the dev host.
//
// APP_LINK_PATHS is the one list of paths an app may claim. The Android manifest and the iOS entitlement tests use the
// same paths; a new path is added here first.
import { androidCertFingerprints, androidPackage, iosAppId } from "./config";

type Env = Readonly<Record<string, string | undefined>>;

/** What opens in the app (Apple's pattern syntax: `*` is any run of characters, `/` included). */
export const APP_LINK_PATHS: readonly string[] = [
  // play, invites, tournaments (10 §11.1)
  "/play*",
  "/queue",
  "/challenge/new",
  "/join/*",
  "/s/*",
  "/game/*",
  "/tournaments*",
  "/t/*",
  "/join-tournament/*",
  // what a notification opens
  "/review/*",
  "/train*",
  "/games*",
  "/settings*",
  // the rest of the app
  "/onboarding*",
  "/home",
  "/coach",
  "/practice*",
  "/learn/*",
  "/legends*",
  "/openings*",
  "/analysis/*",
  "/u/*",
  "/p/*",
  "/@*",
  "/profile*",
  "/r/*",
  // the return from Lichess (R8)
  "/native/lichess",
];

/** Always the browser: the API, auth, payments (never a purchase page inside the app, R4), mail links, legal pages. */
export const BROWSER_ONLY_PATHS: readonly string[] = [
  "/api/*",
  "/admin/*",
  "/sign-in*",
  "/sign-up*",
  "/sso-callback*",
  "/checkout/*",
  "/pricing*",
  "/email/*",
  "/.well-known/*",
  "/tournament/*",
  "/delete-account",
  "/terms",
  "/privacy",
  "/cookies",
  "/licenses",
];

/** `/.well-known/apple-app-site-association`, or null while IOS_APP_ID is not set. */
export function appleAssociation(env: Env = process.env): object | null {
  const id = iosAppId(env);
  if (!id) return null;
  return {
    applinks: {
      details: [
        {
          appIDs: [id],
          // The first match decides, so the exclusions come first.
          components: [
            ...BROWSER_ONLY_PATHS.map((p) => ({ "/": p, exclude: true })),
            ...APP_LINK_PATHS.map((p) => ({ "/": p })),
          ],
        },
      ],
    },
    webcredentials: { apps: [id] },
  };
}

/** `/.well-known/assetlinks.json`, or null while ANDROID_PACKAGE or ANDROID_CERT_SHA256 is not set. */
export function androidAssetLinks(env: Env = process.env): object[] | null {
  const pkg = androidPackage(env);
  const certs = androidCertFingerprints(env);
  if (!pkg || certs.length === 0) return null;
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
      target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: certs },
    },
  ];
}

/** 200 `application/json` with an hour of cache, or an uncached 404 while the ids are not set. */
export function associationResponse(body: object | null): Response {
  if (!body) {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" },
  });
}
