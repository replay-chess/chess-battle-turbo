// The current user of this device, as the service worker knows it (phase-11 plan §7.6 `./user`, D11; api-perf AP-34).
//
// The per-user page cache `rc-pages:u:<ref>` (./pages.ts) is only safe if the worker never serves one member's page
// to another. A service worker cannot read the `Cookie` header (forbidden header) and its globals die whenever the
// browser stops it, so:
//   - the pages tell it: `{ type: "SET_USER", ref }` (lib/pwa/sw-user.ts): the (app) layout's island posts the
//     viewer's ref on every boot, every auth page and signOutEverywhere() post `null`;
//   - it persists the answer in Cache Storage (`rc-meta` → `/__rc/user`, JSON `{ ref, uat }`);
//   - when the ref changes, every other user's `rc-pages:u:*` cache is deleted (null: all of them);
//   - where `self.cookieStore` exists (Chromium) it also reads Clerk's `__client_uat` cookies on each navigation: no
//     signed-in session (missing or "0") means no user, and a session that started after the last SET_USER (another
//     sign-in on this device, before the (app) boot told the worker who it is) is not trusted either, so the page is
//     neither read from nor written to any cache until the next SET_USER.
// Pure of the global scope: every function takes `caches`/`cookieStore`, so worker/user.test.ts runs it in node.
import { isWorkerMessage, serviceWorkerScope, type CachesLike, type CookieStoreLike } from "./sw-types";

export const META_CACHE = "rc-meta";
export const USER_KEY = "/__rc/user";
export const PAGES_PREFIX = "rc-pages:u:";

/** What the worker stores: the member and the Clerk session stamp (`__client_uat`) seen when the page said so. */
export type StoredUser = { ref: string; uat: string | null };

export function pagesCacheName(ref: string): string {
  return `${PAGES_PREFIX}${ref}`;
}

function metaRequest(origin: string): Request {
  return new Request(new URL(USER_KEY, origin).href);
}

/** The newest Clerk session stamp: `__client_uat` or its suffixed twin (dev instances), "0" = signed out. */
export async function readUat(cookieStore: CookieStoreLike | undefined): Promise<string | null | undefined> {
  if (!cookieStore) return undefined; // unknown: the browser has no cookieStore in workers
  try {
    const all = await cookieStore.getAll();
    const stamps = all.filter((c) => c.name === "__client_uat" || c.name.startsWith("__client_uat_")).map((c) => c.value);
    const signedIn = stamps.filter((v) => v && v !== "0");
    if (!signedIn.length) return null;
    return signedIn.sort((a, b) => Number(b) - Number(a))[0] ?? null;
  } catch {
    return undefined;
  }
}

export async function readStoredUser(caches: CachesLike, origin: string): Promise<StoredUser | null> {
  try {
    const meta = await caches.open(META_CACHE);
    const res = await meta.match(metaRequest(origin));
    if (!res) return null;
    const body = (await res.json()) as Partial<StoredUser> | null;
    return body && typeof body.ref === "string" && body.ref ? { ref: body.ref, uat: typeof body.uat === "string" ? body.uat : null } : null;
  } catch {
    return null;
  }
}

/** Deletes every `rc-pages:u:*` cache except `keep`'s. Returns the names deleted. */
export async function deleteOtherUsersPages(caches: CachesLike, keep: string | null): Promise<string[]> {
  const keepName = keep ? pagesCacheName(keep) : null;
  const names = (await caches.keys()).filter((n) => n.startsWith(PAGES_PREFIX) && n !== keepName);
  await Promise.all(names.map((n) => caches.delete(n)));
  return names;
}

/**
 * SET_USER: stores the ref (with the session stamp of this moment) and drops every other user's pages. `null`
 * forgets the user and drops every user's pages: pages are then neither read nor cached until the next SET_USER.
 */
export async function setUser(
  caches: CachesLike,
  origin: string,
  ref: string | null,
  cookieStore?: CookieStoreLike,
): Promise<void> {
  const meta = await caches.open(META_CACHE);
  if (ref === null) {
    await meta.delete(metaRequest(origin));
  } else {
    const uat = (await readUat(cookieStore)) ?? null;
    const body: StoredUser = { ref, uat };
    await meta.put(metaRequest(origin), new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
  }
  await deleteOtherUsersPages(caches, ref);
}

/** PURGE_USER (sign-out): every user's pages and the stored user go. */
export async function purgeUsers(caches: CachesLike, origin: string): Promise<void> {
  const meta = await caches.open(META_CACHE);
  await meta.delete(metaRequest(origin));
  await deleteOtherUsersPages(caches, null);
}

/**
 * The user a navigation may be cached for, or null (no cache read, no cache write). Null when no page said who is
 * signed in, when Clerk's cookie says nobody is, or when the session changed after the page said so.
 */
export async function currentUser(caches: CachesLike, origin: string, cookieStore?: CookieStoreLike): Promise<string | null> {
  const stored = await readStoredUser(caches, origin);
  if (!stored) return null;
  const uat = await readUat(cookieStore);
  if (uat === undefined) return stored.ref; // no cookieStore here: the SET_USER messages are the only signal
  if (uat === null) return null; // signed out
  if (stored.uat !== null && uat !== stored.uat) return null; // another session since the page told us
  return stored.ref;
}

const scope = serviceWorkerScope();
if (scope) {
  scope.addEventListener("message", (event) => {
    const msg = event.data;
    if (!isWorkerMessage(msg) || msg.type !== "SET_USER") return;
    event.waitUntil(setUser(scope.caches, scope.location.origin, msg.ref, scope.cookieStore).catch(() => undefined));
  });
}
