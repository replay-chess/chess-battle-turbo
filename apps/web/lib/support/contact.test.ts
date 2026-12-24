// Contact rules (phase-11 plan §12.1 `lib/support/contact.test.ts`; proof file of the `contact-email-dry-run` test
// hook): the reference format, the durable limits, the honeypot (SPAM row, nothing sent), the dry-run hook (only with
// test hooks on), the email subject and body hygiene, and the daily budget (acknowledgement skipped at 20 sent today,
// the support copy deferred at 40). The database is a recording fake here; the same functions run on Postgres in
// test/api/contact.contract.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Prisma } from "@repo/db";
import {
  CONTACT_EMAIL_MAX,
  CONTACT_LIMIT_PER_EMAIL_HOUR,
  CONTACT_LIMIT_PER_IP_HOUR,
  CONTACT_LIMIT_PER_USER_HOUR,
  CONTACT_MESSAGE_MAX,
  CONTACT_MESSAGE_MIN,
  CONTACT_NAME_MAX,
  CONTACT_TOPICS,
  ContactRequest,
  contactReference,
} from "@repo/contracts/http/contact";
import { isApiError } from "@/lib/api/api-error";
import { cleanSubject, cleanText, sendEmail } from "@/lib/email/send";
import { supportAckEmail } from "@/lib/email/templates/support-ack";
import { supportRequestEmail, supportRequestSubject } from "@/lib/email/templates/support-request";
import {
  CONTACT_FORM_LIMITS,
  CONTACT_FORM_TOPICS,
  CONTACT_FIELD_COPY,
  contactRefParam,
  validateContactForm,
} from "./contact-rules";
import {
  DAILY_BUDGET_ERROR,
  SUPPORT_ACK_DAILY_BUDGET,
  SUPPORT_SEND_DAILY_BUDGET,
  anonIdempotencyUserId,
  contactDryRun,
  contactIpHash,
  createSupportRequest,
  claimSupportRequestSql,
  deliverSupportRequest,
  deviceClassOf,
  retryAfterFromOldest,
  durableRetryAfter,
  emailLimitKey,
  retryFailedSupportRequests,
  SUPPORT_CLAIM_STALE_MS,
  type SupportDb,
} from "./contact.server";

const NOW = new Date("2026-11-19T10:00:00.000Z");
const HOOKS_ON = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" };

type Call = { text: string; values: unknown[] };

/** A recording SupportDb: answers each statement by the first matching rule. */
function fakeDb(rules: { match: RegExp; rows?: unknown[]; count?: number }[]) {
  const calls: Call[] = [];
  const answer = (sql: Prisma.Sql) => {
    calls.push({ text: sql.text, values: sql.values });
    return rules.find((r) => r.match.test(sql.text));
  };
  const db: SupportDb = {
    $queryRaw: async <T,>(sql: Prisma.Sql) => (answer(sql)?.rows ?? []) as T,
    $executeRaw: async (sql: Prisma.Sql) => answer(sql)?.count ?? 1,
  };
  return { db, calls };
}

const body = (over: Partial<ContactRequest> = {}): ContactRequest => ({
  name: "Ana Example",
  email: "ana@example.test",
  topic: "billing",
  message: "My membership still says activating after checkout.",
  ...over,
});

describe("reference and pure helpers", () => {
  it("RC- plus 20000 + id, five digits or more", () => {
    assert.equal(contactReference(418n), "RC-20418");
    assert.equal(contactReference(1), "RC-20001");
    assert.equal(contactReference(123_456n), "RC-143456");
    assert.match(contactReference(0), /^RC-\d{5,}$/);
  });

  it("the IP hash is 32 hex characters, peppered, and never the IP", () => {
    const h = contactIpHash("203.0.113.9", "pepper");
    assert.match(h, /^[0-9a-f]{32}$/);
    assert.notEqual(h, contactIpHash("203.0.113.9", "other"));
    assert.ok(!h.includes("203"));
  });

  it("an anonymous idempotency scope is negative and stable per IP hash", () => {
    const h = contactIpHash("203.0.113.9", "p");
    assert.ok(anonIdempotencyUserId(h) < 0n);
    assert.equal(anonIdempotencyUserId(h), anonIdempotencyUserId(h));
    assert.notEqual(anonIdempotencyUserId(h), anonIdempotencyUserId(contactIpHash("203.0.113.10", "p")));
    assert.equal(anonIdempotencyUserId(null), -1n);
  });

  it("the per-email limit counts the address without a +tag, case-insensitively (FIX-1)", () => {
    assert.equal(emailLimitKey("Ana+x@Example.test"), "ana@example.test");
    assert.equal(emailLimitKey("ana+a+b@example.test"), "ana@example.test");
    assert.equal(emailLimitKey("ana@example.test"), "ana@example.test");
    assert.equal(emailLimitKey("+tag@example.test"), "@example.test", "a leading tag goes too, as split_part does in SQL (verify-2)");
    assert.equal(emailLimitKey("+Other@Example.test"), "@example.test");
  });

  it("a 429's Retry-After follows the limit that tripped, the longest wait when both did (FIX-1)", () => {
    const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
    assert.equal(durableRetryAfter(undefined, NOW), null);
    assert.equal(durableRetryAfter({ by_ip: 4, by_email: 2, frees_ip: ago(10), frees_email: ago(50) }, NOW), null);
    assert.equal(durableRetryAfter({ by_ip: 1, by_email: 3, frees_ip: ago(50), frees_email: ago(30) }, NOW), 1800, "the email limit's row, not the IP's older one");
    assert.equal(durableRetryAfter({ by_ip: 5, by_email: 1, frees_ip: ago(40), frees_email: ago(55) }, NOW), 1200);
    assert.equal(durableRetryAfter({ by_ip: 5, by_email: 3, frees_ip: ago(40), frees_email: ago(10) }, NOW), 3000);
  });

  it("a signed-in sender has a limit of their own (docs/native B1); the longest wait wins", () => {
    const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
    const base = { by_ip: 0, by_email: 0, frees_ip: null, frees_email: null };
    assert.equal(durableRetryAfter({ ...base, by_user: CONTACT_LIMIT_PER_USER_HOUR - 1, frees_user: ago(50) }, NOW), null);
    assert.equal(durableRetryAfter({ ...base, by_user: CONTACT_LIMIT_PER_USER_HOUR, frees_user: ago(50) }, NOW), 600);
    assert.equal(durableRetryAfter({ ...base, by_user: CONTACT_LIMIT_PER_USER_HOUR, frees_user: ago(50), by_email: 3, frees_email: ago(20) }, NOW), 2400);
  });

  it("retry-after counts to the oldest counted row's hour", () => {
    assert.equal(retryAfterFromOldest(new Date(NOW.getTime() - 50 * 60_000), NOW), 600);
    assert.equal(retryAfterFromOldest(new Date(NOW.getTime() - 3_600_000), NOW), 1);
    assert.equal(retryAfterFromOldest(null, NOW), 60);
  });

  it("device class from the user agent (iPads unknown)", () => {
    assert.equal(deviceClassOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148"), "phone");
    assert.equal(deviceClassOf("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36"), "phone");
    assert.equal(deviceClassOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15"), "desktop");
    assert.equal(deviceClassOf("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)"), undefined);
    assert.equal(deviceClassOf(null), undefined);
  });

  it("dry run only with CONTACT_EMAIL_DRY_RUN=1 and test hooks on; never in production", () => {
    assert.equal(contactDryRun({ ...HOOKS_ON, CONTACT_EMAIL_DRY_RUN: "1" }), true);
    assert.equal(contactDryRun({ ...HOOKS_ON }), false);
    assert.equal(contactDryRun({ CONTACT_EMAIL_DRY_RUN: "1", NEXT_PUBLIC_APP_ENV: "production", ALLOW_TEST_HOOKS: "1" }), false);
    assert.equal(contactDryRun({ CONTACT_EMAIL_DRY_RUN: "1" }), false);
  });
});

describe("the browser rules match the contract", () => {
  it("limits and topics are the contract's", () => {
    assert.deepEqual([...CONTACT_FORM_TOPICS], [...CONTACT_TOPICS]);
    assert.deepEqual(CONTACT_FORM_LIMITS, {
      nameMax: CONTACT_NAME_MAX,
      emailMax: CONTACT_EMAIL_MAX,
      messageMin: CONTACT_MESSAGE_MIN,
      messageMax: CONTACT_MESSAGE_MAX,
    });
  });

  it("the form accepts what the contract accepts and names the three fields it refuses", () => {
    const ok = { name: "Ana", email: "ana@example.test", message: "Ten chars!" };
    assert.deepEqual(validateContactForm(ok), {});
    assert.equal(ContactRequest.safeParse({ ...ok, topic: "bug" }).success, true);
    assert.deepEqual(validateContactForm({ name: " ", email: "ana@", message: "short" }), {
      name: CONTACT_FIELD_COPY.name,
      email: CONTACT_FIELD_COPY.email,
      message: CONTACT_FIELD_COPY.message,
    });
    assert.equal(validateContactForm({ ...ok, message: "x".repeat(5001) }).message, CONTACT_FIELD_COPY.messageLong);
    for (const bad of ["a b@c.de", "no-at.example", "x@y"]) assert.ok(validateContactForm({ ...ok, email: bad }).email, bad);
  });

  it("?ref= keeps only the contract's characters", () => {
    assert.equal(contactRefParam("sub_0Nf3ZkPq"), "sub_0Nf3ZkPq");
    assert.equal(contactRefParam("../../etc"), null);
    assert.equal(contactRefParam(null), null);
  });
});

describe("createSupportRequest", () => {
  it("under the limits: one RECEIVED row with the context, the IP hash and the viewer", async () => {
    const { db, calls } = fakeDb([
      { match: /count\(\*\) FILTER/, rows: [{ by_ip: 0, by_email: 0, frees_ip: null, frees_email: null }] },
      { match: /INSERT INTO support_requests/, rows: [{ id: 418n }] },
    ]);
    const out = await createSupportRequest(db, {
      body: body({ context: { path: "/checkout/activating?x=1", ref: "sub_123" } }),
      viewer: { id: 7n },
      ipHash: "a".repeat(32),
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      now: NOW,
      env: { NEXT_PUBLIC_APP_ENV: "dev" },
    });
    assert.deepEqual(out, { reference: "RC-20418", id: 418n, spam: false });
    const insert = calls[1]!;
    assert.match(insert.text, /'?SupportStatus'?/);
    assert.ok(insert.values.includes("RECEIVED"));
    assert.ok(insert.values.includes("BILLING"));
    assert.ok(insert.values.includes(7n));
    const ctx = JSON.parse(insert.values.find((v) => typeof v === "string" && v.startsWith("{")) as string);
    assert.deepEqual(ctx, { v: 1, path: "/checkout/activating", ref: "sub_123", appEnv: "dev", deviceClass: "phone" });
  });

  it("honeypot: stored as SPAM with a real-looking reference", async () => {
    const { db, calls } = fakeDb([
      { match: /count\(\*\) FILTER/, rows: [{ by_ip: 0, by_email: 0, frees_ip: null, frees_email: null }] },
      { match: /INSERT INTO support_requests/, rows: [{ id: 9n }] },
    ]);
    const out = await createSupportRequest(db, { body: body({ website: "https://spam.example" }), viewer: null, ipHash: null, userAgent: null, now: NOW, env: {} });
    assert.equal(out.spam, true);
    assert.match(out.reference, /^RC-\d{5,}$/);
    assert.ok(calls[1]!.values.includes("SPAM"));
    assert.ok(calls[1]!.values.includes(null), "anonymous: userId null");
  });

  for (const [label, counts] of [
    ["the IP hash", { by_ip: CONTACT_LIMIT_PER_IP_HOUR, by_email: 0, frees_ip: new Date(NOW.getTime() - 40 * 60_000), frees_email: null }],
    ["the member", { by_ip: 0, by_email: 0, by_user: CONTACT_LIMIT_PER_USER_HOUR, frees_ip: null, frees_email: null, frees_user: new Date(NOW.getTime() - 40 * 60_000) }],
    ["the email", { by_ip: 0, by_email: CONTACT_LIMIT_PER_EMAIL_HOUR, frees_ip: null, frees_email: new Date(NOW.getTime() - 40 * 60_000) }],
  ] as const) {
    it(`durable limit by ${label}: 429 rate_limited with the seconds until that limit frees a slot, nothing inserted`, async () => {
      const { db, calls } = fakeDb([
        { match: /count\(\*\) FILTER/, rows: [counts] },
      ]);
      await assert.rejects(
        createSupportRequest(db, { body: body(), viewer: null, ipHash: "b".repeat(32), userAgent: null, now: NOW, env: {} }),
        (err: unknown) => isApiError(err) && err.code === "rate_limited" && err.retryAfterSec === 1200,
      );
      assert.equal(calls.length, 1);
    });
  }
});

describe("email hygiene", () => {
  it("subjects lose CR/LF (no header injection) and stay one line", () => {
    assert.equal(cleanSubject("Hi\r\nBcc: x@evil.test"), "Hi Bcc: x@evil.test");
    const s = supportRequestSubject({ reference: "RC-20001", topic: "bug", message: "Line one\r\nBcc: victim@example.test\nmore text that goes on and on beyond sixty characters" });
    assert.ok(!/[\r\n]/.test(s));
    assert.match(s, /^\[RC-20001\] A bug: Line one Bcc: victim@example\.test more text that goes on and…$/);
  });

  it("plain-text bodies: no HTML is interpreted, control characters stripped, CRLF normalised", () => {
    const m = supportRequestEmail(
      {
        reference: "RC-20002",
        name: "Eve\r\nX-Header: 1",
        email: "eve@example.test",
        topic: "other",
        message: "<script>alert(1)</script>\r\nsecond line\u0007",
        context: { path: "/pricing", appEnv: "test" },
        signedIn: false,
        receivedAt: NOW,
      },
      "support@example.test",
    );
    assert.equal(m.to, "support@example.test");
    assert.equal(m.replyTo, "eve@example.test");
    assert.match(m.text, /^From: Eve X-Header: 1 <eve@example\.test>$/m, "the name is one line");
    assert.ok(m.text.includes("<script>alert(1)</script>"), "kept verbatim as text (plain-text email)");
    const cleaned = cleanText(m.text);
    assert.ok(!cleaned.includes("\r") && !cleaned.includes("\u0007"));
    assert.ok(cleaned.includes("second line"));
  });

  it("the acknowledgement never repeats the message", () => {
    const ack = supportAckEmail("RC-20003", "ana@example.test");
    assert.equal(ack.subject, "We got your message (RC-20003)");
    assert.ok(ack.text.includes("RC-20003"));
  });

  it("sendEmail: not configured → failure, never a silent success; Resend REST shape; timeout code", async () => {
    assert.deepEqual(await sendEmail({ to: "a@b.c", subject: "s", text: "t" }, { env: {} }), { ok: false, code: "not_configured" });
    let seen: { url: string; init: RequestInit } | null = null;
    const ok = await sendEmail(
      { to: "a@b.c", subject: "S\nX", text: "t", replyTo: "r@b.c" },
      {
        env: { RESEND_API_KEY: "re_test", EMAIL_FROM: "ReplayChess <onboarding@resend.dev>" },
        fetch: (async (url: string, init: RequestInit) => {
          seen = { url, init };
          return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 });
        }) as unknown as typeof fetch,
      },
    );
    assert.deepEqual(ok, { ok: true, id: "msg_1" });
    const sent = JSON.parse(String(seen!.init.body));
    assert.equal(seen!.url, "https://api.resend.com/emails");
    assert.deepEqual(sent, { from: "ReplayChess <onboarding@resend.dev>", to: ["a@b.c"], subject: "S X", text: "t", reply_to: "r@b.c" });
    assert.ok(seen!.init.signal instanceof AbortSignal);
    const timeout = await sendEmail(
      { to: "a@b.c", subject: "s", text: "t" },
      {
        env: { RESEND_API_KEY: "k", EMAIL_FROM: "f" },
        fetch: (async () => {
          throw Object.assign(new Error("t"), { name: "TimeoutError" });
        }) as unknown as typeof fetch,
      },
    );
    assert.deepEqual(timeout, { ok: false, code: "timeout" });
    const refused = await sendEmail(
      { to: "a@b.c", subject: "s", text: "t" },
      { env: { RESEND_API_KEY: "k", EMAIL_FROM: "f" }, fetch: (async () => new Response("{}", { status: 422 })) as unknown as typeof fetch },
    );
    assert.deepEqual(refused, { ok: false, code: "http_422" });
  });
});

describe("deliverSupportRequest (daily budget, dry run)", () => {
  const row = { id: 5n, name: "Ana", email: "ana@example.test", topic: "COACH", message: "A question about the coach.", context: { v: 1, appEnv: "test" }, userId: null, status: "RECEIVED", attempts: 0, createdAt: NOW };
  const env = { SUPPORT_INBOX: "support@example.test" };
  /** The outcome UPDATE (the claim is the UPDATE … RETURNING before it). */
  const outcome = (calls: Call[]) => calls.find((c) => /UPDATE/.test(c.text) && !/RETURNING/.test(c.text))!;

  function setup(sentToday: number, claimWon = true) {
    const { db, calls } = fakeDb([
      { match: /FROM support_requests WHERE id =/, rows: [row] },
      { match: /AS n FROM support_requests/, rows: [{ n: sentToday }] },
      { match: /RETURNING id/, rows: claimWon ? [{ id: 5n }] : [] },
      { match: /UPDATE support_requests/, count: 1 },
    ]);
    const sent: { to: string; subject: string }[] = [];
    const send = async (m: { to: string; subject: string }) => {
      sent.push({ to: m.to, subject: m.subject });
      return { ok: true as const, id: `msg_${sent.length}` };
    };
    return { db, calls, sent, send };
  }

  it("under 20 sent today: the support copy and the acknowledgement; row SENT with the Resend id", async () => {
    const { db, calls, sent, send } = setup(SUPPORT_ACK_DAILY_BUDGET - 1);
    assert.equal(await deliverSupportRequest(5n, { db, env, now: () => NOW, send }), "sent");
    assert.deepEqual(sent.map((s) => s.to), ["support@example.test", "ana@example.test"]);
    assert.match(sent[0]!.subject, /^\[RC-20005\] The coach: /);
    const update = outcome(calls);
    assert.match(update.text, /status = 'SENT'/);
    assert.ok(update.values.includes("msg_1"));
  });

  it("at 20 sent today the acknowledgement is skipped, the support copy still goes", async () => {
    const { db, sent, send } = setup(SUPPORT_ACK_DAILY_BUDGET);
    assert.equal(await deliverSupportRequest(5n, { db, env, now: () => NOW, send }), "sent");
    assert.deepEqual(sent.map((s) => s.to), ["support@example.test"]);
  });

  it("at 40 sent today nothing is sent: FAILED daily_budget, attempts unchanged", async () => {
    const { db, calls, sent, send } = setup(SUPPORT_SEND_DAILY_BUDGET);
    assert.equal(await deliverSupportRequest(5n, { db, env, now: () => NOW, send }), "deferred");
    assert.equal(sent.length, 0);
    assert.ok(!calls.some((c) => /RETURNING/.test(c.text)), "a deferred row is never claimed");
    const update = outcome(calls);
    assert.ok(update.values.includes(DAILY_BUDGET_ERROR));
    assert.ok(!/attempts = attempts/.test(update.text));
  });

  it("dry run (test hooks on): marked SENT without calling Resend", async () => {
    const { db, calls, sent, send } = setup(0);
    assert.equal(await deliverSupportRequest(5n, { db, env: { ...env, ...HOOKS_ON, CONTACT_EMAIL_DRY_RUN: "1" }, now: () => NOW, send }), "sent");
    assert.equal(sent.length, 0);
    assert.match(outcome(calls).text, /status = 'SENT'/);
  });

  it("a refused send: FAILED with the code, attempts + 1 (taken by the claim), reported by code only", async () => {
    const { db, calls } = setup(0);
    const reports: string[] = [];
    const r = await deliverSupportRequest(5n, { db, env, now: () => NOW, send: async () => ({ ok: false, code: "http_500" }), report: (c) => reports.push(c) });
    assert.equal(r, "failed");
    assert.deepEqual(reports, ["http_500"]);
    const claim = calls.find((c) => /RETURNING/.test(c.text))!;
    assert.match(claim.text, /attempts = attempts \+ 1/);
    assert.match(claim.text, /AND attempts = /, "only from the attempts value it read");
    const update = outcome(calls);
    assert.ok(!/attempts = attempts/.test(update.text), "attempts counted once");
    assert.ok(update.values.includes("http_500"));
  });

  it("a row another sender has claimed is skipped: nothing sent, nothing written (verify-2 correctness 3)", async () => {
    const { db, calls, sent, send } = setup(0, false);
    assert.equal(await deliverSupportRequest(5n, { db, env, now: () => NOW, send }), "skipped");
    assert.equal(sent.length, 0);
    assert.equal(calls.filter((c) => /UPDATE/.test(c.text)).length, 1, "only the lost claim");
  });

  it("the claim: a live 'sending:' marker blocks it, one older than SUPPORT_CLAIM_STALE_MS does not", () => {
    const sql = claimSupportRequestSql(5n, 2, NOW);
    assert.ok(sql.values.includes(2));
    assert.ok(sql.values.includes(`sending:${NOW.toISOString()}`));
    assert.ok(sql.values.includes(`sending:${new Date(NOW.getTime() - SUPPORT_CLAIM_STALE_MS).toISOString()}`));
  });

  it("no SUPPORT_INBOX: FAILED not_configured (the cron retries once it is set)", async () => {
    const { db } = setup(0);
    assert.equal(await deliverSupportRequest(5n, { db, env: {}, now: () => NOW, send: async () => ({ ok: true, id: "x" }) }), "failed");
  });

  it("a row that is SPAM, SENT or gone is skipped", async () => {
    const { db, calls } = fakeDb([{ match: /FROM support_requests WHERE id =/, rows: [] }]);
    assert.equal(await deliverSupportRequest(6n, { db, env, now: () => NOW }), "skipped");
    assert.match(calls[0]!.text, /status IN \('RECEIVED', 'FAILED'\)/);
  });

  it("the cron retry stops at a spent budget", async () => {
    const { db } = fakeDb([
      { match: /SELECT id FROM support_requests/, rows: [{ id: 5n }, { id: 6n }, { id: 7n }] },
      { match: /FROM support_requests WHERE id =/, rows: [row] },
      { match: /AS n FROM support_requests/, rows: [{ n: SUPPORT_SEND_DAILY_BUDGET }] },
    ]);
    const report = await retryFailedSupportRequests({ db, env, now: () => NOW, send: async () => ({ ok: true, id: "x" }) });
    assert.deepEqual(report, { picked: 3, sent: 0, failed: 0, deferred: 1 });
  });
});
