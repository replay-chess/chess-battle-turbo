/**
 * Preference merge (P10 §8.10, §5.3): last write wins per leaf. Pure and zod-free, so the client store, the server
 * writer and the tests share it without pulling the schemas into a client bundle.
 *
 * - `mergePrefs(stored, patch)`: deep merge per key; arrays replace; `null` in a patch removes the stored leaf, so the
 *   schema's default applies again when the document is parsed (`PreferencesV1.parse(mergePrefs(stored, patch))`
 *   also strips unknown keys and fills every missing section with its defaults).
 * - Per-leaf `dirtyAt`: the client stamps every leaf it changes; when the server's merged document comes back (PATCH
 *   response, `prefs:updated` from another device, a BroadcastChannel message), `adoptServerDoc` takes the server's
 *   value only for leaves the client has not changed since the request was sent, so a stale server document never
 *   overwrites a newer local change (R13).
 */

/** The stored document's size cap (§6.3 `user_settings.prefs` ≤ 4 KB, UTF-8 JSON). */
export const PREFS_MAX_BYTES = 4096;

export type PrefsDoc = Record<string, unknown>;
/** Leaf path ("board.theme", "notifications.channels.challenge.push") → when the client changed it (epoch ms). */
export type DirtyMap = Readonly<Record<string, number>>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep merge per leaf: objects merge per key, arrays and scalars replace, `null` removes the leaf. */
export function mergePrefs(stored: unknown, patch: unknown): PrefsDoc {
  const base: PrefsDoc = isPlainObject(stored) ? { ...stored } : {};
  if (!isPlainObject(patch)) return base;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) {
      delete base[key];
      continue;
    }
    if (isPlainObject(value)) {
      base[key] = mergePrefs(base[key], value);
      continue;
    }
    base[key] = Array.isArray(value) ? [...value] : value;
  }
  return base;
}

/** The leaf paths of a document or a patch (arrays and `null` count as leaves). */
export function leafPaths(doc: unknown, prefix = ""): string[] {
  if (!isPlainObject(doc)) return prefix ? [prefix] : [];
  const out: string[] = [];
  for (const [key, value] of Object.entries(doc)) {
    if (value === undefined) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(value) && Object.keys(value).length > 0) out.push(...leafPaths(value, path));
    else out.push(path);
  }
  return out;
}

/** Reads a leaf by path; undefined when any step is missing. */
export function getLeaf(doc: unknown, path: string): unknown {
  let cur: unknown = doc;
  for (const key of path.split(".")) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Writes a leaf by path into a copy (creating objects on the way); `undefined` removes it. */
export function setLeaf(doc: PrefsDoc, path: string, value: unknown): PrefsDoc {
  const keys = path.split(".");
  const root: PrefsDoc = { ...doc };
  let cur: Record<string, unknown> = root;
  keys.forEach((key, i) => {
    if (i === keys.length - 1) {
      if (value === undefined) delete cur[key];
      else cur[key] = value;
      return;
    }
    const next = isPlainObject(cur[key]) ? { ...(cur[key] as Record<string, unknown>) } : {};
    cur[key] = next;
    cur = next;
  });
  return root;
}

/** Stamps every leaf of `patch` with `at` (a newer stamp replaces an older one). */
export function markDirty(dirty: DirtyMap, patch: unknown, at: number): DirtyMap {
  const next: Record<string, number> = { ...dirty };
  for (const path of leafPaths(patch)) next[path] = Math.max(at, next[path] ?? 0);
  return next;
}

/**
 * Adopts a server document: every leaf takes the server's value, except leaves the client changed after `since`
 * (the moment the request carrying its earlier changes was sent), which keep the local value and stay dirty. A leaf
 * path that is dirty at an object level ("notifications.channels.challenge") protects everything below it.
 */
export function adoptServerDoc(local: PrefsDoc, server: PrefsDoc, dirty: DirtyMap, since: number): { doc: PrefsDoc; dirty: DirtyMap } {
  const keep = Object.entries(dirty)
    .filter(([, at]) => at > since)
    .map(([path]) => path);
  let doc: PrefsDoc = structuredCloneSafe(server);
  for (const path of keep) {
    const value = getLeaf(local, path);
    doc = setLeaf(doc, path, value === undefined ? undefined : structuredCloneSafe(value));
  }
  const stillDirty: Record<string, number> = {};
  for (const path of keep) stillDirty[path] = dirty[path]!;
  return { doc, dirty: stillDirty };
}

/** The changed leaves between two documents as a patch (what the store sends after a debounce). */
export function diffPrefs(before: unknown, after: unknown): PrefsDoc {
  let patch: PrefsDoc = {};
  const paths = new Set([...leafPaths(before), ...leafPaths(after)]);
  for (const path of paths) {
    const a = getLeaf(before, path);
    const b = getLeaf(after, path);
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    // An emptied object on one side: its leaves on the other side are diffed one by one.
    if (isPlainObject(a) && isPlainObject(b)) continue;
    patch = setLeaf(patch, path, b === undefined ? null : b);
  }
  return patch;
}

/** UTF-8 size of the JSON document. */
export function prefsByteSize(doc: unknown): number {
  return new TextEncoder().encode(JSON.stringify(doc)).length;
}

/** True when the document fits the 4 KB column cap (the writer refuses a patch that would exceed it). */
export function fitsPrefsCap(doc: unknown, max = PREFS_MAX_BYTES): boolean {
  return prefsByteSize(doc) <= max;
}

function structuredCloneSafe<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}
