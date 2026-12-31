// P13-K defect D-K2 (owner: P13-D2, apps/web/scripts/launch/lib/pg-tools.ts `runTool`): a tool that stops reading stdin
// early crashes the launch tool with an unhandled EPIPE. `archiveList` (`pg-tools list`, the window's step-2 check
// "pg_restore --list OK") streams the WHOLE archive into `pg_restore --list`, which exits after the TOC; the rest of the
// file is written into a closed pipe and `child.stdin` has no 'error' listener, so Node throws `write EPIPE` and the
// process dies (rehearsal-local-2 attempt 2: "0 TOC entries", exit 1, on a 414 kB archive; a real dump of production
// size makes it near certain). Expected: the stdin pipe's EPIPE is ignored and the child's exit status decides.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { runTool } from "./pg-tools";

const dir = mkdtempSync(path.join(tmpdir(), "rc-pgtools-epipe-"));
after(() => rmSync(dir, { recursive: true, force: true }));

describe("pg-tools runTool: a child that exits before reading all of stdin", () => {
  it("resolves with the child's status instead of crashing on EPIPE", async () => {
    const big = path.join(dir, "archive.bin");
    writeFileSync(big, Buffer.alloc(16 * 1024 * 1024, 7)); // far more than a pipe buffer
    const errors: unknown[] = [];
    const onUncaught = (e: unknown) => errors.push(e);
    process.on("uncaughtException", onUncaught);
    try {
      const r = await runTool(["/bin/sh", "-c", "exit 0"], [], {}, { stdinFile: big });
      await new Promise((res) => setTimeout(res, 200));
      assert.equal(r.status, 0);
      assert.deepEqual(errors.map((e) => (e as NodeJS.ErrnoException).code), [], "no uncaught EPIPE");
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });
});
