// P21 · Coach cancellation (plan §8.1 P21; api-perf AP-02, P7 D19; interface check N12). Local: apps/web/vercel.json
// (the file the project reads) gives both coach streaming routes `supportsCancellation: true` and `maxDuration: 60`,
// and both route files exist. The deployed abort test on the `launch` deployment: owner tick.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { tickParts } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const COACH_STREAM_ROUTES = ["app/api/coach/messages/route.ts", "app/api/coach/messages/[ref]/retry/route.ts"] as const;
const TICKS = [{ id: "P21.deployed-abort", what: "the deployed abort test on the launch deployment passed (closing the stream stops the function)" }] as const;

export function vercelJsonParts(webRoot: string): Part[] {
  const cfg = JSON.parse(readFileSync(path.join(webRoot, "vercel.json"), "utf8")) as { functions?: Record<string, { maxDuration?: number; supportsCancellation?: boolean }> };
  return COACH_STREAM_ROUTES.map((r) => {
    const f = cfg.functions?.[r];
    if (!existsSync(path.join(webRoot, r))) return fail(r, "route file missing");
    if (!f) return fail(r, "no functions entry in apps/web/vercel.json");
    const bad = [f.supportsCancellation === true ? null : "supportsCancellation", f.maxDuration === 60 ? null : `maxDuration ${f.maxDuration ?? "unset"}`].filter(Boolean);
    return bad.length ? fail(r, `wrong: ${bad.join(", ")}`) : pass(r, "supportsCancellation, maxDuration 60");
  });
}

export default defineCheck({
  id: "P21",
  title: "Coach streaming routes cancel: vercel.json supportsCancellation + maxDuration 60; deployed abort test",
  kind: "local",
  ticks: TICKS,
  async run(ctx) {
    return result([...vercelJsonParts(path.join(ctx.root, "apps/web")), ...tickParts(ctx, TICKS)]);
  },
});
