// regression: learn-header-avatar-not-a-link (staging pass 8-9-11 m2). Signed in, the Learn header's avatar was a
// decorative disc: no way to the account (menu, Sign Out) from /legends, /openings or a drill. It is the plain
// `/profile` link the marketing header and the static frames use (phase-11 plan S16), still without any session read.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthHint } from "./LearnAuthHint";

// tsconfig has jsx: "preserve", so tsx compiles the component's JSX to React.createElement (classic runtime).
(globalThis as { React?: typeof React }).React = React;

describe("Learn AuthHint", () => {
  it("signed in: the avatar is a named link to the own profile", () => {
    const html = renderToStaticMarkup(createElement(AuthHint, { preview: "signed-in" }));
    const avatar = /<a [^>]*data-testid="mkt-auth-avatar"[^>]*>/.exec(html)?.[0] ?? "";
    assert.match(avatar, /href="\/profile"/);
    assert.match(avatar, /aria-label="Your profile"/);
    assert.match(html, /data-testid="mkt-auth-primary"/);
  });

  it("signed out (the server HTML): Sign In, no avatar", () => {
    const html = renderToStaticMarkup(createElement(AuthHint, {}));
    assert.match(html, /data-testid="mkt-auth-sign-in"/);
    assert.equal(html.includes("mkt-auth-avatar"), false);
  });
});
