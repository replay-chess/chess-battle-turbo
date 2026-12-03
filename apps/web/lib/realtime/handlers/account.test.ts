// export:ready handler (phase-10 plan §5.4): frames parsed strictly, the cached status becomes `ready` for the same
// export, a frame for another export (or no cache) refetches instead, resync stales once, the hold released on stop.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import type { ExportStatusDTO } from "@repo/contracts/http/account";
import { qk } from "@/lib/api/keys";
import { exportReadyOf, subscribeAccountEvents } from "./account";

function fakeRealtime() {
  const handlers = new Map<string, (f: unknown) => void>();
  let hello: ((h: unknown, resync: boolean) => void) | null = null;
  const holds: string[] = [];
  const useqs: number[] = [];
  return {
    holds,
    useqs,
    emit: (event: string, frame: unknown) => handlers.get(event)?.(frame),
    hello: (resync: boolean) => hello?.({}, resync),
    rt: {
      acquire: (h: string) => {
        holds.push(h);
        return () => void holds.splice(holds.indexOf(h), 1);
      },
      on: <F>(event: string, fn: (f: F) => void) => {
        handlers.set(event, fn as (f: unknown) => void);
        return () => void handlers.delete(event);
      },
      noteUseq: (n: number) => void useqs.push(n),
      onHello: (fn: (h: unknown, resync: boolean) => void) => {
        hello = fn;
        return () => void (hello = null);
      },
    },
  };
}

const NOW = new Date("2026-11-02T10:00:00.000Z");
const REF = "cexport000000000000000001";
const queued: ExportStatusDTO = { ref: REF, status: "queued", requestedAt: NOW.toISOString(), readyAt: null, expiresAt: null, nextAllowedAt: "2026-11-03T10:00:00.000Z" };

describe("export:ready", () => {
  it("parses only well-formed v1 frames", () => {
    assert.deepEqual(exportReadyOf({ v: 1, jobRef: REF, expiresAt: "2026-11-09T10:00:00.000Z" }), { jobRef: REF, expiresAt: "2026-11-09T10:00:00.000Z" });
    assert.equal(exportReadyOf({ v: 2, jobRef: REF, expiresAt: "2026-11-09T10:00:00.000Z" }), null);
    assert.equal(exportReadyOf({ v: 1, jobRef: "", expiresAt: "x" }), null);
    assert.equal(exportReadyOf({ v: 1, jobRef: REF, expiresAt: "not a date" }), null);
    assert.equal(exportReadyOf(null), null);
  });
  it("flips the cached status to ready with no request; another export's frame refetches; resync stales", async () => {
    const f = fakeRealtime();
    const qc = new QueryClient();
    qc.setQueryData(qk.account.exportStatus(), queued);
    const invalidated: unknown[] = [];
    const cache = {
      getQueryData: qc.getQueryData.bind(qc),
      setQueryData: qc.setQueryData.bind(qc),
      invalidateQueries: async (f2: { queryKey: unknown }) => void invalidated.push(f2.queryKey),
    } as unknown as Parameters<typeof subscribeAccountEvents>[1];
    const stop = subscribeAccountEvents(f.rt as never, cache, () => NOW);
    assert.deepEqual(f.holds, ["user"]);
    f.emit("export:ready", { v: 1, jobRef: REF, expiresAt: "2026-11-09T10:00:00.000Z", useq: 7 });
    const ready = qc.getQueryData<ExportStatusDTO>(qk.account.exportStatus())!;
    assert.equal(ready.status, "ready");
    assert.equal(ready.expiresAt, "2026-11-09T10:00:00.000Z");
    assert.equal(ready.readyAt, NOW.toISOString());
    assert.deepEqual(f.useqs, [7]);
    assert.deepEqual(invalidated, []);
    f.emit("export:ready", { v: 1, jobRef: "cother0000000000000000001", expiresAt: "2026-11-09T10:00:00.000Z" });
    assert.deepEqual(invalidated, [qk.account.exportStatus()]);
    f.hello(false);
    assert.equal(invalidated.length, 1);
    f.hello(true);
    assert.equal(invalidated.length, 2);
    stop();
    assert.deepEqual(f.holds, []);
    qc.clear();
  });
});
