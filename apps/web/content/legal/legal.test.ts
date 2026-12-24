// The legal documents (phase-11 plan S10, D24; interface check R0.7, R0.10; docs/native/BACKEND-COMPLIANCE.md C4, C5):
// the board's sections, the processors of architecture §3.3.1, the 15-day guarantee and the trial terms in Terms, the
// cookie tables equal to the inventory, and a licences page whose engine facts and package licences match the files in
// the repository. What an app reads instead: ./api.test.ts.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { MONEY_BACK_DAYS, PRICES_TAX_LINE } from "@/lib/billing/copy";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { COOKIE_INVENTORY } from "@/lib/consent/cookie-inventory";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { AI_PROVIDER } from "@/lib/coach/ai-provider";
import { COOKIES } from "./cookies";
import { BROWSER_PACKAGES, LICENSES, STOCKFISH } from "./licenses";
import { COACH_MESSAGE_DAYS, PRIVACY, PRIVACY_PROCESSORS, privacyFor } from "./privacy";
import { TERMS } from "./terms";
import { LEGAL_NAV, sectionText, type LegalDoc } from "./types";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DOCS: LegalDoc[] = [TERMS, PRIVACY, COOKIES, LICENSES];
const all = (d: LegalDoc) => d.sections.map(sectionText).join("\n");

describe("legal documents", () => {
  it("the board's contents lists, with the sections of the apps and the AI coach, and unique anchor ids", () => {
    assert.deepEqual(TERMS.sections.map((s) => s.title), ["Who we are", "Your account", "Memberships and billing", "Memberships bought in the apps", "Acceptable use", "Content and games", "Ending the agreement", "The apps", "Liability", "Contact"]);
    assert.deepEqual(PRIVACY.sections.map((s) => s.title), ["What we collect", "Linked chess accounts", "The AI coach", "How we use it", "Processors", "Your rights", "Retention", "Contact"]);
    assert.deepEqual(COOKIES.sections.map((s) => s.title), ["What cookies are", "Cookies we use", "Analytics", "Your choices", "Contact"]);
    for (const d of DOCS) {
      const ids = d.sections.map((s) => s.id);
      assert.equal(new Set(ids).size, ids.length, d.id);
      for (const id of ids) assert.match(id, /^[a-z][a-z0-9-]*$/);
    }
    assert.deepEqual(LEGAL_NAV.map((n) => n.href), DOCS.map((d) => d.href));
  });

  it("Terms: trial terms, lifetime, the 15-day guarantee's definition, the merchant of record, the age clause, fair use", () => {
    const t = all(TERMS);
    assert.match(t, new RegExp(`${TRIAL_DAYS} days and is available once per person`));
    assert.match(t, new RegExp(`charged on day ${TRIAL_DAYS + 1}`));
    assert.equal(MONEY_BACK_DAYS, 15);
    assert.match(t, new RegExp(`${MONEY_BACK_DAYS}-day money-back guarantee: you can ask for a full refund within ${MONEY_BACK_DAYS} days of the first paid charge of a membership`));
    assert.match(t, /lifetime access included\)\. It applies once per person\./);
    assert.match(t, /The refund ends access to the membership it refunds\./);
    assert.match(t, /\$200 once for lifetime access/);
    assert.match(t, /you pay once\. There are no renewals, and access lasts for the life of the service\./);
    assert.match(t, /You keep access until the end of the period you paid for\./);
    assert.ok(t.includes(PRICES_TAX_LINE));
    assert.ok(t.includes(`Orders are processed by ${BILLING_PROVIDER_INFO.displayName}, our online reseller and merchant of record`));
    assert.ok(t.includes(`${BILLING_PROVIDER_INFO.displayName}'s buyer terms also apply`));
    assert.match(t, /at least 16 years old .* consent of a parent or guardian/);
    assert.match(t, /fair-use limit/);
  });

  it("Terms: what may not be posted, reports and blocks; purchases in the apps follow the store's rules (proposal texts)", () => {
    const section = (id: string) => sectionText(TERMS.sections.find((s) => s.id === id)!);
    const use = section("acceptable-use");
    for (const banned of [/hate, threats, insults or harassment/, /exploits children/, /violence/, /false identity/, /spam/, /against the law/]) assert.match(use, banned);
    assert.match(use, /Do not cheat/);
    assert.match(use, /report and block other players/);
    assert.doesNotMatch(use, /\[/, "no owner placeholder is left in the clause");
    const apps = section("memberships-in-the-apps");
    assert.match(apps, /You buy from Apple or Google/);
    assert.match(apps, /renews automatically until you cancel it/);
    assert.match(apps, /decided by Apple \(reportaproblem\.apple\.com\) or by Google Play/);
    assert.match(section("ending-the-agreement"), /only you can cancel it, in the store/);
    assert.match(section("content-and-games"), /written by an AI model and can be wrong/);
  });

  it("Privacy lists every processor of architecture §3.3.1 (the payment provider by its legal name, the AI provider by name) and both sources", () => {
    const named = ["Vercel", "Neon", "Oracle Cloud", "Cloudflare", "Clerk", AI_PROVIDER.name, "PostHog", "Sentry", "Resend", "Apple", "Google"];
    const p = all(PRIVACY);
    for (const n of named) assert.ok(PRIVACY_PROCESSORS.some((x) => x.name === n) && p.includes(n), n);
    assert.ok(PRIVACY_PROCESSORS.some((x) => x.name === BILLING_PROVIDER_INFO.legalName && /merchant of record \(it uses Stripe to process cards\)/.test(x.role)));
    assert.ok(p.includes(BILLING_PROVIDER_INFO.legalName));
    assert.ok(p.includes("Chess.com") && p.includes("Lichess"));
    assert.match(p, /Contact messages: 180 days/);
    assert.match(p, /Consent records: 24 months/);
  });

  it("Privacy, The AI coach: who receives what, what does not go out, the retention of the worker", () => {
    const coach = (env: Record<string, string>) => sectionText(privacyFor("web", env).sections.find((s) => s.id === "ai-coach")!);
    assert.equal(AI_PROVIDER.privacyHref, "/privacy#ai-coach");
    assert.match(coach({}), new RegExp(`We send the text to ${AI_PROVIDER.name}, which passes it to the company that runs the model`));
    // What packages/chess-analysis/src/coach/facts.ts puts in the prompt: a rating range, never a name (D15).
    assert.match(coach({}), /the range your rating is in, your question and the earlier questions and answers/);
    assert.match(coach({}), /not sent: your name, username, email address or payment details/);
    // The text follows the switch: it never says that the website asks while it does not.
    assert.match(coach({}), /In the apps the coach works only after you allow it.*On the website, a question is sent when you ask it/);
    assert.match(coach({ COACH_AI_PERMISSION: "everyone" }), /The coach works only after you allow it.*on the website in Settings · Account/);
    const worker = readFileSync(path.join(WEB, "../analysis-worker/src/scheduler/recurring/coach-housekeeping.ts"), "utf8");
    assert.ok(worker.includes(`COACH_MESSAGE_KEEP_DAYS = ${COACH_MESSAGE_DAYS};`), "the retention the worker applies");
  });

  it("Privacy: analytics only with permission and under the account's reference, as the server sends it (C1)", () => {
    const p = all(PRIVACY);
    assert.match(p, /which features are used, only if you allow it\. The events carry the reference number of your account, never your name or email/);
    assert.match(p, /If you have not allowed analytics, these counts carry nothing that points to you/);
    assert.doesNotMatch(p, /random id\b/);
  });

  it("the payment provider is named only through BILLING_PROVIDER_INFO; the AI provider only in the privacy policy", () => {
    for (const d of DOCS) {
      const t = all(d);
      assert.doesNotMatch(t, /paddle/i, d.id);
      if (d.id !== "privacy") assert.doesNotMatch(t, /stripe/i, d.id);
      if (d.id !== "privacy") assert.ok(!t.includes(AI_PROVIDER.name), d.id);
      // The companies behind the models change with the environment: the owner names them in the placeholder.
      assert.doesNotMatch(t, /anthropic|claude|openai|gpt|gemini|llama|mistral/i, d.id);
    }
    // The sources never type the provider's name (a provider change is one import, lib/billing/providers/info.ts).
    for (const file of ["terms.ts", "privacy.ts", "cookies.ts"]) {
      const src = readFileSync(path.join(WEB, "content", "legal", file), "utf8");
      assert.ok(!src.includes(BILLING_PROVIDER_INFO.displayName), file);
      assert.ok(!src.includes(AI_PROVIDER.name), `${file} types the AI provider's name`);
    }
    assert.match(all(COOKIES), new RegExp(`Checkout happens on a page hosted by ${BILLING_PROVIDER_INFO.displayName}`));
  });

  it("Cookies: the two tables are the inventory (every entry once)", () => {
    const rows = COOKIES.sections.flatMap((s) => s.blocks).flatMap((b) => (b.kind === "table" ? b.rows : []));
    assert.equal(rows.length, COOKIE_INVENTORY.length);
    for (const e of COOKIE_INVENTORY) assert.ok(rows.some((r) => r[0] === e.name && r[3] === e.purpose), e.name);
  });

  it("Licences: Stockfish with the source tag and the written offer; the engine files exist", () => {
    const l = all(LICENSES);
    assert.ok(l.includes("Stockfish 18") && l.includes("GPL-3.0"));
    assert.ok(l.includes(STOCKFISH.sourceTag));
    assert.match(l, /Written offer: the complete corresponding source code/);
    const source = readFileSync(path.join(WEB, "public", STOCKFISH.source), "utf8");
    assert.ok(source.includes(STOCKFISH.sourceTag) && source.includes(STOCKFISH.net) && source.includes("GPL-3.0"));
    assert.ok(existsSync(path.join(WEB, "public", STOCKFISH.copying)));
    assert.match(readFileSync(path.join(WEB, "public", STOCKFISH.copying), "utf8"), /GNU GENERAL PUBLIC LICENSE\s+Version 3/);
  });

  it("Licences: each package is a runtime dependency and its licence is the one its package.json declares", () => {
    const pkg = JSON.parse(readFileSync(path.join(WEB, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    for (const p of BROWSER_PACKAGES) {
      assert.ok(pkg.dependencies[p.name], `${p.name} is not a dependency`);
      const meta = JSON.parse(readFileSync(path.join(WEB, "node_modules", p.name, "package.json"), "utf8")) as { license?: unknown };
      assert.equal(typeof meta.license === "string" ? meta.license : null, p.licence, p.name);
    }
  });
});
