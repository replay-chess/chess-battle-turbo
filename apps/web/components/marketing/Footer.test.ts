// regression: footer-legal-entity-placeholder (staging pass 8-9-11 m1). The footer printed "© ReplayChess · 2026
// [Legal entity name]" on every public page of dev: an owner-content placeholder where the owner has not written the
// company name. The entity comes from one constant (lib/site/legal-entity.ts) and is left out while it is unset.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { footerLegalLine, LEGAL_ENTITY_NAME } from "@/lib/site/legal-entity";
import { MarketingFooter } from "./Footer";

// tsconfig has jsx: "preserve", so tsx compiles the component's JSX to React.createElement (classic runtime).
(globalThis as { React?: typeof React }).React = React;

describe("the footer's legal line", () => {
  it("names no entity until the owner sets one, and never prints a placeholder", () => {
    assert.equal(LEGAL_ENTITY_NAME, null, "owner decision: the registered name is not in the code yet");
    const html = renderToStaticMarkup(createElement(MarketingFooter));
    const year = new Date().getUTCFullYear();
    assert.match(html, new RegExp(`data-testid="mkt-footer-legal">♟ ReplayChess · ${year}</span>`));
    assert.equal(html.includes("Legal entity"), false);
    assert.equal(html.includes("data-owner-content"), false);
  });

  it("adds the entity once it is set; blank counts as unset", () => {
    assert.equal(footerLegalLine(2026, "Example Labs Ltd"), "♟ ReplayChess · 2026 · Example Labs Ltd");
    assert.equal(footerLegalLine(2026, "  "), "♟ ReplayChess · 2026");
    assert.equal(footerLegalLine(2026, null), "♟ ReplayChess · 2026");
  });
});

// seo-r1: the footer links the openings catalogue and the featured article, and every link carries one class whose
// definition (app/globals.css `@utility mkt-footer-link`) is the nine utilities each link used to carry.
describe("the footer's links", () => {
  it("Learn links the blog, legends, openings and the Game of the Century; every link uses mkt-footer-link", () => {
    const html = renderToStaticMarkup(createElement(MarketingFooter));
    for (const href of ["/blog", "/legends", "/openings", "/blog/game-of-the-century-byrne-vs-fischer-1956", "/help"]) {
      assert.match(html, new RegExp(`<a class="mkt-footer-link" href="${href}"`), href);
    }
    const links = [...html.matchAll(/<a class="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(links.length >= 17);
    assert.deepEqual([...new Set(links)], ["mkt-footer-link"]);
  });

  it("the class keeps the former utilities", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    const rule = /@utility mkt-footer-link \{\s*@apply ([^;]+);/.exec(css)?.[1]?.split(/\s+/).sort();
    assert.deepEqual(rule, "tap-target text-sm text-cb-text-secondary no-underline hover:text-cb-text inline-flex min-h-11 items-center sm:pointer-fine:min-h-0".split(" ").sort());
  });
});
