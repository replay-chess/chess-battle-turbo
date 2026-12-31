// P7 · R2 buckets and the media host (plan §8.1 P7). Live: HEAD on five public objects of https://media.playchess.tech
// (the committed puzzle manifest's version: its manifest.json and four shards, or the --media-sample keys) → 200 with
// `Cache-Control: public, max-age=31536000, immutable`. Bucket existence, privacy and lifecycle rules need S3
// credentials preflight never holds: owner ticks.
import { readFileSync } from "node:fs";
import path from "node:path";
import { manifestPath, shardPath } from "../../../../lib/train/puzzle-shards";
import { livePart, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const MEDIA_ORIGIN = "https://media.playchess.tech";
const TICKS = [
  { id: "P7.media-bucket", what: "bucket replay-chess-media: custom domain media.playchess.tech active, puzzle shards and media uploaded" },
  { id: "P7.backups-bucket", what: "bucket replay-backups: private; lifecycle neon/production/daily/ 14 d, neon/production/weekly/ 28 d, legacy/ 30 d" },
  { id: "P7.uploads-exports", what: "buckets replay-uploads and replay-exports exist; replay-exports lifecycle 7 d" },
] as const;

/** The default sample: `puzzles/<version>/manifest.json` and the first four bands of the first theme. */
export function defaultMediaSamples(root: string): string[] {
  const m = JSON.parse(readFileSync(path.join(root, "packages/chess-training/puzzles/manifest.v1.json"), "utf8")) as { version: string; themes: Record<string, Record<string, number>> };
  const [theme, bands] = Object.entries(m.themes)[0]!;
  const shards = Object.keys(bands).slice(0, 4).map((b) => `puzzles/${shardPath(m.version, theme, Number(b))}`);
  return [`puzzles/${manifestPath(m.version)}`, ...shards];
}

export function judgeCacheControl(value: string | null): boolean {
  const v = (value ?? "").toLowerCase();
  return v.includes("public") && /max-age=31536000\b/.test(v) && v.includes("immutable");
}

export default defineCheck({
  id: "P7",
  title: "R2: media host objects (200, immutable caching), backups/uploads/exports buckets and lifecycles",
  kind: "live",
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const keys = ctx.inputs.mediaSamples?.length ? ctx.inputs.mediaSamples : defaultMediaSamples(ctx.root);
    const parts: Part[] = await livePart("media objects", async () => {
      const bad: string[] = [];
      for (const k of keys) {
        const r = await ctx.http(`${MEDIA_ORIGIN}/${k.replace(/^\/+/, "")}`, { method: "HEAD", label: "media object" });
        if (r.status !== 200) bad.push(`${k}: HTTP ${r.status}`);
        else if (!judgeCacheControl(r.headers.get("cache-control"))) bad.push(`${k}: Cache-Control "${r.headers.get("cache-control") ?? ""}"`);
      }
      return bad.length ? fail("media objects", bad.join("; ")) : pass("media objects", `${keys.length} objects: 200, public, max-age=31536000, immutable`);
    });
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
