// P13-K defect D-K1 (owner: P13-D2, apps/web/scripts/launch/lib/pg-tools.ts): a declined confirmation exits 0.
// `confirmWrite` returns false both for a dry run (correct: exit 0) and for a prompt answered with anything but `yes`
// (or no terminal, which answers no); `main` then returns 0, so `restore-data --apply`, `restore-full --apply`,
// `run-sql --apply` and `migrate --apply` report success without writing. A runbook step or a script that checks `$?`
// carries on as if the restore had happened. Expected: a declined write exits non-zero (1).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { main } from "./pg-tools";

describe("pg-tools: a declined confirmation", () => {
  for (const argv of [
    ["restore-data", "--to", "new", "--in", "/nonexistent/data.dump", "--apply"],
    ["migrate", "--to", "new", "--upto", "all", "--apply"],
  ]) {
    it(`${argv[0]} --apply without a yes exits non-zero (nothing was written)`, async () => {
      const saved = process.env.PROD_DIRECT_URL;
      process.env.PROD_DIRECT_URL = "postgresql://u:p@127.0.0.1:1/newprod"; // loopback, never connected: the prompt comes first
      try {
        const lines: string[] = [];
        const rc = await main(argv, (s) => lines.push(s));
        assert.notEqual(rc, 0, `declined write reported success: ${lines.join(" | ")}`);
      } finally {
        if (saved === undefined) delete process.env.PROD_DIRECT_URL;
        else process.env.PROD_DIRECT_URL = saved;
      }
    });
  }

  it("a dry run (no --apply) still exits 0", async () => {
    process.env.PROD_DIRECT_URL = "postgresql://u:p@127.0.0.1:1/newprod";
    const rc = await main(["restore-data", "--to", "new", "--in", "/nonexistent/data.dump"], () => {});
    assert.equal(rc, 0);
  });
});
