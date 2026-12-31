import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CLERK_CHUNK_ABORT,
  CLERK_PROTECT_PROBE,
  CLERK_TIMER_BLOB,
  NEXT_RSC_ABORT,
  P11_BACKGROUND_READ_ABORT,
  isBackgroundReadAbort,
  classifyConsole,
  classifyResponse,
  isClerkJsAbort,
} from "./console-guard";
import { auditEvents, matchesProps } from "./telemetry";

describe("console guard rules", () => {
  it("fails on console.error and hydration messages, unless allow-listed", () => {
    assert.equal(classifyConsole("error", "boom", [])?.kind, "console");
    assert.equal(classifyConsole("warning", "Warning: Text content does not match server-rendered HTML", [])?.kind, "hydration");
    assert.equal(classifyConsole("error", "ResizeObserver loop limit exceeded", [/ResizeObserver loop/]), null);
    assert.equal(classifyConsole("log", "hello", []), null);
  });

  it("leaves network failures to the response rule", () => {
    assert.equal(classifyConsole("error", "Failed to load resource: the server responded with a status of 401 ()", []), null);
    assert.equal(classifyConsole("error", "Failed to load resource: net::ERR_NAME_NOT_RESOLVED", []), null);
  });

  it("regression: webkit-console-noise: WebKit's third-party, aborted-prefetch and media-control lines are not problems", () => {
    const corp =
      "Cancelled load to https://dailypings.com/badge.svg because it violates the resource's Cross-Origin-Resource-Policy response header.";
    assert.equal(classifyConsole("error", corp, []), null);
    assert.equal(classifyConsole("error", "Cannot load image https://dailypings.com/badge.svg due to access control checks.", []), null);
    assert.equal(
      classifyConsole(
        "error",
        "Failed to fetch RSC payload for http://localhost:3000/profile/abc. Falling back to browser navigation. TypeError: Load failed",
        [],
      ),
      null,
    );
    assert.equal(
      classifyConsole("error", "Button failed to load, iconName = pip-placard, layoutTraits = [MacOSLayoutTraits Inline], src = blob:x", []),
      null,
    );
  });

  it("regression: clerk-chunk-abort: a Clerk CDN chunk aborted by navigation is not a problem; our own chunks still are", () => {
    const clerk =
      "ChunkLoadError: Loading chunk 2270 failed.\n(error: https://loving-martin-7959.clerk.accounts.dev/npm/@clerk/clerk-js@5.128.0/dist/userbutton_clerk.browser_70f75e_5.128.0.js)";
    assert.equal(classifyConsole("error", clerk, []), null);
    // The uncaught page error carries the same text without the "ChunkLoadError: " prefix.
    assert.ok(CLERK_CHUNK_ABORT.test(clerk.replace("ChunkLoadError: ", "")));
    // The production instance serves its chunks from clerk.<domain>.
    assert.ok(CLERK_CHUNK_ABORT.test("Loading chunk 12 failed.\n(error: https://clerk.playchess.tech/npm/@clerk/clerk-js@5/dist/x.js)"));
    // clerk-js 6 + @clerk/ui: the UI loader's own line, with the network cut on purpose (CI run 53001453692).
    const ui =
      "[Clerk UI] Failed to initialize component renderer: ChunkLoadError: Loading chunk 26 failed.\n(error: https://loving-martin-7959.clerk.accounts.dev/npm/@clerk/ui@1.48.0/dist/framework_ui_baa7a3_1.48.0.js)\n    at i.f.j (https://loving-martin-7959.clerk.accounts.dev/npm/@clerk/ui@1/dist/ui.browser.js:40:51926)";
    assert.equal(classifyConsole("error", ui, []), null);
    assert.equal(classifyConsole("error", ui.replace("loving-martin-7959.clerk.accounts.dev/npm/@clerk/ui@1.48.0", "localhost:3000/_next/static"), [])?.kind, "console");
    const own = "ChunkLoadError: Loading chunk 812 failed.\n(error: http://localhost:3000/_next/static/chunks/812.js)";
    assert.equal(classifyConsole("error", own, [])?.kind, "console");
    assert.equal(CLERK_CHUNK_ABORT.test("Loading chunk 9 failed.\n(error: https://evil.example/npm/@clerk/x.js)"), false);
  });

  it("still fails on a blocked same-origin load and on other RSC fetch errors", () => {
    const own =
      "Cancelled load to http://localhost:3000/x.svg because it violates the resource's Cross-Origin-Resource-Policy response header.";
    assert.equal(classifyConsole("error", own, [])?.kind, "console");
    assert.equal(classifyConsole("error", "Cannot load image http://127.0.0.1:3000/a.png due to access control checks.", [])?.kind, "console");
    assert.equal(
      classifyConsole("error", "Failed to fetch RSC payload for http://localhost:3000/play. Falling back to browser navigation. Error: boom", [])
        ?.kind,
      "console",
    );
  });

  it("fails on /api and page 5xx the spec did not inject", () => {
    assert.equal(classifyResponse("http://x/api/me", 500, {})?.kind, "api5xx");
    assert.equal(classifyResponse("http://x/api/me", 503, { "x-rc-fault": "503" }), null);
    assert.equal(classifyResponse("http://x/api/me", 429, {}), null);
    assert.equal(classifyResponse("http://x/_next/static/a.js", 500, {}, "script"), null);
    assert.equal(classifyResponse("http://x/play", 500, {}, "document")?.kind, "api5xx");
  });

  it("ignores another origin's 5xx when the page URL is known (a third-party badge under /api/)", () => {
    const badge = "https://domainrank.app/api/badge/playchess.tech?theme=dark";
    assert.equal(classifyResponse(badge, 500, {}, "image", "http://localhost:3000/"), null);
    assert.equal(classifyResponse("http://localhost:3000/api/me", 500, {}, "fetch", "http://localhost:3000/play")?.kind, "api5xx");
    assert.equal(classifyResponse(badge, 500, {}, "image")?.kind, "api5xx"); // no page URL: counted, as before
  });
});

describe("console guard: Clerk bot-protection probes (regression: REGRESSION-2)", () => {
  const host = "1-lvchtghgfm2qtpgbrzo7a5uili-qqqlrdrxbaqzo5qy4qn4h773b4-p.client.protect.clerk.com";
  it("excuses WebKit's blocked probes on every port and the /c/<id>/probe form", () => {
    for (const t of [
      `/${host}:8443/ins_3LN0o48EllqOBg7LenZniwnJEFd/probe due to access control checks.`,
      `/${host}/ins_3LN0o48EllqOBg7LenZniwnJEFd/probe due to access control checks.`,
      `/${host}/ins_3LN0o48EllqOBg7LenZniwnJEFd/c/1-abc/probe due to access control checks.`,
    ]) {
      assert.ok(CLERK_PROTECT_PROBE.test(t), t);
      assert.equal(classifyConsole("error", t, []), null);
    }
  });
  it("still reports our own access-control errors and look-alike hosts", () => {
    assert.equal(CLERK_PROTECT_PROBE.test("/localhost:3000/api/me due to access control checks."), false);
    assert.equal(CLERK_PROTECT_PROBE.test("/x.client.protect.clerk.com.evil.example/ins_1/probe due to access control checks."), false);
    assert.equal(CLERK_PROTECT_PROBE.test(`/${host}/ins_1/other due to access control checks.`), false);
  });
});

describe("console guard: Clerk's timer worker refused on a page being left (WebKit)", () => {
  it("excuses the blob: worker load, as WebKit and Playwright word it", () => {
    for (const t of [
      "ttp://localhost:3500/7974ae8f-8981-4e7c-bee2-1fd49ff42815 due to access control checks.",
      "Cannot load blob:http://localhost:3000/419111bd-6eea-4cc0-8ce5-064acdb97036 due to access control checks.",
      "/127.0.0.1:3700/59a80f38-9aa3-49f2-8846-703c36cb56f3 due to access control checks.",
    ]) {
      assert.ok(CLERK_TIMER_BLOB.test(t), t);
      assert.equal(classifyConsole("error", t, []), null);
    }
  });
  it("still reports refused loads of real URLs and other origins", () => {
    for (const t of [
      "/localhost:3000/sw.js due to access control checks.",
      "/localhost:3000/api/me due to access control checks.",
      "/localhost:3000/game/7974ae8f-8981-4e7c-bee2-1fd49ff42815 due to access control checks.",
      "ttp://evil.example/7974ae8f-8981-4e7c-bee2-1fd49ff42815 due to access control checks.",
    ]) {
      assert.equal(CLERK_TIMER_BLOB.test(t), false, t);
      assert.ok(classifyConsole("error", t, []), t);
    }
  });
});

describe("console guard: RSC fetches refused on a page being left (regression: webkit-rsc-prefetch-abort)", () => {
  it("excuses the page's own `?_rsc=` loads, as WebKit and Playwright word them", () => {
    for (const t of [
      "/localhost:3800/games?_rsc=z6fkr due to access control checks.",
      "/localhost:3800/profile/cmwfr85oc0000sleli0d093lg?_rsc=z6fkr due to access control checks.",
      "Cannot load http://127.0.0.1:3000/train/bank?view=all&_rsc=1a2b3 due to access control checks.",
    ]) {
      assert.ok(NEXT_RSC_ABORT.test(t), t);
      assert.equal(classifyConsole("error", t, []), null);
    }
  });
  it("still reports API, service-worker, document and other-origin loads", () => {
    for (const t of [
      "/localhost:3800/api/me due to access control checks.",
      "/localhost:3800/sw.js due to access control checks.",
      "/localhost:3800/games due to access control checks.",
      "/localhost:3800/games?view=rsc due to access control checks.",
      "/evil.example/games?_rsc=z6fkr due to access control checks.",
    ]) {
      assert.equal(NEXT_RSC_ABORT.test(t), false, t);
      assert.ok(classifyConsole("error", t, []), t);
    }
  });
});

describe("console guard: Phase 11's background reads cut by a navigation (FIX-1)", () => {
  it("excuses only GET /api/system/notice and /api/health on the page's origin, and only right after a navigation", () => {
    for (const t of ["/localhost:4100/api/system/notice due to access control checks.", "/localhost:4100/api/health due to access control checks."]) {
      assert.ok(P11_BACKGROUND_READ_ABORT.test(t), t);
      assert.equal(isBackgroundReadAbort(t, 1_200), true, t);
      // verify-2 tests m2: with no navigation (or a long-past one) it is a real failure of a page that stayed.
      assert.equal(isBackgroundReadAbort(t, null), false, t);
      assert.equal(isBackgroundReadAbort(t, 60_000), false, t);
      assert.ok(classifyConsole("error", t, []), t);
    }
    for (const t of [
      "/localhost:4100/api/me due to access control checks.",
      "/localhost:4100/api/healthcheck due to access control checks.",
      "/localhost:4100/api/system/notice/x due to access control checks.",
      "/evil.example/api/health due to access control checks.",
    ]) {
      assert.equal(P11_BACKGROUND_READ_ABORT.test(t), false, t);
      assert.ok(classifyConsole("error", t, []), t);
    }
  });
});

describe("console guard: clerk-js loads aborted by a navigation (regression: p04-webkit-clerk-abort)", () => {
  const cdn = "https://loving-martin-7959.clerk.accounts.dev/npm/@clerk/clerk-js@5.128.0/dist/clerk.browser.js";
  it("excuses WebKit's cancelled FAPI fetch and token-poller blob when clerk-js is the first frame", () => {
    assert.equal(
      isClerkJsAbort(
        "ttp://localhost:3800/2dd2517d-90dd-496d-b6af-119bb4e40ba4 due to access control checks.",
        `Cannot load blob:http://localhost:3800/2dd2517d due to access control checks.\n    at a (${cdn}:19:18617)\n    at startPollingForToken (${cdn}:5:13591)`,
      ),
      true,
    );
    assert.equal(
      isClerkJsAbort("/loving-martin-7959.clerk.accounts.dev/v1/client?x=1 due to access control checks.", `Fetch API cannot load …\n    at unknown (${cdn}:19:8145)`),
      true,
    );
  });
  it("still reports the same message from our code, other errors from clerk-js, and look-alike hosts", () => {
    assert.equal(isClerkJsAbort("/localhost:3800/api/me due to access control checks.", "x\n    at load (http://localhost:3800/_next/static/chunks/1.js:1:2)"), false);
    assert.equal(isClerkJsAbort("Cannot read properties of undefined", `TypeError\n    at a (${cdn}:1:1)`), false);
    assert.equal(isClerkJsAbort("x due to access control checks.", "x\n    at a (https://clerk.accounts.dev.evil.example/npm/@clerk/clerk-js@5/dist/c.js:1:1)"), false);
    assert.equal(isClerkJsAbort("x due to access control checks.", undefined), false);
  });
});

describe("telemetry audit", () => {
  it("matches props shallowly", () => {
    assert.ok(matchesProps({ dest: "legends", surface: "rail" }, { dest: "legends" }));
    assert.ok(!matchesProps({ dest: "play" }, { dest: "legends" }));
    assert.ok(matchesProps({ a: 1 }, undefined));
  });

  it("reports unknown events, extra keys and PII", () => {
    const problems = auditEvents(
      [
        { source: "client", event: "shell_palette_opened", props: { via: "button" }, ts: 0 },
        { source: "client", event: "made_up", props: {}, ts: 0 },
        { source: "client", event: "shell_palette_opened", props: { via: "button", q: "x" }, ts: 0 },
        { source: "server", event: "billing_refreshed", props: { result: "changed", source: "activation", $lib: "posthog-node", app_env: "test" }, ts: 0 },
        { source: "client", event: "shell_palette_command", props: { id: "goto:play", group: "goto", queryLength: 4 }, ts: 0 },
      ],
      ["goto:play"],
    );
    assert.equal(problems.length, 3, problems.join("\n"));
    assert.ok(problems.some((p) => p.includes("unregistered event")));
    assert.ok(problems.some((p) => p.includes('Unrecognized key: "q"')));
    assert.ok(problems.some((p) => p.includes("PII (forbidden)")));
  });
});

describe("telemetry audit: catalogue slugs (fix-b 2026-12-04)", () => {
  it("a typed search is not a leak when a later event names the catalogue position that contains it", () => {
    const legend = { slug: "kasparov-topalov-1999", color: "hero", bot_elo: 1400, tc_initial_s: 300, tc_increment_s: 3, series_no: 1, reason: "new", entry: "playhub", study_s: 30 };
    const ok = auditEvents([{ source: "server", event: "legend_practice_started", props: legend, ts: 0 }], ["Kasparov"]);
    assert.deepEqual(ok, []);
    // The typed text sent as the slug itself, or in a property that is not a catalogue slug, still fails.
    const leak = auditEvents([{ source: "server", event: "legend_practice_started", props: { ...legend, slug: "kasparov" }, ts: 0 }], ["Kasparov"]);
    assert.ok(leak.some((p) => p.includes("PII (forbidden)")), leak.join("\n"));
  });
});

describe("console guard: the router's RSC fetch cut by a full-page navigation (WebKit)", () => {
  it("regression: webkit-rsc-abort: excuses a same-origin `_rsc` fetch, as WebKit and Playwright word it", () => {
    for (const t of [
      "/localhost:3000/onboarding/link?_rsc=1wjbl due to access control checks.",
      "ttp://localhost:3500/games?source=chesscom&_rsc=abc12 due to access control checks.",
      "/127.0.0.1:3700/?_rsc=x9 due to access control checks.",
    ]) {
      assert.ok(NEXT_RSC_ABORT.test(t), t);
      assert.equal(classifyConsole("error", t, []), null);
    }
  });
  it("still reports /api, other files and other origins", () => {
    for (const t of [
      "/localhost:3000/api/import/status?_rsc=1 due to access control checks.",
      "/localhost:3000/api/me due to access control checks.",
      "/localhost:3000/onboarding/link due to access control checks.",
      "ttp://evil.example/onboarding/link?_rsc=1wjbl due to access control checks.",
    ]) {
      assert.equal(NEXT_RSC_ABORT.test(t), false, t);
      assert.ok(classifyConsole("error", t, []), t);
    }
  });
});
