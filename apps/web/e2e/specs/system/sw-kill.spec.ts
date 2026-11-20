// The emergency service worker (phase-11 plan §7.6, §14.3; §12.3 `sw-kill.spec.ts`, `sw-on`; runbook
// docs/runbooks/rollback.md §"Service worker"): the normal v3 worker is installed (precache, per-user pages, runtime
// caches), then the server answers /sw.js with the SW_KILL_SWITCH=1 build; after one navigation the browser has no
// registration and Cache Storage is empty.
//
// The kill build: `SW_KILL_ARTIFACTS=<dir>` holds `sw.js` and its `worker-*.js` from a `SW_KILL_SWITCH=1` build
// (CI's one-off job; locally `build-e2e.sh SW_KILL_SWITCH=1 NEXT_DIST_DIR=.next-p11kill` then copy public/sw.js and
// the worker it imports). Without it the spec serves worker-kill/index.ts itself, transpiled with TypeScript: the same
// code the kill build imports, without Workbox's empty shell around it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "../review/_lib/review";
import { cacheContents, startOverrideProxy, swControlled } from "./_lib/sw";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** worker-kill/index.ts and its one import as a classic worker script (no bundler in the test). */
function transpiledKillWorker(): string {
  const cjs = (file: string) =>
    ts.transpileModule(readFileSync(path.join(WEB, file), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
  const modules: Record<string, string> = {
    "../worker/sw-types": cjs("worker/sw-types.ts"),
    main: cjs("worker-kill/index.ts"),
  };
  const table = Object.entries(modules)
    .map(([name, code]) => `${JSON.stringify(name)}: function (module, exports, require) {\n${code}\n}`)
    .join(",\n");
  return `(function () {
  var defs = {${table}};
  var cache = {};
  function req(name) {
    if (cache[name]) return cache[name].exports;
    var module = (cache[name] = { exports: {} });
    defs[name](module, module.exports, req);
    return module.exports;
  }
  req("main");
})();`;
}

/** What the server answers for /sw.js and the worker scripts it imports, once the kill build is "deployed". */
function killBuild(): Record<string, string> {
  const dir = process.env.SW_KILL_ARTIFACTS;
  if (dir && existsSync(path.join(dir, "sw.js"))) {
    const files: Record<string, string> = {};
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) files[`/${f}`] = readFileSync(path.join(dir, f), "utf8");
    return files;
  }
  return { "/sw.js": transpiledKillWorker() };
}

test.describe("SW_KILL_SWITCH @p11 @prod-build", () => {
  test.use({ consoleGuard: "report" });

  test("the kill build unregisters the worker and empties Cache Storage after one navigation", async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    // Signed out, through a proxy that can answer /sw.js itself (the browser fetches worker scripts outside the page).
    const proxy = await startOverrideProxy(new Map());
    const use = testInfo.project.use;
    const context = await browser.newContext({ baseURL: proxy.url, viewport: use.viewport ?? null, userAgent: use.userAgent });
    try {
      const page = await context.newPage();
      await page.goto("/about", { waitUntil: "domcontentloaded" });
      await swControlled(page);
      await page.goto("/help", { waitUntil: "domcontentloaded" });
      await expect.poll(async () => Object.keys(await cacheContents(page)), { timeout: 30_000 }).toContain("rc-public");
      const before = Object.keys(await cacheContents(page));
      expect(before.some((n) => n.startsWith("workbox-precache")), `the v3 precache is installed: ${before.join(", ")}`).toBe(true);

      // "Deploy" the kill build: /sw.js (and what it imports) now come from it.
      proxy.set(new Map(Object.entries(killBuild())));

      // One navigation: the browser checks /sw.js (no-cache), installs the kill worker, which takes over, deletes every
      // cache, unregisters itself and reloads the tab it now controls.
      await page.goto("/about", { waitUntil: "domcontentloaded" });
      await expect
        .poll(async () => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length).catch(() => -1), { timeout: 60_000 })
        .toBe(0);
      await expect.poll(async () => page.evaluate(() => caches.keys()).catch(() => ["navigating"]), { timeout: 30_000 }).toEqual([]);
      // No reload loop: the page stays put (a fresh registration of the kill worker never reloads a page).
      const url = page.url();
      await page.waitForTimeout(3_000);
      expect(page.url()).toBe(url);
      await expect(page.locator("body")).toBeVisible();
      expect(await page.evaluate(() => document.readyState)).not.toBe("loading");
    } finally {
      await context.close();
      await proxy.close();
    }
  });
});
