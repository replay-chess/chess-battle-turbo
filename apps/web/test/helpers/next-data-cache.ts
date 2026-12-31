// Next's real Data Cache for Node tests (phase-11 plan §12.2 "0 DB statements with warm loaders"). Outside a Next server
// `unstable_cache` throws "incrementalCache missing"; this installs Next's own IncrementalCache (the file-system
// handler with its in-memory LRU, nothing flushed to disk) as `globalThis.__incrementalCache`, so a loader behind
// `cachedData()` / `unstable_cache` really caches: the first call runs its statement, the second is served from the
// cache (JSON round trip included), and `revalidateTag()` invalidates by tag exactly as in production.
//
//   const cache = installNextDataCache();
//   …
//   await cache.revalidateTag("positions");
//   cache.uninstall();
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IncrementalCache as IncrementalCacheType } from "next/dist/server/lib/incremental-cache";

// What a Next server sets at startup (node-environment): its request stores are AsyncLocalStorage instances, created
// when next/cache first loads. Set before any Next module is required (they are required lazily below).
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
const require = createRequire(import.meta.url);

type Global = typeof globalThis & { __incrementalCache?: unknown };

export type InstalledDataCache = {
  revalidateTag(tag: string | string[]): Promise<void>;
  uninstall(): void;
};

export function installNextDataCache(): InstalledDataCache {
  const g = globalThis as Global;
  const previous = g.__incrementalCache;
  const dir = mkdtempSync(path.join(tmpdir(), "rc-data-cache-"));
  const { IncrementalCache } = require("next/dist/server/lib/incremental-cache") as { IncrementalCache: typeof IncrementalCacheType };
  const { nodeFs } = require("next/dist/server/lib/node-fs-methods") as typeof import("next/dist/server/lib/node-fs-methods");
  const cache = new IncrementalCache({
    fs: nodeFs,
    dev: false,
    flushToDisk: false,
    minimalMode: false,
    serverDistDir: dir,
    requestHeaders: {},
    maxMemoryCacheSize: 64 * 1024 * 1024,
    fetchCacheKeyPrefix: "",
    getPrerenderManifest: () => ({
      version: 4,
      routes: {},
      dynamicRoutes: {},
      notFoundRoutes: [],
      preview: { previewModeId: "test", previewModeSigningKey: "test", previewModeEncryptionKey: "test" },
    }),
  });
  g.__incrementalCache = cache;
  return {
    // Next's file-system handler records only a tag's FIRST revalidation (`if (!tagsManifest.has(tag)) set(…)`), so a
    // second revalidateTag of the same tag in one process was a no-op here while production purges every time
    // (fix-r4: the search statement suite purges the catalogue tags before each cold case). Forget it first.
    revalidateTag: (tag) => {
      const { tagsManifest } = require("next/dist/server/lib/incremental-cache/tags-manifest.external") as { tagsManifest: Map<string, number> };
      for (const t of typeof tag === "string" ? [tag] : tag) tagsManifest.delete(t);
      return cache.revalidateTag(tag);
    },
    uninstall() {
      g.__incrementalCache = previous;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
