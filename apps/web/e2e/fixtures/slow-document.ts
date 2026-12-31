// A reverse proxy in front of the e2e web server that can hold back the streamed part of an HTML document.
//
// Next streams a page in flushes: the shell (layouts, a route's loading.tsx fallback, or the whole page when no
// Suspense boundary is pending), then each Suspense segment (`<div hidden id="S:n">` + the `$RC` reveal script) and
// the RSC payload (`<script>(self.__next_f=…`, then `self.__next_f.push(…)` chunks) as the server finishes them. With
// `hold(ms)` on, a matching document passes through up to whichever comes first, the first streamed segment or the
// RSC payload, and everything from there on is buffered for `ms`, even when the server sent the whole page in one
// flush (a warm server often does). The browser has the shell's HTML and scripts but cannot hydrate (no payload yet)
// while Clerk and the stores load: the slow-server case.
//
// `reset(match)` makes the proxy drop the connection of matching requests without an answer: a network error in the
// middle of a load, as a flaky mobile network gives (offline emulation fails requests before a service worker sees
// them; this reaches the worker's own fetch). It
// is the slow-server case (a busy CI runner, a cold database) on demand, without any hook in the app.
//
// Everything else (assets, /api, RSC requests, other documents) passes through untouched, except that the proxy
// stands in for the app's origin: an /api/* request's Origin and Referer are rewritten to the app's (the middleware's
// same-site check), a redirect back to the app's origin is rewritten to the proxy's, and Host stays the proxy's
// (Clerk's development handshake returns to it; with the app's Host it returned to the app's port and left the proxy). Cookies ignore the port,
// so a context signed in on the proxy origin is signed in on the app too. localStorage does not: a spec that uses the
// proxy runs the whole flow on the proxy origin (seat `contextOptions.baseURL`).
import http from "node:http";
import type { AddressInfo } from "node:net";

export type SlowDocumentProxy = {
  /** http://localhost:<port> */
  url: string;
  /** Buffers the streamed part (segments, RSC payload) of the next matching documents for `ms` (0 = pass through). */
  hold(ms: number): void;
  /** Documents whose flushes were held, newest last (pathname, flushes held, bytes held). */
  held(): readonly { path: string; chunks: number; bytes: number }[];
  /** Drops the connection of every request whose pathname matches (null: none). */
  reset(match: ((pathname: string) => boolean) | null): void;
  /** Pathnames whose connection was dropped. */
  resets(): readonly string[];
  /** Delays the answer to every request whose pathname matches by `ms` (null: none). */
  delay(match: ((pathname: string) => boolean) | null, ms?: number): void;
  /** Answers every request whose pathname matches with `status` and an empty JSON error itself (null: none): a server
   * that is reachable but failing (a 503 from the platform). */
  fail(match: ((pathname: string) => boolean) | null, status?: number): void;
  /**
   * fix-r3: the next `count` requests that match are LOST: accepted and never answered (the connection stays open until
   * close()), as a request that never reaches the function after the connection is up. `kind` tells a page load from
   * the router's RSC fetch and an /api call.
   */
  lose(match: ((pathname: string, kind: RequestKind) => boolean) | null, count?: number): void;
  /** Pathnames (with their kind) of the requests that were lost. */
  lost(): readonly { path: string; kind: RequestKind }[];
  close(): Promise<void>;
};

export type RequestKind = "document" | "rsc" | "api" | "other";

export async function startSlowDocumentProxy(opts: {
  target: number;
  /** Which documents may be held (pathname). */
  match: (pathname: string) => boolean;
  /**
   * Hold from the tag that contains this text instead of from the streamed part: the browser gets the document up to
   * there, and may paint it, before the rest (a document painted mid-parse, as a busy device does).
   */
  splitAt?: string;
}): Promise<SlowDocumentProxy> {
  let holdMs = 0;
  /** The proxy's own origin, known once it listens. */
  let self = "";
  const log: { path: string; chunks: number; bytes: number }[] = [];

  let resetMatch: ((pathname: string) => boolean) | null = null;
  let delayMatch: ((pathname: string) => boolean) | null = null;
  let delayMs = 0;
  let failMatch: ((pathname: string) => boolean) | null = null;
  let failStatus = 503;
  const resetLog: string[] = [];
  let loseMatch: ((pathname: string, kind: RequestKind) => boolean) | null = null;
  let loseLeft = 0;
  const lostLog: { path: string; kind: RequestKind }[] = [];
  /** Where the streamed part starts: the first Suspense segment or the RSC payload, whichever comes first. */
  const STREAMED = [Buffer.from('<div hidden id="S:'), Buffer.from("<script>(self.__next_f=")];
  const streamedAt = (chunk: Buffer) => {
    if (opts.splitAt !== undefined) {
      const i = chunk.indexOf(opts.splitAt);
      return i < 0 ? -1 : chunk.lastIndexOf("<", i);
    }
    const hits = STREAMED.map((m) => chunk.indexOf(m)).filter((i) => i >= 0);
    return hits.length ? Math.min(...hits) : -1;
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (resetMatch?.(url.pathname)) {
      resetLog.push(url.pathname);
      req.socket.destroy();
      return;
    }
    if (loseMatch && loseLeft > 0) {
      const kind: RequestKind = url.pathname.startsWith("/api/")
        ? "api"
        : req.headers.rsc
          ? "rsc"
          : req.method === "GET" && /text\/html/.test(req.headers.accept ?? "")
            ? "document"
            : "other";
      if (loseMatch(url.pathname, kind)) {
        loseLeft--;
        lostLog.push({ path: url.pathname, kind });
        return; // never answered: the connection stays open until close()
      }
    }
    if (failMatch?.(url.pathname)) {
      res.writeHead(failStatus, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: { code: "unavailable", message: "e2e proxy failure" } }));
      return;
    }
    const isDocument =
      req.method === "GET" &&
      /text\/html/.test(req.headers.accept ?? "") &&
      !req.headers.rsc &&
      !req.headers["next-router-state-tree"];
    if (delayMatch?.(url.pathname) && delayMs > 0 && !(req as { __delayed?: boolean }).__delayed) {
      (req as { __delayed?: boolean }).__delayed = true;
      setTimeout(() => server.emit("request", req, res), delayMs);
      return;
    }
    const holding = isDocument && holdMs > 0 && opts.match(url.pathname) ? holdMs : 0;
    const appOrigin = `http://localhost:${opts.target}`;
    // Host stays the proxy's (Clerk's development handshake returns to the Host it saw, so it comes back here, and a
    // server action's Origin must match it). Only /api/* requests name the app's origin in Origin and Referer: the
    // middleware's same-site check for API mutations compares Origin with the app's own origin.
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    if (url.pathname.startsWith("/api/")) {
      if (headers.origin === self) headers.origin = appOrigin;
      if (typeof headers.referer === "string" && headers.referer.startsWith(`${self}/`)) headers.referer = appOrigin + headers.referer.slice(self.length);
    }
    // Uncompressed upstream, so one upstream chunk is one server flush.
    if (holding) headers["accept-encoding"] = "identity";
    const up = http.request(
      { host: "127.0.0.1", port: opts.target, method: req.method, path: req.url, headers },
      (upRes) => {
        const outHeaders = { ...upRes.headers };
        if (typeof outHeaders.location === "string" && outHeaders.location.startsWith(appOrigin)) {
          outHeaders.location = self + outHeaders.location.slice(appOrigin.length);
        }
        res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, outHeaders);
        if (!holding) {
          upRes.pipe(res);
          return;
        }
        const entry = { path: url.pathname, chunks: 0, bytes: 0 };
        log.push(entry);
        const buffered: Buffer[] = [];
        let shellDone = false;
        let released = false;
        let ended = false;
        const release = () => {
          released = true;
          for (const c of buffered.splice(0)) res.write(c);
          if (ended) res.end();
        };
        const hold = (chunk: Buffer) => {
          buffered.push(chunk);
          entry.chunks++;
          entry.bytes += chunk.length;
        };
        upRes.on("data", (chunk: Buffer) => {
          if (!shellDone) {
            const at = streamedAt(chunk);
            if (at < 0) {
              res.write(chunk);
              return;
            }
            shellDone = true;
            if (at > 0) res.write(chunk.subarray(0, at));
            hold(chunk.subarray(at));
            setTimeout(release, holding);
            return;
          }
          if (released) res.write(chunk);
          else hold(chunk);
        });
        upRes.on("end", () => {
          ended = true;
          if (released || !shellDone) res.end();
        });
        upRes.on("error", () => res.destroy());
      },
    );
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  // No WebSocket upgrades through the proxy (bot games open no socket).
  server.on("upgrade", (_req, socket) => socket.destroy());

  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  self = `http://localhost:${port}`;
  return {
    url: self,
    hold(ms) {
      holdMs = ms;
    },
    held: () => log,
    reset(match) {
      resetMatch = match;
    },
    resets: () => resetLog,
    delay(match, ms = 0) {
      delayMatch = match;
      delayMs = ms;
    },
    fail(match, status = 503) {
      failMatch = match;
      failStatus = status;
    },
    lose(match, count = 1) {
      loseMatch = match;
      loseLeft = match ? count : 0;
    },
    lost: () => lostLog,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
