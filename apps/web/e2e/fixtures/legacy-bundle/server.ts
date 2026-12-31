// The legacy-client static server (phase-13 plan §12.3 `rehearsal-legacy-client.spec.ts`; interface check R5): one
// origin that first plays the pre-launch bundle (mode "legacy": the SYNTHETIC page of ./index.html + ./app.js, the old
// service worker shared with ../legacy-sw) and then the switched site (mode "new": every request goes to the app). The
// browser keeps this origin throughout, so the old worker, its caches and the storage keys stay where the new build
// finds them, as in a real returning tab.
//
// - /socket.io/* (HTTP and WebSocket upgrade) goes to the socket target in both modes, with the Origin header set to an
//   origin the socket allows (the app's origin): the old bundle connected from the site's own origin.
// - Everything else that is not the legacy bundle goes to the app target. A loopback app keeps this server's Host
//   (Clerk's development handshake then returns here) and its absolute redirects are rewritten back to this origin; a
//   remote app (next.playchess.tech) gets its own Host.
// Targets come from the caller: the local production-mode build and the private socket box for a local run, the
// `launch` preview and wss://ws-next for a rehearsal. Nothing here is fetched from the internet.
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo, Socket } from "node:net";
import path from "node:path";
import tls from "node:tls";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { legacyServiceWorkerSource } from "../legacy-sw/server";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export type BundleMode = "legacy" | "new";

export type LegacyBundleServer = {
  /** http://localhost:<port> */
  url: string;
  mode(next: BundleMode): void;
  /** Requests that reached the socket target (HTTP + upgrades). */
  socketRequests(): number;
  close(): Promise<void>;
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function legacyFiles(): Record<string, { type: string; body: string | Buffer }> {
  const page = { type: "text/html; charset=utf-8", body: readFileSync(path.join(DIR, "index.html"), "utf8") };
  return {
    "/": page,
    "/sw.js": { type: "application/javascript; charset=utf-8", body: legacyServiceWorkerSource() },
    "/__legacy/app.js": { type: "application/javascript; charset=utf-8", body: readFileSync(path.join(DIR, "app.js"), "utf8") },
    "/__legacy/socket.io.min.js": {
      type: "application/javascript; charset=utf-8",
      body: readFileSync(path.join(path.dirname(require.resolve("socket.io-client/package.json")), "dist/socket.io.min.js")),
    },
  };
}

export async function startLegacyBundleServer(opts: { port: number; app: string; socket: string; socketOrigin: string }): Promise<LegacyBundleServer> {
  const app = new URL(opts.app);
  const socketTarget = new URL(opts.socket);
  const appLocal = LOOPBACK.has(app.hostname);
  const files = legacyFiles();
  let mode: BundleMode = "legacy";
  let self = "";
  let socketHits = 0;

  const transport = (u: URL) => (u.protocol === "https:" ? https : http);
  const portOf = (u: URL) => Number(u.port || (u.protocol === "https:" ? 443 : 80));

  function proxy(req: http.IncomingMessage, res: http.ServerResponse, target: URL, headers: http.OutgoingHttpHeaders) {
    const up = transport(target).request(
      { host: target.hostname, port: portOf(target), method: req.method, path: req.url, headers, servername: target.hostname },
      (upRes) => {
        const out = { ...upRes.headers };
        if (typeof out.location === "string" && out.location.startsWith(app.origin)) out.location = self + out.location.slice(app.origin.length);
        res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, out);
        upRes.pipe(res);
      },
    );
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/socket.io/")) {
      socketHits++;
      proxy(req, res, socketTarget, { ...req.headers, host: socketTarget.host, origin: opts.socketOrigin });
      return;
    }
    const own = mode === "legacy" ? files[url.pathname] : undefined;
    if (own) {
      res.writeHead(200, { "content-type": own.type, "cache-control": "public, max-age=0, must-revalidate" });
      res.end(own.body);
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    if (!appLocal) headers.host = app.host;
    if (url.pathname.startsWith("/api/")) {
      // The app refuses a cross-site mutation: API calls carry the app's own origin, as on the old site.
      if (headers.origin === self) headers.origin = app.origin;
      if (typeof headers.referer === "string" && headers.referer.startsWith(`${self}/`)) headers.referer = app.origin + headers.referer.slice(self.length);
    }
    proxy(req, res, app, headers);
  });

  // WebSocket upgrades of /socket.io/: a raw tunnel with the rewritten Origin and Host.
  server.on("upgrade", (req: http.IncomingMessage, client: Socket, head: Buffer) => {
    if (!(req.url ?? "").startsWith("/socket.io/")) {
      client.destroy();
      return;
    }
    socketHits++;
    const secure = socketTarget.protocol === "https:" || socketTarget.protocol === "wss:";
    const upstream = secure
      ? tls.connect({ host: socketTarget.hostname, port: portOf(socketTarget), servername: socketTarget.hostname })
      : net.connect({ host: socketTarget.hostname, port: portOf(socketTarget) });
    upstream.once(secure ? "secureConnect" : "connect", () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i]!;
        const lower = name.toLowerCase();
        if (lower === "host" || lower === "origin") continue;
        lines.push(`${name}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`Host: ${socketTarget.host}`, `Origin: ${opts.socketOrigin}`, "", "");
      upstream.write(lines.join("\r\n"));
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    const end = () => {
      client.destroy();
      upstream.destroy();
    };
    upstream.on("error", end);
    client.on("error", end);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, "127.0.0.1", () => resolve());
  });
  self = `http://localhost:${(server.address() as AddressInfo).port}`;
  return {
    url: self,
    mode(next) {
      mode = next;
    },
    socketRequests: () => socketHits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
