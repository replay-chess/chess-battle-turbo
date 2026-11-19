// revalidateCatalog (phase-08 plan §8.11): dedupe, grammar, one failure never skips the others, failures reported.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { revalidateCatalog } from "./revalidate";

function deps(failOn: string[] = []) {
  const calls: string[] = [];
  const reports: { failed: string[]; err: unknown }[] = [];
  return {
    calls,
    reports,
    deps: {
      revalidate: (tag: string) => {
        calls.push(tag);
        if (failOn.includes(tag)) throw new Error(`boom ${tag}`);
      },
      report: (failed: string[], err: unknown) => reports.push({ failed, err }),
    },
  };
}

describe("revalidateCatalog", () => {
  it("revalidates each tag once, in order", () => {
    const d = deps();
    const out = revalidateCatalog(["legends", "legend:paul-morphy", "legends", "catalog-version"], d.deps);
    assert.deepEqual(d.calls, ["legends", "legend:paul-morphy", "catalog-version"]);
    assert.deepEqual(out, { revalidated: ["legends", "legend:paul-morphy", "catalog-version"], failed: [] });
    assert.equal(d.reports.length, 0);
  });
  it("a failing tag is reported (catalog.revalidate_failed) and the rest still run; nothing throws", () => {
    const d = deps(["positions"]);
    const out = revalidateCatalog(["positions", "position:opera-game"], d.deps);
    assert.deepEqual(d.calls, ["positions", "position:opera-game"]);
    assert.deepEqual(out.failed, ["positions"]);
    assert.deepEqual(out.revalidated, ["position:opera-game"]);
    assert.equal(d.reports.length, 1);
    assert.deepEqual(d.reports[0]!.failed, ["positions"]);
  });
  it("a tag outside the grammar is never sent to revalidateTag", () => {
    const d = deps();
    const out = revalidateCatalog(["Legends", "openings:c"], d.deps);
    assert.deepEqual(d.calls, ["openings:c"]);
    assert.deepEqual(out.failed, ["Legends"]);
    assert.equal(d.reports.length, 1);
  });
});
