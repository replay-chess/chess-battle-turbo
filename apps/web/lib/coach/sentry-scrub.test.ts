// Sentry scrubbing of the ask pipeline (phase-07 plan §10.2 "Scrubbing", §11.3, §12.3 sentry-scrub.test): an error
// thrown inside the ask pipeline during a CO-3 request is captured by a REAL Sentry client (the SDK the server loads,
// initialised with the server config's scrub options) whose transport is a fake that keeps the envelopes. The event
// that would leave the server carries no request body, no question text, no Authorization or Cookie header and no
// `q=` value in its URL; a coach breadcrumb loses the same.
//
// The pipeline is run through the real route() with its dependencies' database replaced by one whose connection is
// down (the error is the pipeline's, thrown from its first statement), so no database is needed here.
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";

const SERVER_ONLY_STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: SERVER_ONLY_STUB, shortCircuit: true } : next(specifier, context)),
});

type SentryLike = {
  init(options: Record<string, unknown>): unknown;
  captureException(err: unknown, hint?: unknown): string;
  captureMessage(message: string, hint?: unknown): string;
  addBreadcrumb(crumb: Record<string, unknown>): void;
  flush(timeout?: number): Promise<boolean>;
  getIsolationScope(): { setSDKProcessingMetadata(m: Record<string, unknown>): void; clear(): void };
  requestDataIntegration(): unknown;
  createTransport(options: Record<string, unknown>, send: (req: { body: string | Uint8Array }) => Promise<{ statusCode: number }>): unknown;
  metrics: { distribution: (...a: unknown[]) => void; count: (...a: unknown[]) => void };
  startSpan<T>(o: unknown, fn: () => T): T;
  setTag(k: string, v: string): void;
};

const QUESTION = "Why was 19.Qd2 a miss? my-secret-question-7f3a";
const URL_WITH_Q = `https://app.example/api/coach/messages?q=${encodeURIComponent(QUESTION)}&from=palette`;

describe("Sentry scrub of the ask pipeline", () => {
  const sent: string[] = [];
  let Sentry!: SentryLike;
  let restoreEnv: () => void = () => undefined;

  before(async () => {
    const saved = { dsn: process.env.NEXT_PUBLIC_SENTRY_DSN, hooks: process.env.ALLOW_TEST_HOOKS, appEnv: process.env.NEXT_PUBLIC_APP_ENV, flags: process.env.FLAGS_OVERRIDE };
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://public@o0.ingest.sentry.io/0";
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    process.env.ALLOW_TEST_HOOKS = "1";
    process.env.FLAGS_OVERRIDE = "coach:on";
    restoreEnv = () => {
      for (const [k, v] of [["NEXT_PUBLIC_SENTRY_DSN", saved.dsn], ["ALLOW_TEST_HOOKS", saved.hooks], ["NEXT_PUBLIC_APP_ENV", saved.appEnv], ["FLAGS_OVERRIDE", saved.flags]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };
    const mod = (await import("@sentry/nextjs")) as unknown as { default?: SentryLike } & SentryLike;
    Sentry = (mod.default ?? mod) as SentryLike;
    const { sentryScrubOptions } = await import("@/lib/sentry/scrub");
    Sentry.init({
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      defaultIntegrations: false,
      integrations: [Sentry.requestDataIntegration()],
      sendDefaultPii: false,
      tracesSampleRate: 0,
      transport: (options: Record<string, unknown>) =>
        Sentry.createTransport(options, async (req) => {
          sent.push(typeof req.body === "string" ? req.body : new TextDecoder().decode(req.body));
          return { statusCode: 200 };
        }),
      ...sentryScrubOptions,
    });
    const { loadSentry } = await import("@/lib/sentry/lazy");
    await loadSentry(async () => Sentry as never);
  });
  after(() => restoreEnv());

  it("an error thrown inside the pipeline on CO-3: no body, no question, no credentials, no q= in the event", async () => {
    const { installTestDeps, request, noParams, viewerFixture } = await import("../../test/helpers/route-harness");
    const { setAskDepsForTests } = await import("./ask.server");
    const { POST } = await import("@/app/api/coach/messages/route");
    const body = JSON.stringify({ clientId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b", scope: "game", gameRef: "cg01scrub0000000000000000", ply: 36, kind: "typed", question: QUESTION });
    const headers = { "content-type": "application/json", authorization: "Bearer secret-token", cookie: "__session=jwt-value", "x-forwarded-for": "203.0.113.9" };
    // What @sentry/nextjs's request instrumentation records for the request (requestDataIntegration reads it).
    Sentry.getIsolationScope().setSDKProcessingMetadata({ normalizedRequest: { url: URL_WITH_Q, method: "POST", headers, data: body, query_string: `q=${encodeURIComponent(QUESTION)}` } });
    Sentry.addBreadcrumb({ category: "fetch", data: { url: URL_WITH_Q, method: "POST", body: QUESTION } });
    const t = installTestDeps({
      userId: "user_scrub",
      viewer: viewerFixture(),
      overrides: {
        telemetry: {
          startSpan: (_n, _a, fn) => fn(),
          setTag: () => undefined,
          captureException: (err, context) => void Sentry.captureException(err, context),
          captureMessage: (message, context) => void Sentry.captureMessage(message, context),
          breadcrumb: () => undefined,
          distribution: () => undefined,
          count: () => undefined,
        },
      },
    });
    const outage = new Error("connect ECONNREFUSED 127.0.0.1:5432");
    const { createBreaker } = await import("./breaker.server");
    const restoreDeps = setAskDepsForTests({
      db: { $queryRaw: () => Promise.reject(outage), $executeRaw: () => Promise.reject(outage) },
      breaker: createBreaker({ read: () => Promise.reject(outage), floorMicroUsd: () => 5_000_000, clock: () => Date.now() }),
    });
    try {
      const res = await POST(request("/api/coach/messages", { method: "POST", headers, body }), noParams());
      assert.equal(res.status, 500, "the pipeline's error surfaced as a 500 envelope");
    } finally {
      restoreDeps();
      t.restore();
    }
    await Sentry.flush(2_000);
    assert.ok(sent.length >= 1, "the event reached the transport");
    const event = sent.join("\n");
    assert.match(event, /ECONNREFUSED/, "it is the pipeline's error");
    assert.ok(!event.includes("my-secret-question"), "no question text");
    assert.ok(!event.includes(encodeURIComponent("my-secret-question")), "no encoded question text");
    assert.ok(!/secret-token|jwt-value|__session/i.test(event), "no Authorization / Cookie");
    assert.ok(!event.includes("203.0.113.9"), "no IP");
    assert.ok(!/"data":\s*"/.test(event), "no request body");
    assert.match(event, /api\/coach\/messages\?q=%5Bredacted%5D/, "q= redacted in the URL");
  });
});
