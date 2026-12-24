// regression: about-owner-placeholders (2026-12-04 staging pass, /about at 1440×739 on dev): the page showed
// "[Founding story · two or three sentences on who built ReplayChess and why]" and "[Team member · name, role and one
// line]". OwnerContent drew a marked placeholder box in every build but production, and the dev deployment is a public
// site. No public page may render a bracket placeholder: every public page that uses an owner slot is rendered here
// (v3, the shipped variants) and its markup is checked; a section with nothing but missing owner content is hidden.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AboutPage } from "@/app/(marketing)/about/AboutPage.p11-on";
import { CareersPage } from "@/app/(marketing)/careers/CareersPage.p11-on";
import { CommunityPage } from "@/app/(marketing)/community/CommunityPage.p11-on";
import { PressPage } from "@/app/(marketing)/press/PressPage.p11-on";
import { COOKIES } from "@/content/legal/cookies";
import { LICENSES } from "@/content/legal/licenses";
import { PRIVACY } from "@/content/legal/privacy";
import { TERMS } from "@/content/legal/terms";
import { visibleSections } from "@/content/legal/visible";
import { LegalLayout } from "./LegalLayout";
import { OWNER_CONTENT_SLOTS, OwnerContent, ownerContentOf } from "./OwnerContent";

// tsconfig has jsx: "preserve", so tsx compiles the components' JSX to React.createElement (classic runtime).
(globalThis as { React?: typeof React }).React = React;

/** The visible text of a markup string (tags, scripts and styles removed). */
function textOf(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, " ");
}

/** "[Founding story · …]", "[Legal entity name]", "[DATE]": a bracketed placeholder of capitalised words. */
const PLACEHOLDER = /\[[A-Z][^\]\n]{2,}\]/;

function assertNoPlaceholder(name: string, html: string): void {
  assert.equal(html.includes("data-owner-content"), false, `${name}: an owner placeholder box`);
  const text = textOf(html);
  const hit = PLACEHOLDER.exec(text);
  assert.equal(hit, null, `${name}: renders the placeholder ${hit?.[0]}`);
  for (const label of Object.values(OWNER_CONTENT_SLOTS)) assert.equal(text.includes(label), false, `${name}: names the owner slot "${label}"`);
}

describe("owner content never reaches a public page as a placeholder", () => {
  it("OwnerContent renders nothing for a slot the owner has not written", () => {
    for (const slot of Object.keys(OWNER_CONTENT_SLOTS) as (keyof typeof OWNER_CONTENT_SLOTS)[]) {
      assert.equal(ownerContentOf(slot), null, `${slot} has no owner text yet (owner content needed)`);
      assert.equal(renderToStaticMarkup(createElement(OwnerContent, { slot })), "");
      assert.equal(renderToStaticMarkup(createElement(OwnerContent, { slot, inline: true, note: "DATE" })), "");
    }
  });

  it("/about, /press, /careers and /community", () => {
    for (const [name, page] of [
      ["about", AboutPage],
      ["press", PressPage],
      ["careers", CareersPage],
      ["community", CommunityPage],
    ] as const) {
      assertNoPlaceholder(name, renderToStaticMarkup(createElement(page)));
    }
    // /press: the Quotes section is left out while there is no quote.
    assert.equal(textOf(renderToStaticMarkup(createElement(PressPage))).includes("Quotes"), false);
  });

  it("/terms, /privacy, /cookies and /licenses; a section made only of missing owner text is left out", () => {
    for (const doc of [TERMS, PRIVACY, COOKIES, LICENSES]) {
      const html = renderToStaticMarkup(createElement(LegalLayout, { doc }));
      assertNoPlaceholder(doc.id, html);
      for (const s of doc.sections) {
        const shown = visibleSections(doc).includes(s);
        assert.equal(shown, s.blocks.some((b) => b.kind !== "owner"), `${doc.id} § ${s.title}`);
      }
    }
  });
});
