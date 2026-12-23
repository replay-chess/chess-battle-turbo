// Callers of the legacy API prefixes (phase-13 interface check R10; owner P13-G). A tombstone answers 410 to every
// request, so a tombstoned prefix must have no caller left anywhere this repository's code runs: the web client sources
// (`app` without its route handlers, `components`, `features`, `lib`, `hooks`) and the socket server and analysis worker,
// which call some legacy web routes server to server. Kept prefixes (LEGACY_KEPT) must still have a caller, so the list
// cannot keep a dead route alive by mistake: when the last caller goes, the prefix moves to LEGACY_TOMBSTONES.
//
// Only string contents count (string literals and the text parts of template literals, read from the TypeScript AST),
// so a comment that mentions a route is not a caller. Files that DEFINE routes rather than call them are not callers:
// route handlers (`app/api`), the route-class and maintenance-area tables, the internal-token route list, the P3
// redirect implementation and this module's own lists. Tests and specs are not callers.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { LEGACY_KEPT, LEGACY_TOMBSTONES } from "./legacy-tombstones";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = path.resolve(WEB, "../..");

/** Where callers live: [root, directory] pairs. */
const SCAN: ReadonlyArray<readonly [string, string]> = [
  [WEB, "app"],
  [WEB, "components"],
  [WEB, "features"],
  [WEB, "lib"],
  [WEB, "hooks"],
  [REPO, "apps/web-socket/src"],
  [REPO, "apps/analysis-worker/src"],
];

/** Files and folders (relative to their scan root) that define routes instead of calling them. */
const NOT_CALLERS = [
  "app/api/",
  "lib/launch/",
  "lib/auth/route-classes/",
  "lib/auth/resolve-user.ts",
  "lib/api/maintenance.ts",
  "lib/services/analysis/legacy-redirect.ts",
];

const SKIP_DIRS = new Set(["node_modules", "generated", "test", "tests", "__tests__", "testing", "fixtures"]);
const SOURCE = /\.(ts|tsx|mts|js|mjs)$/;
const NOT_SOURCE = /\.(test|spec|int\.test)\.(ts|tsx|mts|js|mjs)$|\.d\.ts$/;

export type Caller = { file: string; prefix: string; text: string };

function* files(root: string, dir: string): Generator<string> {
  let entries;
  try {
    entries = readdirSync(path.join(root, dir), { withFileTypes: true });
  } catch {
    return; // a scan directory that does not exist (apps/web has no top-level hooks/ today)
  }
  for (const e of entries) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue;
      yield* files(root, rel);
    } else if (SOURCE.test(e.name) && !NOT_SOURCE.test(e.name)) {
      yield rel;
    }
  }
}

/** The contents of every string literal and template text part of a source file. */
function stringsOf(file: string, text: string): string[] {
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : file.endsWith(".ts") || file.endsWith(".mts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      out.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The prefix as a whole path: followed by the end, a slash or a query. */
const callPattern = (prefix: string) => new RegExp(`${escape(prefix)}(?=$|[/?#])`);

/** Every call of one of `prefixes` under `scan`, minus the route-defining files. */
export function findCallers(
  prefixes: readonly string[],
  scan: ReadonlyArray<readonly [string, string]> = SCAN,
  notCallers: readonly string[] = NOT_CALLERS,
): Caller[] {
  const patterns = prefixes.map((p) => [p, callPattern(p)] as const);
  const found: Caller[] = [];
  for (const [root, dir] of scan) {
    for (const rel of files(root, dir)) {
      if (notCallers.some((n) => (n.endsWith("/") ? rel.startsWith(n) : rel === n))) continue;
      const text = readFileSync(path.join(root, rel), "utf8");
      if (!prefixes.some((p) => text.includes(p))) continue;
      for (const s of stringsOf(rel, text)) {
        for (const [prefix, re] of patterns) {
          if (re.test(s)) found.push({ file: path.relative(REPO, path.join(root, rel)), prefix, text: s.slice(0, 120) });
        }
      }
    }
  }
  return found;
}

describe("tombstoned legacy prefixes have no caller (R10)", () => {
  it("no client, socket or worker source calls a tombstoned prefix", () => {
    const callers = findCallers(LEGACY_TOMBSTONES);
    assert.deepEqual(callers, [], `a tombstone would break these callers (remove the prefix from LEGACY_TOMBSTONES):\n${JSON.stringify(callers, null, 2)}`);
  });

  it("every kept prefix still has a caller (else it belongs in LEGACY_TOMBSTONES)", () => {
    const kept = Object.keys(LEGACY_KEPT);
    const callers = findCallers(kept);
    const orphans = kept.filter((p) => !callers.some((c) => c.prefix === p));
    assert.deepEqual(orphans, [], `no caller left: move these to LEGACY_TOMBSTONES`);
  });
});

describe("the caller scan itself", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rc-tombstone-callers-"));
  const write = (rel: string, body: string) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  };
  write(
    "features/old/Caller.tsx",
    'export async function go(ref: string) {\n  await fetch("/api/user/sync", { method: "POST" });\n  return fetch(`/api/chess/create-ai-game/${ref}?x=1`);\n}\n',
  );
  write("features/old/Comment.ts", "// POST /api/user/sync was the old sync call; /* /api/user/email */\nexport const x = 1;\n");
  write("features/old/Similar.ts", 'export const a = "/api/user/syncs"; export const b = "/api/tournaments/t1";\n');
  write("app/api/user/sync/route.ts", 'export const path = "/api/user/sync";\n');
  write("features/old/Caller.test.ts", 'fetch("/api/user/sync");\n');
  const scan = [[dir, "features"], [dir, "app"]] as const;

  it("goes red when a tombstoned prefix gains a caller (string literal and template literal)", () => {
    const callers = findCallers(LEGACY_TOMBSTONES, scan, ["app/api/"]);
    assert.deepEqual(
      callers.map((c) => [path.basename(c.file), c.prefix]),
      [
        ["Caller.tsx", "/api/user/sync"],
        ["Caller.tsx", "/api/chess/create-ai-game"],
      ],
    );
    // The same assertion as the real check above, on this tree: it fails.
    assert.throws(() => assert.deepEqual(callers, []));
  });

  it("ignores comments, longer names, route handlers and tests", () => {
    const callers = findCallers(["/api/user/sync", "/api/user/email", "/api/tournament"], scan, ["app/api/"]);
    assert.deepEqual([...new Set(callers.map((c) => path.basename(c.file)))], ["Caller.tsx"]);
  });

  it("cleans up", () => {
    rmSync(dir, { recursive: true, force: true });
  });
});
