// A proxy in front of the app that can play the pre-launch site (legacy-sw.spec.ts; phase-13 plan §12.3). A service
// worker's script and its update checks are fetched by the browser, not the page, so Playwright's routing never sees
// them; a server on its own origin does. Mode "legacy": `/` is the synthetic old page (./index.html) and `/sw.js` the
// synthetic old worker (./sw.js with ./precache-manifest.json inlined); everything else goes to the app. Mode "new":
// everything goes to the app, i.e. the site has been switched to the new build. The browser keeps the proxy's origin
// throughout, so the old worker, its caches and the storage keys stay where the new build finds them.
//
// Requests to the app keep the proxy's Host (so Clerk's development handshake returns here); the app's absolute
// redirects are rewritten back to the proxy, and API calls carry the app's origin (the cross-site check), as
// e2e/fixtures/slow-document.ts does. SYNTHETIC data only (interface check R5).
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));

const HELD = "/__legacy/held";

export type LegacyMode = "legacy" | "new";

export type LegacySiteProxy = {
  /** http://localhost:<port> */
  url: string;
  mode(next: LegacyMode): void;
  /** How many document requests reached the app for `pathname` (any mode). */
  documents(pathname: string): number;
  /** A path the proxy never answers (the request stays open until the page or the proxy closes). */
  held: string;
  /** How many requests to `held` are open. */
  holding(): number;
  close(): Promise<void>;
};

/** The synthetic old worker with its precache list inlined. */
export function legacyServiceWorkerSource(): string {
  const manifest = JSON.parse(readFileSync(path.join(DIR, "precache-manifest.json"), "utf8")) as { entries: unknown[] };
  return readFileSync(path.join(DIR, "sw.js"), "utf8").replace("= __LEGACY_PRECACHE_MANIFEST__;", `= ${JSON.stringify(manifest.entries)};`);
}

export async function startLegacySiteProxy(target: number): Promise<LegacySiteProxy> {
  let mode: LegacyMode = "legacy";
  let self = "";
  const docs = new Map<string, number>();
  const legacy: Record<string, { type: string; body: string }> = {
    "/": { type: "text/html; charset=utf-8", body: readFileSync(path.join(DIR, "index.html"), "utf8") },
    "/sw.js": { type: "application/javascript; charset=utf-8", body: legacyServiceWorkerSource() },
  };

  const open = new Set<http.ServerResponse>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === HELD) {
      open.add(res);
      res.on("close", () => open.delete(res));
      return;
    }
    const own = mode === "legacy" ? legacy[url.pathname] : undefined;
    if (own) {
      res.writeHead(200, { "content-type": own.type, "cache-control": "public, max-age=0, must-revalidate" });
      res.end(own.body);
      return;
    }
    const isDocument =
      req.method === "GET" && /text\/html/.test(req.headers.accept ?? "") && !req.headers.rsc && !req.headers["next-router-state-tree"];
    if (isDocument) docs.set(url.pathname, (docs.get(url.pathname) ?? 0) + 1);
    const appOrigin = `http://localhost:${target}`;
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    if (url.pathname.startsWith("/api/")) {
      if (headers.origin === self) headers.origin = appOrigin;
      if (typeof headers.referer === "string" && headers.referer.startsWith(`${self}/`)) headers.referer = appOrigin + headers.referer.slice(self.length);
    }
    const up = http.request({ host: "127.0.0.1", port: target, method: req.method, path: req.url, headers }, (upRes) => {
      const out = { ...upRes.headers };
      if (typeof out.location === "string" && out.location.startsWith(appOrigin)) out.location = self + out.location.slice(appOrigin.length);
      res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, out);
      upRes.pipe(res);
    });
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  self = `http://localhost:${port}`;
  return {
    url: self,
    mode(next) {
      mode = next;
    },
    documents: (pathname) => docs.get(pathname) ?? 0,
    held: HELD,
    holding: () => open.size,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
