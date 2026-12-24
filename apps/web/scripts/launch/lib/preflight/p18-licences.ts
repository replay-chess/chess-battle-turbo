// P18 · Licences and assets (plan §8.1 P18; feasibility LIC-2, LIC-5, LIC-6). Local:
//   - apps/web/THIRD_PARTY.md names a source and a licence for public/sounds/, public/chess-icons/ and the hashed
//     Stockfish engine files (a line naming the directory or the file AND a licence);
//   - legend portraits: the catalogue renders a portrait only with a recorded licence and credit (D8-18,
//     lib/catalog/legends.ts `portraitLicence` / `portraitCredit`), otherwise initials;
//   - COPYING and SOURCE.txt sit next to every hashed engine directory under public/workers/;
//   - the production npm trees (web, web-socket, analysis-worker, @repo/chess-analysis; `pnpm licenses list --prod`,
//     the same reading as packages/chess-analysis/scripts/license-check.ts) hold no AGPL/GPL package except the
//     allow-listed `stockfish` (GPL-3.0, shipped with COPYING and SOURCE.txt); packages with an unknown licence need the
//     owner to record their licence.
// Live: COPYING and SOURCE.txt answer 200 next to the hashed engine files on the launch deployment.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { findings } from "../../../../../../packages/chess-analysis/scripts/license-check";
import { livePart, type PreflightContext } from "./context";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

export const LICENCE_FILTERS = ["web", "web-socket", "analysis-worker", "@repo/chess-analysis"] as const;
export const ALLOWED_GPL = new Set(["stockfish"]);
export const LAUNCH_ORIGIN = "https://next.playchess.tech";
const LICENCE = /\b(MIT|ISC|BSD|Apache|A?GPL|LGPL|MPL|CC0|CC[- ]BY(?:-SA)?|OFL|public domain|own work|Unlicense)\b/i;

/** Hashed engine directories (public/workers/sf<NN>-<hash>/ with a stockfish-*.js). */
export function engineDirs(webRoot: string): string[] {
  const base = path.join(webRoot, "public/workers");
  if (!existsSync(base)) return [];
  return readdirSync(base).filter((d) => statSync(path.join(base, d)).isDirectory() && readdirSync(path.join(base, d)).some((f) => /^stockfish-.*\.js$/.test(f)));
}

/**
 * The engine folder the client loads: `sf18-<ENGINE_HASH>` from features/engine/manifest.ts (tracked; kept equal to the
 * files by build-engine-assets.mjs). The deployed-notice check asks the site for this folder, so it does not depend on
 * which folders happen to be built in the local checkout (a fresh clone has none: CI run 51576800122). Null when the
 * line cannot be read.
 */
export function deployedEngineDir(webRoot: string): string | null {
  const file = path.join(webRoot, "features/engine/manifest.ts");
  if (!existsSync(file)) return null;
  const m = /^export const ENGINE_HASH = "([0-9a-f]{12})";$/m.exec(readFileSync(file, "utf8"));
  return m ? `sf18-${m[1]}` : null;
}

export function thirdPartyParts(webRoot: string): Part[] {
  const file = path.join(webRoot, "THIRD_PARTY.md");
  if (!existsSync(file)) return [fail("THIRD_PARTY.md", "missing")];
  const lines = readFileSync(file, "utf8").split("\n");
  const covered = (needle: RegExp) => lines.some((l) => needle.test(l) && LICENCE.test(l));
  const groups: { name: string; dir: string; needle: RegExp }[] = [
    { name: "sounds", dir: "public/sounds", needle: /public\/sounds/ },
    { name: "chess icons", dir: "public/chess-icons", needle: /public\/chess-icons/ },
    { name: "engine files", dir: "public/workers", needle: /stockfish-\d+|public\/workers\/sf\d+/i },
  ];
  const parts: Part[] = [];
  for (const g of groups) {
    const dir = path.join(webRoot, g.dir);
    const files = existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => !statSync(path.join(dir, f)).isDirectory() && !/(^|\/)(COPYING|SOURCE\.txt|manifest\.json)$/.test(f) && !/^engine-shim\.js$/.test(f)) : [];
    if (files.length === 0) {
      parts.push(pass(g.name, `no files under ${g.dir}`));
      continue;
    }
    const uncovered = covered(g.needle) ? [] : files.filter((f) => !lines.some((l) => l.includes(path.basename(f)) && LICENCE.test(l)));
    parts.push(uncovered.length ? fail(g.name, `THIRD_PARTY.md names no source and licence for ${g.dir}/ (${uncovered.length} file(s), e.g. ${uncovered.slice(0, 3).join(", ")})`) : pass(g.name, `${files.length} file(s) covered`));
  }
  return parts;
}

export function portraitPart(webRoot: string): Part {
  const f = path.join(webRoot, "lib/catalog/legends.ts");
  const src = existsSync(f) ? readFileSync(f, "utf8") : "";
  return /portraitLicence/.test(src) && /portraitCredit/.test(src)
    ? pass("legend portraits", "rendered only with a recorded licence and credit (D8-18), else initials")
    : fail("legend portraits", "lib/catalog/legends.ts no longer gates portraits on licence and credit");
}

export function engineNoticeParts(webRoot: string): Part[] {
  const dirs = engineDirs(webRoot);
  if (dirs.length === 0) return [fail("engine notices", "no hashed engine directory under public/workers")];
  const missing = dirs.flatMap((d) => ["COPYING", "SOURCE.txt"].filter((f) => !existsSync(path.join(webRoot, "public/workers", d, f))).map((f) => `${d}/${f}`));
  return [missing.length ? fail("engine notices", `missing ${missing.join(", ")}`) : pass("engine notices", `COPYING and SOURCE.txt next to ${dirs.join(", ")}`)];
}

type LicensesJson = Parameters<typeof findings>[0];

export function licenceGatePart(ctx: Pick<PreflightContext, "exec" | "root">): Part {
  const forbidden: string[] = [];
  const unknown: string[] = [];
  for (const filter of LICENCE_FILTERS) {
    const r = ctx.exec("pnpm", ["licenses", "list", "--prod", "--json", "--filter", filter], { cwd: ctx.root, timeoutMs: 180_000 });
    if (r.status !== 0) return owner("npm licences", `pnpm licenses list --filter ${filter} failed (exit ${r.status})`);
    const text = r.stdout.trim();
    const json = (text ? JSON.parse(text) : {}) as LicensesJson;
    for (const f of findings(json)) {
      if (f.reason === "forbidden" && !ALLOWED_GPL.has(f.name)) forbidden.push(`${f.name} (${f.license}, ${filter})`);
      if (f.reason === "unknown") unknown.push(`${f.name} (${filter})`);
    }
  }
  if (forbidden.length) return fail("npm licences", `AGPL/GPL in a production tree: ${[...new Set(forbidden)].join(", ")}`);
  if (unknown.length) return owner("npm licences", `no AGPL/GPL (stockfish allow-listed); licence unknown, record it in THIRD_PARTY.md: ${[...new Set(unknown)].join(", ")}`);
  return pass("npm licences", "no AGPL/GPL (stockfish allow-listed)");
}

export default defineCheck({
  id: "P18",
  title: "Licences: THIRD_PARTY.md, legend portraits, engine COPYING/SOURCE.txt, npm production trees",
  kind: "local",
  async run(ctx: PreflightContext) {
    const web = path.join(ctx.root, "apps/web");
    const parts: Part[] = [...thirdPartyParts(web), portraitPart(web), ...engineNoticeParts(web), licenceGatePart(ctx)];
    const deployed = deployedEngineDir(web);
    if (!deployed) parts.push(fail("deployed notices", "ENGINE_HASH not found in features/engine/manifest.ts"));
    for (const d of deployed ? [deployed] : []) {
      parts.push(
        ...(await livePart(`deployed notices ${d}`, async () => {
          const bad: string[] = [];
          for (const f of ["COPYING", "SOURCE.txt"]) {
            const r = await ctx.http(`${LAUNCH_ORIGIN}/workers/${d}/${f}`, { method: "HEAD", label: "engine notice" });
            if (r.status !== 200) bad.push(`${f}: HTTP ${r.status}`);
          }
          return bad.length ? fail(`deployed notices ${d}`, bad.join("; ")) : pass(`deployed notices ${d}`, "COPYING and SOURCE.txt answer 200");
        })),
      );
    }
    return result(parts);
  },
});
