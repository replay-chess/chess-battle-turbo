// An in-memory Cache Storage for the worker's unit tests (node has Request/Response but no `caches`). Matching is by
// URL, with `ignoreSearch`; every stored response is a clone, as in browsers.
import type { CacheLike, CachesLike } from "../sw-types";

function urlOf(req: RequestInfo | URL): string {
  if (typeof req === "string") return new URL(req, "https://app.example").href;
  if (req instanceof URL) return req.href;
  return req.url;
}

function strip(url: string): string {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
}

export class FakeCache implements CacheLike {
  readonly entries = new Map<string, Response>();
  async match(req: RequestInfo | URL, options?: CacheQueryOptions): Promise<Response | undefined> {
    const url = urlOf(req);
    const hit = this.entries.get(url) ?? (options?.ignoreSearch ? [...this.entries].find(([k]) => strip(k) === strip(url))?.[1] : undefined);
    return hit?.clone();
  }
  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    this.entries.set(urlOf(req), res.clone());
  }
  async delete(req: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(urlOf(req));
  }
}

export class FakeCaches implements CachesLike {
  readonly stores = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    let c = this.stores.get(name);
    if (!c) this.stores.set(name, (c = new FakeCache()));
    return c;
  }
  async keys(): Promise<string[]> {
    return [...this.stores.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.stores.delete(name);
  }
  async match(req: RequestInfo | URL, options?: MultiCacheQueryOptions): Promise<Response | undefined> {
    for (const c of this.stores.values()) {
      const hit = await c.match(req, options);
      if (hit) return hit;
    }
    return undefined;
  }
}
