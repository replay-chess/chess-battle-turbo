#!/usr/bin/env node
/* global process */
// Marketing document size gate (phase-11 plan §9.1 "Marketing document (HTML + flight) ≤ 60 KB compressed", §12.6).
//
// Requests each path from a running `next start` the way a browser does (Accept: text/html, Accept-Encoding: gzip,
// no cookie) and counts the bytes on the wire, as `curl --compressed -w '%{size_download}'` does. A static marketing
// document carries its RSC flight inline, so this is the whole first load before scripts. Fails when a document is not
// 200, is not HTML, or is over the budget.
//
//   node apps/web/scripts/qa/check-document-size.mjs --base http://localhost:3000 [--max-kb 60] [--json <file>] / /pricing …
import http from "node:http";
import https from "node:https";
import { writeFileSync } from "node:fs";

export const DEFAULT_MAX_KB = 60;

/** Parses the CLI: --base, --max-kb, --json, then the paths. */
export function parseArgs(argv) {
  const out = { base: "http://localhost:3000", maxKB: DEFAULT_MAX_KB, json: null, paths: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") out.base = argv[++i];
    else if (a === "--max-kb") out.maxKB = Number(argv[++i]);
    else if (a === "--json") out.json = argv[++i];
    else out.paths.push(a);
  }
  if (!out.paths.length) out.paths = ["/"];
  if (!Number.isFinite(out.maxKB) || out.maxKB <= 0) throw new Error("--max-kb must be a positive number");
  return out;
}

/** One verdict: what failed for a measured document, or null. */
export function verdict({ path, status, contentType, bytes }, maxKB) {
  if (status !== 200) return `${path}: status ${status}, expected 200`;
  if (!/text\/html/.test(contentType ?? "")) return `${path}: content-type ${contentType}, expected text/html`;
  if (bytes > maxKB * 1000) return `${path}: ${(bytes / 1000).toFixed(1)} kB compressed is over the ${maxKB} kB budget`;
  return null;
}

function measure(base, path) {
  const url = new URL(path, base);
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(url, { headers: { accept: "text/html", "accept-encoding": "gzip, br" } }, (res) => {
      let bytes = 0;
      res.on("data", (chunk) => (bytes += chunk.length));
      res.on("end", () =>
        resolve({
          path,
          status: res.statusCode,
          contentType: res.headers["content-type"],
          encoding: res.headers["content-encoding"] ?? "identity",
          setCookie: Boolean(res.headers["set-cookie"]),
          bytes,
        }),
      );
      res.on("error", reject);
    });
    req.setTimeout(60_000, () => req.destroy(new Error(`${path}: timed out`)));
    req.on("error", reject);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rows = [];
  for (const p of args.paths) rows.push(await measure(args.base, p));
  const failures = rows.map((r) => verdict(r, args.maxKB)).filter(Boolean);
  console.log(`### Marketing documents (budget ${args.maxKB} kB compressed)\n`);
  console.log("| Path | Status | Encoding | Compressed | Set-Cookie |\n|---|---|---|---|---|");
  for (const r of rows) console.log(`| ${r.path} | ${r.status} | ${r.encoding} | ${(r.bytes / 1000).toFixed(1)} kB | ${r.setCookie ? "yes" : "no"} |`);
  if (args.json) writeFileSync(args.json, JSON.stringify({ maxKB: args.maxKB, rows, failures }, null, 2));
  if (failures.length) {
    console.error(`\nFAIL\n${failures.map((f) => `  - ${f}`).join("\n")}`);
    process.exit(1);
  }
  console.log("\nOK");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
