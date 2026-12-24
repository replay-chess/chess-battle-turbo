// GET /api/content/legal/{id} (docs/native R28, docs/native/BACKEND-COMPLIANCE.md C4): the website's documents as the
// contract's blocks, and what an app's reader gets: no web price, no web checkout or guarantee, no link to /pricing,
// and in the Terms only the store that charges this reader. The two help documents of the apps are held to the same.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { LEGAL_CONTENT_IDS, LegalContent, LegalContentQuery, type LegalContentId } from "@repo/contracts/http/legal";
import { BILLING_PLANS, LIFETIME_PRODUCT, formatPrice } from "@/lib/billing/plans";
import { helpFor } from "../help-platform";
import { legalContentFor } from "./api";
import { COOKIES } from "./cookies";
import { DELETE_ACCOUNT } from "./delete-account";
import { CHAL_NOTICE, LICENSES } from "./licenses";
import { PRIVACY } from "./privacy";
import { TERMS } from "./terms";
import { visibleSections } from "./visible";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const WEB_DOCS = { terms: TERMS, privacy: PRIVACY, cookies: COOKIES, licenses: LICENSES, "delete-account": DELETE_ACCOUNT };
const APP_QUERIES = [{ audience: "app" }, { audience: "app", platform: "ios" }, { audience: "app", platform: "android" }] as const;

/** Every text of a document, one run per line. */
function textOf(content: LegalContent): string {
  return JSON.stringify(content.sections);
}
const appDocs = () => LEGAL_CONTENT_IDS.flatMap((id) => APP_QUERIES.map((q) => [`${id} ${"platform" in q ? q.platform : "any"}`, legalContentFor(id, q)] as const));

describe("legalContentFor", () => {
  it("every document for every reader is what the contract says", () => {
    for (const id of LEGAL_CONTENT_IDS) {
      for (const q of [...APP_QUERIES, { audience: "web" } as const]) {
        const content = legalContentFor(id, q);
        assert.deepEqual(LegalContent.parse(content), content, `${id} ${JSON.stringify(q)}`);
        assert.equal(content.audience, q.audience);
        const ids = content.sections.map((s) => s.id);
        assert.equal(new Set(ids).size, ids.length, id);
      }
    }
  });

  it("the default reader is an app: a client that forgets the parameter sees no web price", () => {
    assert.deepEqual(LegalContentQuery.parse({}), { audience: "app" });
  });

  it("web: the page's documents, section by section (one source)", () => {
    for (const id of LEGAL_CONTENT_IDS) {
      const content = legalContentFor(id, { audience: "web" });
      const doc = WEB_DOCS[id];
      assert.deepEqual([content.title, content.description], [doc.title, doc.description]);
      assert.deepEqual(content.sections.map((s) => [s.id, s.title]), visibleSections(doc).map((s) => [s.id, s.title]));
    }
    assert.match(textOf(legalContentFor("terms", { audience: "web" })), /money-back guarantee/);
  });

  it("an app: no price, checkout, guarantee or payment page of the website, in any legal or help text", () => {
    const prices = [BILLING_PLANS.monthly.priceCents, BILLING_PLANS.yearly.priceCents, LIFETIME_PRODUCT.priceCents].map((c) => formatPrice(c));
    const texts = [...appDocs().map(([name, c]) => [name, textOf(c)] as const), ...(["ios", "android"] as const).map((p) => [`help ${p}`, JSON.stringify(helpFor(p))] as const)];
    assert.equal(texts.length, LEGAL_CONTENT_IDS.length * 3 + 2);
    for (const [name, text] of texts) {
      for (const price of prices) assert.ok(!text.includes(price), `${name} shows ${price}`);
      assert.doesNotMatch(text, /[$€£₹]\s?\d/, name);
      assert.doesNotMatch(text, /checkout|guarantee|money-back/i, name);
      assert.ok(!text.includes("/pricing"), `${name} links to /pricing`);
    }
  });

  it("an app: the Terms say that the store shows the price, and name only this reader's store", () => {
    const terms = (platform?: "ios" | "android") => textOf(legalContentFor("terms", { audience: "app", platform }));
    for (const t of [terms(), terms("ios"), terms("android")]) {
      assert.match(t, /The price is shown in the store before you confirm/);
      assert.match(t, /renews automatically until you cancel it/);
      assert.match(t, /Deleting your account or the app does not cancel a store subscription/);
      assert.match(t, /report and block other players/);
    }
    assert.doesNotMatch(terms("ios"), /Google Play|Android/);
    assert.doesNotMatch(terms("android"), /App Store|Apple Account|iPhone/);
    assert.match(terms(), /in the App Store or on Google Play/);
    assert.equal(legalContentFor("terms", { audience: "app" }).sections.some((s) => s.id === "memberships-in-the-apps"), false, "one billing section");
  });

  it("an app: privacy names every processor of the page, and the app's own places to change a choice", () => {
    const table = (q: LegalContentQuery) => legalContentFor("privacy", q).sections.flatMap((s) => s.blocks).find((b) => b.kind === "table");
    assert.deepEqual(table({ audience: "app", platform: "ios" }), table({ audience: "web" }));
    const text = textOf(legalContentFor("privacy", { audience: "app" }));
    assert.match(text, /analytics and the AI coach in Settings · Privacy/);
    assert.doesNotMatch(text, /with Cookie settings/);
  });

  it("an app: the licences are those of the apps (Chal with its whole notice, no Stockfish build, no web packages)", () => {
    const content = legalContentFor("licenses", { audience: "app" });
    const text = textOf(content);
    assert.deepEqual(content.sections.map((s) => s.id), ["chess-engine", "open-data", "fonts", "icons", "sounds-and-pieces", "contact"]);
    assert.doesNotMatch(text, /GPL|Web Worker|next-themes/);
    const words = (s: string) => s.replace(/\s+/g, " ").trim();
    const file = words(readFileSync(path.join(ROOT, "packages/native-engine/LICENSE"), "utf8"));
    assert.equal(words(CHAL_NOTICE.join(" ")).replace("License. Copyright", "License Copyright").replace("Thanki. Permission", "Thanki Permission"), file);
  });

  it("owner placeholders never reach a reader, and no text ends in the space before one", () => {
    for (const [name, content] of appDocs()) {
      assert.doesNotMatch(textOf(content), /\[[A-Z]/, name);
      for (const b of content.sections.flatMap((s) => s.blocks)) {
        const texts = b.kind === "paragraph" ? [b.runs] : b.kind === "list" ? b.items : b.rows.flat();
        for (const runs of texts) assert.equal(runs.at(-1)?.text.trimEnd(), runs.at(-1)?.text, name);
      }
    }
    assert.equal(legalContentFor("terms", { audience: "app" }).updated, null, "the owner has not set the dates");
  });

  it("a caller may change what it got", () => {
    const id: LegalContentId = "licenses";
    const one = legalContentFor(id, { audience: "app" });
    const block = one.sections[0]!.blocks[0]!;
    assert.ok(block.kind === "paragraph");
    block.runs[0]!.text = "x";
    const again = legalContentFor(id, { audience: "app" }).sections[0]!.blocks[0]!;
    assert.ok(again.kind === "paragraph" && again.runs[0]!.text !== "x");
  });
});
