// Help center content (phase-11 plan §12.1 `content/help.test.ts`, S8, D22, §8.15): 31 answers with unique ids, the
// board's topic counts, the fair-use answer rendered from COACH_LIMITS (never a typed number), every link a real route,
// the copy decisions (15-day guarantee, 6-digit reset code, no provider or AI vendor named), search and deep links.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { GRACE_MS } from "@repo/game-core/constants";
import { COACH_LIMITS } from "@/lib/billing/coach-limits";
import { MONEY_BACK_DAYS, PRICES_TAX_LINE } from "@/lib/billing/copy";
import { BILLING_PLANS, LIFETIME_PRODUCT, formatPrice } from "@/lib/billing/plans";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { resolveHelpHash } from "@/lib/help/search";
import { HELP_ANSWERS, HELP_POPULAR, HELP_TOPIC_IDS, HELP_TOPICS, fairUseAnswer, searchHelp, topicCount } from "./help";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** App routes from app/**\/page.tsx (route groups and private folders dropped; dynamic segments kept as patterns). */
function appRoutes(): RegExp[] {
  const out: RegExp[] = [];
  const walk = (dir: string, segs: string[]) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name.startsWith("_")) continue;
        walk(full, /^\(.*\)$/.test(name) ? segs : [...segs, name]);
      } else if (name === "page.tsx") {
        const pattern = segs
          .map((s) => (/^\[\[?\.\.\./.test(s) ? ".*" : /^\[.*\]$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
          .join("/");
        out.push(new RegExp(`^/${pattern}$`));
      }
    }
  };
  walk(path.join(WEB, "app"), []);
  return out;
}

describe("content/help.ts", () => {
  it("31 answers with unique ids that are valid anchors and analytics ids", () => {
    assert.equal(HELP_ANSWERS.length, 31);
    const ids = HELP_ANSWERS.map((a) => a.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^[a-z][a-z0-9_-]{0,47}$/, id);
    for (const id of ids) assert.ok(!(HELP_TOPIC_IDS as readonly string[]).includes(id), `answer id ${id} clashes with a topic`);
  });

  it("topic counts as the plan gives them (6, 6, 7, 6, 6) and every answer has a known topic", () => {
    assert.deepEqual(
      HELP_TOPICS.map((t) => [t.id, topicCount(t.id)]),
      [["getting-started", 6], ["training", 6], ["coach-review", 7], ["billing", 6], ["account", 6]],
    );
  });

  it("fair-use renders COACH_LIMITS (D22): other limits give other numbers, and the source types none", () => {
    const answer = HELP_ANSWERS.find((a) => a.id === "fair-use")!;
    assert.equal(answer.topic, "coach-review");
    assert.equal(answer.a, fairUseAnswer(COACH_LIMITS));
    for (const n of [COACH_LIMITS.member.perDay, COACH_LIMITS.member.perMonth, COACH_LIMITS.trial.perDay, COACH_LIMITS.trial.perTrial]) {
      assert.ok(answer.a.includes(String(n)), `fair-use names ${n}`);
    }
    const other = fairUseAnswer({ member: { perDay: 17, perMonth: 171 }, trial: { perDay: 3, perTrial: 33 } });
    for (const n of ["17", "171", "3", "33"]) assert.ok(other.includes(n));
    const source = readFileSync(path.join(WEB, "content/help.ts"), "utf8");
    for (const n of [COACH_LIMITS.member.perDay, COACH_LIMITS.member.perMonth, COACH_LIMITS.trial.perDay, COACH_LIMITS.trial.perTrial]) {
      assert.doesNotMatch(source, new RegExp(`\\b${n} (questions|a day|a month|in total)`), `content/help.ts types the number ${n}`);
    }
  });

  it("every link is a known route", () => {
    const routes = appRoutes();
    const hrefs = [
      ...HELP_ANSWERS.flatMap((a) => (a.links ?? []).map((l) => l.href)),
      ...HELP_POPULAR.flatMap((p): string[] => ("signedInHref" in p ? [p.signedInHref, p.href] : [p.href])),
    ];
    assert.ok(hrefs.length >= 8);
    for (const href of hrefs) {
      const p = href.split(/[?#]/)[0]!;
      assert.ok(routes.some((r) => r.test(p)), `${href} is not a route`);
    }
  });

  it("copy decisions: the 15-day guarantee, the prices from the catalog, the reset code, the reconnect window", () => {
    const by = (id: string) => HELP_ANSWERS.find((a) => a.id === id)!.a;
    assert.match(by("how-do-i-cancel"), new RegExp(`${MONEY_BACK_DAYS}-day money-back guarantee`));
    assert.equal(MONEY_BACK_DAYS, 15);
    assert.ok(by("how-much").startsWith(`${formatPrice(BILLING_PLANS.monthly.priceCents)} a month, or ${formatPrice(BILLING_PLANS.yearly.priceCents)} a year`));
    assert.ok(by("how-much").includes(`or ${formatPrice(LIFETIME_PRODUCT.priceCents)} once for lifetime access`));
    assert.ok(by("how-much").endsWith(PRICES_TAX_LINE));
    assert.match(by("how-do-i-cancel"), new RegExp(`within ${MONEY_BACK_DAYS} days of your first payment, once per person`));
    assert.match(by("reset-password"), /6-digit code/);
    // DELETE /api/me cancels the membership itself; ME-11 sends a code, not a link (native 11 §10).
    assert.match(by("delete-account"), new RegExp(`cancels an active membership at once.*last ${MONEY_BACK_DAYS} days`));
    assert.match(by("change-email"), /6-digit code to the new address/);
    assert.match(by("importing-time"), /^Importing starts when your trial begins/);
    assert.match(by("disconnect"), new RegExp(`^You have ${GRACE_MS / 1000} seconds`));
  });

  it("names the payment provider only in the payments answer (BILLING_PROVIDER_INFO), and no AI model or vendor (R0.10, R0.12)", () => {
    const text = JSON.stringify(HELP_ANSWERS);
    const others = JSON.stringify(HELP_ANSWERS.filter((a) => a.id !== "who-processes-payments"));
    assert.ok(!others.includes(BILLING_PROVIDER_INFO.displayName), "the provider is named in the payments answer only");
    assert.ok(HELP_ANSWERS.find((a) => a.id === "who-processes-payments")!.a.includes(`${BILLING_PROVIDER_INFO.displayName}, our merchant of record`));
    assert.doesNotMatch(text, /stripe|paddle/i);
    assert.doesNotMatch(text, /anthropic|claude|openai|gpt|gemini|openrouter|llama|mistral/i);
  });
});

describe("search and deep links", () => {
  it("tokens are AND-ed over question + answer, accent and case blind", () => {
    const hits = searchHelp(HELP_ANSWERS, "import games");
    assert.ok(hits.length >= 1);
    assert.ok(hits.some((h) => h.id === "what-the-coach-does"));
    assert.deepEqual(searchHelp(HELP_ANSWERS, "refund to paypal"), []);
    assert.deepEqual(searchHelp(HELP_ANSWERS, "   "), []);
    assert.ok(searchHelp(HELP_ANSWERS, "FAIR use").some((h) => h.id === "fair-use"));
    assert.ok(searchHelp(HELP_ANSWERS, "Lichéss").some((h) => h.id === "connect-lichess"));
  });

  it("#topic selects it; #a-<id> and #<id> open the answer; unknown → null", () => {
    const ids = HELP_TOPIC_IDS;
    assert.deepEqual(resolveHelpHash("#billing", ids, HELP_ANSWERS), { topic: "billing", answer: null });
    assert.deepEqual(resolveHelpHash("#a-how-do-i-cancel", ids, HELP_ANSWERS), { topic: "billing", answer: "how-do-i-cancel" });
    assert.deepEqual(resolveHelpHash("#fair-use", ids, HELP_ANSWERS), { topic: "coach-review", answer: "fair-use" });
    assert.equal(resolveHelpHash("#nope", ids, HELP_ANSWERS), null);
    assert.equal(resolveHelpHash("", ids, HELP_ANSWERS), null);
    assert.equal(resolveHelpHash("#%E0%A4%A", ids, HELP_ANSWERS), null);
  });

  it("staging m5: an answer's element id is its own id (`#fair-use` matches it), unique beside the topic buttons' ids", () => {
    const src = readFileSync(path.join(WEB, "app/(marketing)/help/_components/HelpSearch.tsx"), "utf8");
    assert.match(src, /<details\s[^>]*\bid=\{a\.id\}/, "the answer <details> carries id={a.id}");
    assert.doesNotMatch(src, /id=\{`a-\$\{a\.id\}`\}/);
    const answerIds = HELP_ANSWERS.map((a) => a.id);
    assert.ok(answerIds.includes("fair-use"));
    for (const id of answerIds) assert.ok(!(HELP_TOPIC_IDS as readonly string[]).includes(id), `answer id ${id} is also a topic id`);
    assert.equal(new Set([...answerIds, ...HELP_TOPIC_IDS, "help-search"]).size, answerIds.length + HELP_TOPIC_IDS.length + 1);
  });
});
