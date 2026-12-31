// P13-K defect D-K3 (owners: P13-D2 `backfill-all.ts` / `lib/backfill-steps.ts`; P13-J runbook): the window never
// revalidates the catalogue caches of the NEW deployment. The P8 content scripts (B3 catalog-keys, B4
// explanations-to-r2, B11 / J7 / J8 learn-content) purge their tags only with `--revalidate-url` (plan §9.3: "revalidateTag
// from the B3/B4/B11 backfills … so pages rendered during rehearsals never leak into production"), and backfill-all
// passes none. The catalogue volumes live in Next's Data Cache with `revalidate: false` (lib/data/catalog/volumes.ts):
// whatever the deployment cached before the restore (the T-1 d build against the empty production branch, or rehearsal
// branches on the same project) is served until a tag purge. Seen in rehearsal-local-2: every one of the 3,641
// `/openings/<referenceId>` and 45 `/legends/<referenceId>` URLs answered 404 from the restored database until
// `POST /api/internal/revalidate {v:1, tags:["catalog-version"]}`, then 307 to the slug.
// Expected: `backfill-all --revalidate-url <new deployment origin>` passes `--revalidate-url=<origin>` to the catalogue
// steps (and the runbook adds an explicit `catalog-version` purge after the domain move, before warm-cache).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertRevalidateUrl, parseArgs } from "./backfill-all";
import { BACKFILL_STEPS, type StepContext } from "./lib/backfill-steps";

const ORIGIN = "https://replay-chess-launch.vercel.app";

describe("backfill-all: catalogue cache purge on the new deployment", () => {
  it("accepts --revalidate-url", () => {
    assert.doesNotThrow(() => parseArgs(["--apply", "--revalidate-url", ORIGIN]));
  });

  it("passes it to every catalogue step (catalog-keys, explanations-to-r2, learn-content)", () => {
    const ctx = { window: true, env: {}, r2Dir: null, lessonsReviewedBy: "owner", healthUrl: null, revalidateUrl: ORIGIN } as unknown as StepContext;
    for (const id of ["explanations-to-r2", "learn-content", "catalog-keys"]) {
      const step = BACKFILL_STEPS.find((s) => s.id === id);
      assert.ok(step, id);
      const cmds = step.commands(ctx);
      assert.ok(cmds.some((c) => c.apply.some((a) => a === `--revalidate-url=${ORIGIN}` || a === "--revalidate-url")), `${id} apply args carry the revalidate URL`);
    }
  });

  it("adds nothing without a URL (the runbook's explicit purge is then the only one)", () => {
    const ctx = { window: false, env: {}, r2Dir: "/tmp/r2", lessonsReviewedBy: "owner", healthUrl: null, revalidateUrl: null } as unknown as StepContext;
    for (const id of ["explanations-to-r2", "learn-content", "catalog-keys"]) {
      const step = BACKFILL_STEPS.find((s) => s.id === id)!;
      for (const c of step.commands(ctx)) assert.ok(!c.apply.some((a) => a.startsWith("--revalidate-url")), `${id} ${c.script}`);
    }
  });

  it("parseArgs keeps the value; the guard wants https on a production target and loopback on a loopback one", () => {
    assert.equal(parseArgs(["--revalidate-url", ORIGIN]).revalidateUrl, ORIGIN);
    assert.equal(assertRevalidateUrl(`${ORIGIN}/`, true), ORIGIN);
    assert.equal(assertRevalidateUrl("http://127.0.0.1:5900", false), "http://127.0.0.1:5900");
    assert.throws(() => assertRevalidateUrl("http://replay-chess-launch.vercel.app", true), /https/);
    assert.throws(() => assertRevalidateUrl(ORIGIN, false), /loopback/);
    assert.throws(() => assertRevalidateUrl(`${ORIGIN}/api/internal/revalidate`, true), /origin only/);
    assert.throws(() => assertRevalidateUrl("https://u:p@replay-chess-launch.vercel.app", true), /origin only/);
    assert.throws(() => assertRevalidateUrl("not a url", true), /origin/);
  });
});
