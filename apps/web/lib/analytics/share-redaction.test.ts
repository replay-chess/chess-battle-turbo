// Share codes never reach telemetry (regression: share-code-in-telemetry-urls, FIX-2, review round 2): posthog-js put
// https://…/r/<code> into $current_url / $pathname / $referrer of every event on the share page, and Sentry recorded the
// URL in request data, navigation breadcrumbs and Replay.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scrubEvent } from "@/lib/sentry/scrub";
import {
  posthogRedactShareCodes,
  redactCoachQuestion,
  redactShareDeep,
  redactSharePath,
  redactTournamentInvite,
  redactUnsubscribeToken,
  replayShareRedaction,
  sentryShareRedaction,
} from "./share-redaction";

const URL_ = "https://www.example.test/r/7kd0cbpz";

describe("share code redaction", () => {
  it("rewrites the code segment of share URLs and paths, and nothing else", () => {
    assert.equal(redactSharePath(URL_), "https://www.example.test/r/:code");
    assert.equal(redactSharePath("/r/7kd0cbpz/og?v=3"), "/r/:code/og?v=3");
    assert.equal(redactSharePath("/r/7kd0cbpz?x=1#a"), "/r/:code?x=1#a");
    assert.equal(redactSharePath("went /r/7kd0cbpz then /r/abc12345."), "went /r/:code then /r/abc12345.", "a code followed by a dot is prose, left alone");
    assert.equal(redactSharePath("/review/c123/share"), "/review/c123/share");
    assert.equal(redactSharePath("/games?q=r"), "/games?q=r");
  });

  it("PostHog before_send: $current_url, $pathname, $referrer and the initial ones", () => {
    const event = {
      event: "$pageview",
      properties: { $current_url: URL_, $pathname: "/r/7kd0cbpz", $referrer: URL_, nested: { list: [URL_] }, n: 3 },
      $set_once: { $initial_current_url: URL_, $initial_pathname: "/r/7kd0cbpz" },
      $set: { $current_url: URL_ },
    };
    const out = posthogRedactShareCodes(event)!;
    assert.equal(out, event, "the same event, changed in place");
    assert.deepEqual(out.properties, {
      $current_url: "https://www.example.test/r/:code",
      $pathname: "/r/:code",
      $referrer: "https://www.example.test/r/:code",
      nested: { list: ["https://www.example.test/r/:code"] },
      n: 3,
    });
    assert.equal(out.$set_once.$initial_pathname, "/r/:code");
    assert.equal(out.$set.$current_url, "https://www.example.test/r/:code");
    assert.equal(posthogRedactShareCodes(null), null);
  });

  it("Sentry browser hooks: event, transaction, breadcrumb and Replay recording event", () => {
    const event = { request: { url: URL_ }, transaction: "/r/7kd0cbpz", breadcrumbs: [{ category: "navigation", data: { from: "/review/c1/share", to: "/r/7kd0cbpz" } }] };
    assert.deepEqual(sentryShareRedaction.beforeSend(event), {
      request: { url: "https://www.example.test/r/:code" },
      transaction: "/r/:code",
      breadcrumbs: [{ category: "navigation", data: { from: "/review/c1/share", to: "/r/:code" } }],
    });
    assert.deepEqual(sentryShareRedaction.beforeSendTransaction({ spans: [{ description: "GET /r/7kd0cbpz" }] }), { spans: [{ description: "GET /r/:code" }] });
    assert.deepEqual(sentryShareRedaction.beforeBreadcrumb({ data: { url: URL_ } }), { data: { url: "https://www.example.test/r/:code" } });
    assert.deepEqual(replayShareRedaction.beforeAddRecordingEvent({ type: 4, data: { href: URL_ } }), { type: 4, data: { href: "https://www.example.test/r/:code" } });
  });

  it("server and edge events (scrubEvent) lose the code too", () => {
    const event = scrubEvent({ request: { url: `${URL_}?utm=x`, headers: { referer: URL_ } }, transaction: "GET /r/7kd0cbpz" } as never) as {
      request: { url: string; headers: Record<string, unknown> };
      transaction: string;
    };
    assert.equal(event.request.url, "https://www.example.test/r/:code?utm=x");
    assert.equal(event.transaction, "GET /r/:code");
    assert.deepEqual(event.request.headers, {}, "the referer header is not allow-listed");
  });

  it("regression: p09-bearer-codes-in-telemetry (verify-1 security F1): challenge and position-share codes are redacted", () => {
    const H = "https://playchess.tech";
    const rows: [string, string][] = [
      [`${H}/join/XTX4FXM1`, `${H}/join/:code`],
      ["/join/XTX4FXM1", "/join/:code"],
      [`${H}/s/g8jny9p6?x=1`, `${H}/s/:code?x=1`],
      ["/play/friend/XTX4FXM1", "/play/friend/:code"],
      [`${H}/api/challenges/XTX4FXM1/accept`, `${H}/api/challenges/:code/accept`],
      ["GET /api/challenges/XTX4FXM1", "GET /api/challenges/:code"],
      ["/api/shared-positions/g8jny9p6", "/api/shared-positions/:code"],
      [`${H}/og/challenge/XTX4FXM1?v=2`, `${H}/og/challenge/:code?v=2`],
      ["/og/position/g8jny9p6", "/og/position/:code"],
      [`${H}/sign-in?redirect_url=%2Fjoin%2FXTX4FXM1&x=1`, `${H}/sign-in?redirect_url=%2Fjoin%2F%3Acode&x=1`],
      [`/pricing?reason=required&redirect_url=%2Fplay%2Ffriend%2FXTX4FXM1`, `/pricing?reason=required&redirect_url=%2Fplay%2Ffriend%2F%3Acode`],
      [`/sign-in?redirect_url=%2fs%2fg8jny9p6`, `/sign-in?redirect_url=%2Fs%2F%3Acode`],
      // Encoded again by the sign-in redirect of a gated page whose redirect_url held the link (verify-2 R2-3).
      [
        `/sign-in?redirect_url=http%3A%2F%2Flocalhost%3A3900%2Fonboarding%3Fredirect_url%3D%252Fjoin%252FXTX4FXM1`,
        `/sign-in?redirect_url=http%3A%2F%2Flocalhost%3A3900%2Fonboarding%3Fredirect_url%3D%252Fjoin%252F%253Acode`,
      ],
      [`/sign-in?redirect_url=%252Fjoin%252FXTX4FXM1`, `/sign-in?redirect_url=%252Fjoin%252F%253Acode`],
      [`/x?a=%25252Fplay%25252Ffriend%25252FXTX4FXM1&b=1`, `/x?a=%25252Fplay%25252Ffriend%25252F%25253Acode&b=1`],
      [`/x?a=%252Fr%252F7kd0cbpz`, `/x?a=%252Fr%252F%253Acode`],
      [`/x?a=%252Fapi%252Fshared-positions%252Fg8jny9p6%2526x`, `/x?a=%252Fapi%252Fshared-positions%252F%253Acode%2526x`],
      [`/x?a=%252Fjoinery%252FXTX4FXM1`, `/x?a=%252Fjoinery%252FXTX4FXM1`],
      // Not bearer routes: unchanged.
      ["/api/challenges", "/api/challenges"],
      ["/play?tab=friend", "/play?tab=friend"],
      ["/games/s/abc12345", "/games/s/abc12345"],
      ["/docs/join/abc", "/docs/join/abc"],
    ];
    for (const [input, want] of rows) assert.equal(redactSharePath(input), want, input);
    const event = {
      event: "$pageview",
      properties: { $current_url: `${H}/join/XTX4FXM1`, $pathname: "/join/XTX4FXM1", $referrer: `${H}/s/g8jny9p6`, code_hash: "1a2b3c4d" },
    };
    assert.deepEqual(posthogRedactShareCodes(event)!.properties, {
      $current_url: `${H}/join/:code`,
      $pathname: "/join/:code",
      $referrer: `${H}/s/:code`,
      code_hash: "1a2b3c4d",
    });
    const sentry = scrubEvent({
      request: { url: `${H}/api/challenges/XTX4FXM1/accept` },
      breadcrumbs: [{ data: { url: "/play/friend/XTX4FXM1" } }],
    } as never) as { request: { url: string }; breadcrumbs: { data: { url: string } }[] };
    assert.equal(sentry.request.url, `${H}/api/challenges/:code/accept`);
    assert.equal(sentry.breadcrumbs[0]!.data.url, "/play/friend/:code");
  });

  it("leaves non-plain objects alone and stops at a depth limit", () => {
    const d = new Date(0);
    assert.equal(redactShareDeep(d), d);
    let deep: Record<string, unknown> = { url: URL_ };
    for (let i = 0; i < 20; i++) deep = { child: deep };
    assert.doesNotThrow(() => redactShareDeep(deep));
  });
  it("regression: p04-pii-in-telemetry (FIX-1): handles and emails never reach PostHog or Sentry", () => {
    const ph = posthogRedactShareCodes({
      properties: {
        $current_url: "https://dev.example/onboarding/confirm?provider=chesscom&u=knightowl_88",
        $pathname: "/onboarding/confirm",
        $referrer: "https://dev.example/onboarding/link?error=not_found&u=knightowl_88",
      },
      $set_once: { $initial_current_url: "https://dev.example/checkout/activating?checkout_id=chk_1&email=a%40b.c&customer_email=c%40d.e&plan=monthly" },
    })!;
    assert.ok(!JSON.stringify(ph).includes("knightowl_88"));
    assert.ok(!JSON.stringify(ph).includes("a%40b.c"));
    assert.ok(!JSON.stringify(ph).includes("c%40d.e"), "a payment return's customer_email too");
    assert.equal(ph.properties.$current_url, "https://dev.example/onboarding/confirm?provider=chesscom&u=[redacted]");

    const tx = sentryShareRedaction.beforeSendTransaction({
      transaction: "/onboarding/confirm",
      request: { url: "https://dev.example/onboarding/confirm?u=knightowl_88" },
      spans: [
        { description: "GET https://api.chess.com/pub/player/knightowl_88/stats", data: { "http.url": "https://api.chess.com/pub/player/knightowl_88/stats" } },
        { description: "GET https://lichess.org/api/user/DrNykterstein" },
      ],
    });
    assert.ok(!/knightowl_88|DrNykterstein/.test(JSON.stringify(tx)));
    const crumb = sentryShareRedaction.beforeBreadcrumb({ category: "navigation", data: { from: "/onboarding/link", to: "/onboarding/confirm?u=knightowl_88" } });
    assert.equal(crumb.data.to, "/onboarding/confirm?u=[redacted]");
    const server = scrubEvent({ request: { url: "https://dev.example/onboarding/confirm?provider=chesscom&u=knightowl_88", query_string: "provider=chesscom&u=knightowl_88" } } as never) as {
      request: { url: string; query_string: string };
    };
    assert.ok(!JSON.stringify(server).includes("knightowl_88"));
    assert.match(server.request.query_string, /provider=chesscom/);
  });

  // Phase 7 (plan §10.2, D11; DoD "no question text in PostHog"): the palette's Ask carries the question in `?q=`.
  it("redacts the coach question in ?q= on coach URLs, plain and percent-encoded, and nothing else", () => {
    const Q = "Why%20did%20I%20lose%20to%20tal_fan_77%3F";
    assert.equal(redactCoachQuestion(`https://dev.example/coach?q=${Q}&from=palette`), "https://dev.example/coach?q=[redacted]&from=palette");
    assert.equal(redactCoachQuestion(`/review/cg_01/coach?ply=36&q=${Q}&from=palette#x`), "/review/cg_01/coach?ply=36&q=[redacted]&from=palette#x");
    assert.equal(redactCoachQuestion("/coach?q=why+not+Nd5"), "/coach?q=[redacted]");
    assert.equal(redactCoachQuestion("/api/coach/suggestions?scope=general&q=hi"), "/api/coach/suggestions?scope=general&q=[redacted]");
    assert.equal(
      redactCoachQuestion(`https://dev.example/sign-in?redirect_url=https%3A%2F%2Fdev.example%2Fcoach%3Fq%3D${encodeURIComponent("Why did I lose?")}%26from%3Dpalette`),
      "https://dev.example/sign-in?redirect_url=https%3A%2F%2Fdev.example%2Fcoach%3Fq%3D[redacted]%26from%3Dpalette",
    );
    // Not a coach URL, or no `q`: unchanged.
    assert.equal(redactCoachQuestion("/games?q=Sicilian"), "/games?q=Sicilian");
    assert.equal(redactCoachQuestion("/coaching?q=x"), "/coaching?q=x");
    assert.equal(redactCoachQuestion("/review/cg_01/coach?ply=36&explain=1"), "/review/cg_01/coach?ply=36&explain=1");
    assert.equal(redactCoachQuestion("/coach?faq=1"), "/coach?faq=1");

    const ph = posthogRedactShareCodes({
      properties: { $current_url: `https://dev.example/coach?q=${Q}&from=palette`, $pathname: "/coach" },
      $set_once: { $initial_current_url: `https://dev.example/review/cg_01/coach?ply=3&q=${Q}` },
    })!;
    assert.ok(!JSON.stringify(ph).includes("tal_fan_77"));
    assert.equal(ph.properties.$current_url, "https://dev.example/coach?q=[redacted]&from=palette");
    const crumb = sentryShareRedaction.beforeBreadcrumb({ category: "navigation", data: { from: "/home", to: `/coach?q=${Q}&from=palette` } });
    assert.equal(crumb.data.to, "/coach?q=[redacted]&from=palette");
    const rec = replayShareRedaction.beforeAddRecordingEvent({ data: { href: `https://dev.example/coach?q=${Q}` } });
    assert.ok(!JSON.stringify(rec).includes("tal_fan_77"));
    const server = scrubEvent({ request: { url: `https://dev.example/coach?q=${Q}&from=palette`, query_string: `q=${Q}&from=palette` } } as never) as {
      request: { url: string; query_string: string };
    };
    assert.ok(!JSON.stringify(server).includes("tal_fan_77"));
    assert.match(server.request.query_string, /from=palette/);
  });
  it("P8 (phase-08 §11 privacy, FIX-2): the Learn search text (?q=) never reaches PostHog or Sentry", () => {
    const ph = posthogRedactShareCodes({
      properties: { q_len: 22, $current_url: "https://dev.example/openings?q=jane.doe%40mail.example&family=c" },
    })!;
    assert.equal(ph.properties.$current_url, "https://dev.example/openings?q=[redacted]&family=c");
    assert.equal(ph.properties.q_len, 22);
    const legends = posthogRedactShareCodes({ properties: { $current_url: "https://dev.example/legends?q=my+private+text" } })!;
    assert.ok(!JSON.stringify(legends).includes("private"));
    const crumb = sentryShareRedaction.beforeBreadcrumb({ category: "fetch", data: { url: "/api/openings?q=jane.doe%40mail.example&v=3" } });
    assert.equal(crumb.data.url, "/api/openings?q=[redacted]&v=3");
    const server = scrubEvent({ request: { url: "https://x/api/openings?q=jane.doe%40mail.example&family=c", query_string: "q=jane.doe%40mail.example&family=c" } } as never) as {
      request: { url: string; query_string: string };
    };
    assert.ok(!JSON.stringify(server).includes("jane.doe"));
    assert.match(server.request.query_string, /family=c/);
    // Other parameters that merely start with q stay.
    assert.equal(posthogRedactShareCodes({ properties: { $current_url: "https://dev.example/x?qty=2" } })!.properties.$current_url, "https://dev.example/x?qty=2");
  });

  it("regression: p10-unsubscribe-token-in-telemetry (verify-1 security F3): the one-click token never reaches PostHog or Sentry", () => {
    // An unsubscribe token's shape (three base64url parts), built so no secret scanner mistakes the fixture for one.
    const TOKEN = ["u".repeat(24), "p".repeat(10), "s".repeat(30)].join(".");
    const page = `https://replaychess.example/email/unsubscribe?t=${TOKEN}`;
    assert.equal(redactUnsubscribeToken(page), "https://replaychess.example/email/unsubscribe?t=[redacted]");
    assert.equal(redactUnsubscribeToken(`/api/email/unsubscribe?x=1&t=${TOKEN}&y=2`), "/api/email/unsubscribe?x=1&t=[redacted]&y=2");
    assert.equal(
      redactUnsubscribeToken(`/sign-in?redirect_url=%2Femail%2Funsubscribe%3Ft%3D${TOKEN}%26a%3D1`),
      "/sign-in?redirect_url=%2Femail%2Funsubscribe%3Ft%3D[redacted]%26a%3D1",
    );
    assert.equal(redactUnsubscribeToken("/settings?t=keep"), "/settings?t=keep", "other routes keep their t");
    const ph = posthogRedactShareCodes({ event: "$pageview", properties: { $current_url: page, $referrer: page }, $set: {}, $set_once: {} })!;
    assert.ok(!JSON.stringify(ph).includes(TOKEN), JSON.stringify(ph));
    const se = scrubEvent({ request: { url: `https://replaychess.example/api/email/unsubscribe?t=${TOKEN}`, query_string: `t=${TOKEN}` } } as never) as unknown;
    assert.ok(!JSON.stringify(se).includes(TOKEN), JSON.stringify(se));
  });

  it("regression: p12-invite-codes-in-telemetry (verify-1-cycle-2 security 1): a tournament invite code never reaches PostHog or Sentry", () => {
    const CODE = "7Q2KX9MD";
    const TAG = "k3m9x2.TQ4HZM";
    const join = `https://playchess.example/t/sunday-fischer-cup-7q2/join?c=${CODE}&i=${TAG}`;
    const link = `https://playchess.example/join-tournament/${CODE}?i=${TAG}`;
    const preview = `https://playchess.example/api/tournament-invites/${CODE}?i=${TAG}`;
    const signIn = `https://playchess.example/sign-in?redirect_url=%2Ft%2Fsunday-fischer-cup-7q2%2Fjoin%3Fc%3D${CODE}%26i%3D${encodeURIComponent(TAG)}%26autojoin%3D1`;
    const twice = `/sign-in?redirect_url=%252Ft%252Fsunday-fischer-cup-7q2%252Fjoin%253Fautojoin%253D1%2526c%253D${CODE}`;
    assert.equal(redactTournamentInvite(join), `https://playchess.example/t/sunday-fischer-cup-7q2/join?c=[redacted]&i=${TAG}`, "the tag is kept");
    assert.equal(redactTournamentInvite(`/t/a-b-1x2/join?autojoin=1&c=${CODE}#x`), "/t/a-b-1x2/join?autojoin=1&c=[redacted]#x");
    assert.equal(redactSharePath(link), `https://playchess.example/join-tournament/:code?i=${TAG}`);
    assert.equal(redactSharePath(preview), `https://playchess.example/api/tournament-invites/:code?i=${TAG}`);
    assert.equal(redactSharePath(`/sign-in?redirect_url=%2Fjoin-tournament%2F${CODE}`), "/sign-in?redirect_url=%2Fjoin-tournament%2F%3Acode");
    // Other routes keep their text: a `c` elsewhere, a page named like the prefix.
    assert.equal(redactTournamentInvite("/learn/openings?c=keep"), "/learn/openings?c=keep");
    assert.equal(redactTournamentInvite("/t/sunday-fischer-cup-7q2?c=keep"), "/t/sunday-fischer-cup-7q2?c=keep");
    assert.equal(redactSharePath("/join-tournaments"), "/join-tournaments");

    const ph = posthogRedactShareCodes({
      event: "$pageview",
      properties: { $current_url: join, $referrer: link, $pathname: "/t/sunday-fischer-cup-7q2/join" },
      $set: { $current_url: join },
      $set_once: { $initial_current_url: signIn, $initial_referrer: twice },
    })!;
    assert.ok(!JSON.stringify(ph).includes(CODE), JSON.stringify(ph));
    const crumb = sentryShareRedaction.beforeBreadcrumb({ category: "fetch", data: { url: preview } });
    assert.ok(!JSON.stringify(crumb).includes(CODE), JSON.stringify(crumb));
    const replay = replayShareRedaction.beforeAddRecordingEvent({ data: { payload: { href: join } } });
    assert.ok(!JSON.stringify(replay).includes(CODE));
    // Server and edge: the URL, and a lone query string of the join page's transaction.
    const se = scrubEvent({ transaction: "GET /t/[slug]/join", request: { url: join, query_string: `c=${CODE}&i=${TAG}` } } as never) as unknown;
    assert.ok(!JSON.stringify(se).includes(CODE), JSON.stringify(se));
    const lone = scrubEvent({ transaction: "GET /t/[slug]/join", request: { query_string: [["c", CODE]] } } as never) as unknown;
    assert.ok(!JSON.stringify(lone).includes(CODE), JSON.stringify(lone));
  });
});
