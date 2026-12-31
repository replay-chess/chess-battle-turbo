// The coach stream's pre-stream errors through the one global reaction (phase-07 plan §5.3, §5.8): the coach calls
// `reactToApiError(err, { kind: "stream", meta: { paywall: "inline", rateLimitUi: "inline", errorUi: "inline" } })`.
// 401 still opens the session flow (the draft is kept by the coach); 402 never navigates; 429 `rate_limited` and
// `fair_use_limit` never toast, navigate or count down globally; 5xx stay inline.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { ApiError, reactToApiError, resetApiErrorDeps, setApiErrorDeps, toApiError, type ApiQueryMeta } from "./errors";

const COACH_META = { paywall: "inline", rateLimitUi: "inline", errorUi: "inline" } satisfies ApiQueryMeta;

describe("coach stream reactions", () => {
  let calls: { guard: number; replace: string[]; errors: string[]; warnings: string[]; toasts: string[]; exceptions: unknown[] };
  const g = globalThis as { window?: unknown };
  let hadWindow = false;

  beforeEach(() => {
    hadWindow = "window" in g;
    if (!hadWindow) g.window = {};
    calls = { guard: 0, replace: [], errors: [], warnings: [], toasts: [], exceptions: [] };
    setApiErrorDeps({
      sessionGuard: { onUnauthorized: () => void calls.guard++ },
      navigation: { replace: (href) => void calls.replace.push(href) },
      notify: { error: (text) => void calls.errors.push(text), warning: (text) => void calls.warnings.push(text) },
      capture: { exception: (e) => void calls.exceptions.push(e), message: () => {}, breadcrumb: () => {} },
      telemetry: { errorToast: (e) => void calls.toasts.push(e.code) },
      currentPath: () => "/review/cm3k9x2p10007slzpqa8hd4fe/coach?ply=36",
    });
  });

  afterEach(() => {
    resetApiErrorDeps();
    if (!hadWindow) delete g.window;
  });

  const silent = () => assert.deepEqual([calls.replace, calls.errors, calls.warnings, calls.toasts, calls.exceptions], [[], [], [], [], []]);

  test("the fair-use envelope parses with its details and retryAfterSec", () => {
    const e = toApiError(
      { status: 429, headers: new Headers({ "retry-after": "18720" }) },
      {
        error: {
          code: "fair_use_limit",
          message: "Fair-use limit reached",
          details: { resetsAt: "2026-11-18T18:30:00.000Z", scope: "day" },
          retryAfterSec: 18_720,
          requestId: "req-1",
        },
      },
    );
    assert.equal(e.code, "fair_use_limit");
    assert.equal(e.status, 429);
    assert.equal(e.retryAfterSec, 18_720);
    assert.deepEqual(e.details, { resetsAt: "2026-11-18T18:30:00.000Z", scope: "day" });
  });

  test("429 rate_limited and fair_use_limit: nothing global, in a stream, a query or a mutation", () => {
    for (const code of ["rate_limited", "fair_use_limit"] as const) {
      for (const kind of ["stream", "query", "mutation"] as const) {
        reactToApiError(new ApiError({ status: 429, code, retryAfterSec: 30 }), { kind, meta: kind === "stream" ? COACH_META : undefined });
      }
    }
    silent();
    assert.equal(calls.guard, 0);
  });

  test("402 inline: no navigation; the viewer's membership is refetched", () => {
    const qc = new QueryClient();
    qc.setQueryData(["me"], { user: {} });
    reactToApiError(new ApiError({ status: 402, code: "subscription_required", details: { reason: "trial_used" } }), {
      kind: "stream",
      meta: COACH_META,
      queryClient: qc,
    });
    silent();
    assert.equal(qc.getQueryState(["me"])?.isInvalidated, true);
    qc.clear();
  });

  test("401 still runs the session guard (SessionExpiredModal), once", () => {
    reactToApiError(new ApiError({ status: 401, code: "unauthorized" }), { kind: "stream", meta: COACH_META });
    assert.equal(calls.guard, 1);
    silent();
  });

  test("5xx, network and 409 in_flight stay inline (no toast for a stream)", () => {
    for (const [status, code] of [
      [500, "internal"],
      [503, "unavailable"],
      [0, "network"],
      [409, "in_flight"],
      [409, "conflict"],
      [404, "not_found"],
    ] as const) {
      reactToApiError(new ApiError({ status, code }), { kind: "stream", meta: COACH_META });
    }
    silent();
  });
});
