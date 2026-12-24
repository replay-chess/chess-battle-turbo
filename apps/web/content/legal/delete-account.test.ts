// `/delete-account` (docs/native 12 §8 item 4). Google Play checks that the page names the app, gives the steps, says
// what is deleted and kept, and works signed out (lib/auth/route-classes/p14.test.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DELETED_PLAYER_NAME } from "@repo/domain/account/deletion-plan";
import { LegalLayout } from "@/components/marketing/LegalLayout";
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { DELETE_ACCOUNT } from "./delete-account";
import { PRIVACY } from "./privacy";
import { LEGAL_NAV, sectionText } from "./types";

(globalThis as { React?: typeof React }).React = React;

const text = (id: string) => sectionText(DELETE_ACCOUNT.sections.find((s) => s.id === id)!);

describe("/delete-account", () => {
  it("names the app and gives the steps", () => {
    assert.match(text("how"), /ReplayChess: the app for iPhone, iPad and Android/);
    assert.match(text("how"), /Settings, then Account, then Delete account/);
  });

  it("offers an email route with a subject", () => {
    assert.ok(text("by-email").includes(SUPPORT_EMAIL));
    const html = renderToStaticMarkup(createElement(LegalLayout, { doc: DELETE_ACCOUNT }));
    assert.ok(html.includes(`href="mailto:${SUPPORT_EMAIL}?subject=Delete%20my%20ReplayChess%20account"`));
  });

  it("says that a store subscription is not stopped, and what is kept", () => {
    assert.match(text("subscriptions"), /App Store or on Google Play .* does not stop it/);
    assert.ok(text("kept").includes(DELETED_PLAYER_NAME));
    assert.match(text("kept"), /24 months/);
    assert.match(sectionText(PRIVACY.sections.find((s) => s.id === "retention")!), /24 months/, "the Privacy Policy says the same");
  });

  it("is on the legal template but not in the documents' switcher", () => {
    assert.equal(LEGAL_NAV.some((n) => n.href === DELETE_ACCOUNT.href), false);
    const html = renderToStaticMarkup(createElement(LegalLayout, { doc: DELETE_ACCOUNT }));
    assert.match(html, /data-testid="legal-delete-account"/);
    assert.equal(html.includes("aria-current"), false);
  });
});
