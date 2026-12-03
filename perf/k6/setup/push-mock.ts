/**
 * The mock push service of the notify-burst run (phase-10 plan §9.7 `notify-burst.ts`: "fake push endpoints (a local
 * mock push service on the dev VM)"). It stands in for the browsers' push services, the only outside party of the run:
 * every `POST /push/<id>` (what the worker's web-push sends: VAPID-signed, aes128gcm-encrypted, never decrypted here)
 * answers 201 and is counted; `GET /stats` answers `{ received, firstAtMs, lastAtMs, bytesMax }` for k6. Nothing is
 * stored but the counters. Loopback only.
 *
 *   npx tsx perf/k6/setup/push-mock.ts --port 5024
 */
import { createServer } from "node:http";

const i = process.argv.indexOf("--port");
const port = Number(i >= 0 ? process.argv[i + 1] : 5024);
let received = 0;
let firstAtMs: number | null = null;
let lastAtMs: number | null = null;
let bytesMax = 0;

const server = createServer((req, res) => {
  if (req.method === "POST" && req.url?.startsWith("/push/")) {
    let bytes = 0;
    req.on("data", (c: Buffer) => (bytes += c.length));
    req.on("end", () => {
      const now = Date.now();
      received += 1;
      firstAtMs ??= now;
      lastAtMs = now;
      bytesMax = Math.max(bytesMax, bytes);
      res.writeHead(201).end();
    });
    return;
  }
  if (req.method === "GET" && req.url === "/stats") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ received, firstAtMs, lastAtMs, bytesMax }));
    return;
  }
  if (req.method === "POST" && req.url === "/reset") {
    received = 0;
    firstAtMs = null;
    lastAtMs = null;
    bytesMax = 0;
    res.writeHead(204).end();
    return;
  }
  res.writeHead(404).end();
});

server.listen(port, "127.0.0.1", () => console.log(`[push-mock] listening on 127.0.0.1:${port}`));
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => server.close(() => process.exit(0)));
