// JoinCard (phase-12 plan §4.2, board V4TournamentJoin `not_found | loading`), server-rendered.
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { before, describe, it } from "node:test";

(globalThis as unknown as { React: typeof React }).React = React;
let mod: typeof import("./JoinCard");
before(async () => {
  mod = await import("./JoinCard");
});

const base = { invite: null, startsAtLabel: "", minutesAgo: 0, renewHref: "/pricing", trialHref: "/pricing", signInHref: "/sign-in" } as const;

describe("JoinCard", () => {
  it("an unknown code (no invite at all) is the not_found card, not the skeleton (regression: bad-invite-not-found)", () => {
    const html = renderToStaticMarkup(React.createElement(mod.JoinCard, { ...base, state: "not_found" }));
    assert.match(html, /data-state="not_found"/);
    assert.ok(html.includes("This invite doesn’t lead anywhere"), html);
    assert.ok(!html.includes('aria-busy="true"'));
  });

  it("loading without an invite is the skeleton", () => {
    const html = renderToStaticMarkup(React.createElement(mod.JoinCard, { ...base, state: "loading" }));
    assert.match(html, /data-state="loading"/);
    assert.match(html, /aria-busy="true"/);
  });
});
