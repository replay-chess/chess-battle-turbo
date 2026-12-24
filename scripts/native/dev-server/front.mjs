// Port 3100: hands every request to this worktree's `next start`, except the few calls that only the deployed dev site can
// do, because they need the keys of the dev box (socket server and worker). Those go to the dev site with the caller's own
// Bearer token. Both sites share the database and the Clerk instance, so the apps see one backend.
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { DEV_SITE, NEXT_PORT, PORT, ROOT } from "./env.mjs";

/** [methods, path, why]. docs/native/BACKEND.md has the same table. */
export const FORWARDED = [
  ["GET", /^\/api\/socket-token$/, "signed with the dev socket's key"],
  ["POST", /^\/api\/challenges\/[^/]+\/(accept|decline)$/, "tells the other player through the socket server"],
  ["POST", /^\/api\/tournaments\/[^/]+\/(participants|start|end)$/, "tells the arena room and its schedule"],
  ["DELETE", /^\/api\/tournaments\/[^/]+\/participants\/me$/, "tells the arena room"],
  ["POST PATCH", /^\/api\/admin\/tournaments(\/.*)?$/, "sets the arena schedule on the socket server"],
  ["POST", /^\/api\/games\/[^/]+\/complete$/, "wakes the analysis worker"],
  ["POST", /^\/api\/review\/[^/]+\/(analyse|retry|legend\/compute)$/, "wakes the analysis worker"],
  ["GET", /^\/api\/review\/[^/]+\/status$/, "wakes the worker again when a job was missed"],
  ["POST", /^\/api\/me\/games\/review-batch$/, "wakes the analysis worker"],
  ["POST", /^\/api\/train\/weakness\/recompute$/, "wakes the worker"],
  ["POST", /^\/api\/train\/sessions(\/[^/]+\/extend)?$/, "reads the full puzzle set"],
  ["POST", /^\/api\/accounts\/(chesscom(\/lookup)?|(chesscom|lichess)\/sync)$/, "wakes the import worker"],
  ["GET", /^\/api\/import\/status$/, "wakes the import worker again when a job was missed"],
  ["POST", /^\/api\/import\/[^/]+\/retry$/, "wakes the import worker"],
  ["POST", /^\/api\/me\/avatar\/upload-url$/, "needs the photo storage keys"],
];

export const forwardedRule = (method, pathname) => FORWARDED.find(([methods, re]) => methods.split(" ").includes(method) && re.test(pathname));

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const DEV = new URL(DEV_SITE);
const SHARDS = path.join(ROOT, "packages/chess-fixtures/puzzles/shards");
const local = new http.Agent({ keepAlive: true, maxSockets: 256 });
const remote = new https.Agent({ keepAlive: true, maxSockets: 32 });

function servePuzzles(pathname, res) {
  const m = /^\/puzzles\/(v[0-9]{1,3}\/(?:manifest|[A-Za-z][A-Za-z0-9]{1,29}\/[0-9]{1,2})\.json)$/.exec(pathname);
  const file = m && path.join(SHARDS, m[1]);
  if (!file || !existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=31536000, immutable" });
  res.end(readFileSync(file));
}

function handler(log) {
  return (req, res) => {
    const pathname = req.url.split("?")[0];
    if (req.method === "GET" && pathname.startsWith("/puzzles/")) return servePuzzles(pathname, res);

    // Only an app (or the rig) is sent on: a browser's cookies belong to this host.
    const forward = /^bearer /i.test(req.headers.authorization ?? "") && forwardedRule(req.method, pathname);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.has(k)));
    // Always our own view of the caller, never one the caller sends.
    delete headers["x-forwarded-host"];
    delete headers["x-forwarded-proto"];
    delete headers["x-forwarded-for"];
    delete headers["x-real-ip"];
    if (forward) {
      headers.host = DEV.host;
      delete headers.cookie;
    } else {
      headers["x-forwarded-for"] = "127.0.0.1";
    }

    const t0 = Date.now();
    const upstream = (forward ? https : http).request(
      forward
        ? { host: DEV.hostname, port: 443, servername: DEV.hostname, method: req.method, path: req.url, headers, agent: remote }
        : { host: "localhost", port: NEXT_PORT, method: req.method, path: req.url, headers, agent: local },
      (up) => {
        const out = Object.fromEntries(Object.entries(up.headers).filter(([k]) => !HOP.has(k)));
        out["x-rc-served-by"] = forward ? "dev-site" : "local";
        res.writeHead(up.statusCode ?? 502, out);
        res.flushHeaders();
        up.pipe(res);
        up.on("error", () => res.destroy());
        if (pathname.startsWith("/api/")) up.on("end", () => log(`${req.method} ${pathname} ${up.statusCode} ${Date.now() - t0}ms${forward ? " dev-site" : ""}`));
      },
    );
    upstream.on("error", (err) => {
      log(`${req.method} ${pathname} failed: ${err.code ?? err.message}`);
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: { code: "upstream_unavailable", message: "The local backend is not answering. Run scripts/native/dev-server.sh status.", requestId: "front" } }));
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  };
}

/** Listens on the loopback addresses only: the server runs with test hooks on, so the network must not reach it. */
export async function startFront(log) {
  const listen = (host) =>
    new Promise((resolve, reject) => {
      const s = http.createServer(handler(log));
      s.requestTimeout = 120_000;
      s.once("error", reject);
      s.listen({ port: PORT, host, ipv6Only: host === "::1" }, () => resolve(s));
    });
  return Promise.all([listen("127.0.0.1"), listen("::1")]);
}
