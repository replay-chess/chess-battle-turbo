// Email templates and the one-click headers (phase-10 plan §12.1 `templates.test`, §7.9): every template renders a
// text part and HTML, all links absolute to WEB_APP_URL and on known routes, no address in the body; bulk kinds carry
// `List-Unsubscribe: <…/api/email/unsubscribe?t=…>, <mailto:…>` + `List-Unsubscribe-Post`, transactional kinds do not;
// a bulk email without UNSUBSCRIBE_SECRET or any email without WEB_APP_URL is not built; the dry-run transport records
// and never calls out; Resend's answers map to retryable / final failures.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NOTIFICATION_KINDS } from "@repo/contracts/http/notifications.plain";
import { isBulkEmail } from "@repo/domain/notify/dispatch-rules";
import { verifyUnsubscribeToken } from "@repo/domain/notify/tokens";
import { parseAccountSettings } from "../config/env";
import { accountDeletedEmail, notificationEmail } from "./email";
import { DryRunTransport, maskEmail, ResendTransport } from "./transport";

const UNSUB = "u".repeat(40);
const base = { WEB_APP_URL: "https://replay.example", UNSUBSCRIBE_SECRET: UNSUB, EMAIL_TRANSPORT: "dry-run" };
const settings = parseAccountSettings(base, "test");
const now = new Date("2026-12-02T10:00:00Z");
const KNOWN_PATHS = [/^\/train$/, /^\/games$/, /^\/settings\/(membership|account|notifications)(\?export=ready)?$/, /^\/review\/c\w+$/, /^\/game\/c\w+$/, /^\/$/, /^\/email\/unsubscribe\?t=[\w.-]+$/];

function input(kind: (typeof NOTIFICATION_KINDS)[number]) {
  return {
    ref: "cnotification00000000001",
    kind,
    userRef: "cuser000000000000000001",
    name: "Martin Kaufmann",
    title: "Title",
    body: "Body text.",
    url: kind === "REVIEW_READY" ? "/review/cgame0000000000000001" : kind === "CHALLENGE" ? "/game/cgame0000000000000001" : null,
    data: kind === "ACCOUNT" ? { template: "export_ready" } : { due: 6, games: 4, accuracy: 81.25, accuracyChange: 2.5, fixed: 3, streak: 4 },
    to: "martin@example.com",
  };
}

describe("email templates", () => {
  for (const kind of NOTIFICATION_KINDS.filter((k) => k !== "TEST")) {
    it(`${kind}: text + HTML, absolute known links, no address, the right headers`, () => {
      const out = notificationEmail(input(kind), settings, now);
      assert.ok(out.ok, kind);
      const m = out.message;
      assert.ok(m.text.length > 40 && m.html.startsWith("<!doctype html>"));
      assert.match(m.text, /^ReplayChess\n/);
      assert.match(m.text, /Hi Martin,/, "the greeting uses the first name only");
      assert.ok(!m.html.includes("martin@example.com") && !m.text.includes("martin@example.com"));
      const links = [...m.html.matchAll(/href="([^"]+)"/g)].map((x) => x[1]!.replace(/&amp;/g, "&"));
      assert.ok(links.length >= 1);
      for (const l of links) {
        assert.ok(l.startsWith("https://replay.example/"), l);
        const path = l.slice("https://replay.example".length);
        assert.ok(KNOWN_PATHS.some((re) => re.test(path)), `known route: ${path}`);
      }
      if (isBulkEmail(kind)) {
        const lu = m.headers["List-Unsubscribe"]!;
        assert.match(lu, /^<https:\/\/replay\.example\/api\/email\/unsubscribe\?t=[\w.-]+>, <mailto:unsubscribe@playchess\.tech\?subject=unsubscribe>$/);
        assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
        const token = /t=([\w.-]+)>/.exec(lu)![1]!;
        assert.ok(verifyUnsubscribeToken(token, UNSUB, now).ok);
        assert.match(m.text, /Unsubscribe from these emails: https:\/\/replay\.example\/email\/unsubscribe\?t=/);
      } else {
        assert.deepEqual(m.headers, {});
        assert.ok(!m.text.includes("Unsubscribe"));
      }
    });
  }

  it("subjects and copy of the plan's emails", () => {
    const subject = (kind: (typeof NOTIFICATION_KINDS)[number], data?: Record<string, unknown>) => {
      const out = notificationEmail({ ...input(kind), ...(data ? { data } : {}) }, settings, now);
      assert.ok(out.ok);
      return out.message.subject;
    };
    assert.equal(subject("MISTAKES_DUE"), "6 mistakes are due today");
    assert.equal(subject("WEEKLY_PROGRESS"), "Your week: 4 games, 81.3% accuracy");
    assert.equal(subject("PAYMENT_FAILED"), "Your payment didn't go through");
    assert.equal(subject("ACCOUNT", { template: "export_failed" }), "Your export didn't finish");
    assert.equal(subject("ACCOUNT", { template: "email_changed" }), "Your sign-in email was changed");
    const deleted = accountDeletedEmail({ to: "x@example.com", name: null, deletionId: "cdel" }, settings);
    assert.ok(deleted.ok);
    assert.equal(deleted.message.subject, "Your ReplayChess account has been deleted");
    assert.ok(!deleted.message.text.includes("Notification settings"), "no settings link once the account is gone");
  });

  it("is not built without WEB_APP_URL, nor a bulk email without UNSUBSCRIBE_SECRET; a name that is an address is not greeted", () => {
    assert.deepEqual(notificationEmail(input("ACCOUNT"), parseAccountSettings({}, "test"), now), { ok: false, skip: "web_app_url_missing" });
    assert.deepEqual(notificationEmail(input("MISTAKES_DUE"), parseAccountSettings({ WEB_APP_URL: "https://replay.example" }, "test"), now), { ok: false, skip: "unsubscribe_not_configured" });
    const out = notificationEmail({ ...input("ACCOUNT"), name: "martin@example.com" }, settings, now);
    assert.ok(out.ok && out.message.text.includes("Hi,\n") && !out.message.text.includes("martin@"));
  });
});

describe("email transports", () => {
  it("dry-run records a masked address and the headers, never the HTML", async () => {
    const t = new DryRunTransport();
    const out = notificationEmail(input("MISTAKES_DUE"), settings, now);
    assert.ok(out.ok);
    const res = await t.send(out.message);
    assert.ok(res.ok && res.record);
    assert.equal(res.record.to, "ma***@example.com");
    assert.equal(res.record.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.ok(!JSON.stringify(res.record).includes("<html"));
    assert.equal(maskEmail("a@b.co"), "a***@b.co");
  });

  it("resend: POST /emails with the key and an idempotency key; 2xx ok, 429/5xx retryable, 4xx final, network retryable", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const answers = [new Response(JSON.stringify({ id: "re_1" }), { status: 200 }), new Response("{}", { status: 503 }), new Response(JSON.stringify({ name: "validation_error" }), { status: 422 })];
    const t = new ResendTransport({
      apiKey: "re_test_key",
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        const next = answers.shift();
        if (!next) throw new TypeError("fetch failed");
        return next;
      }) as unknown as typeof fetch,
    });
    const out = notificationEmail(input("PAYMENT_FAILED"), settings, now);
    assert.ok(out.ok);
    assert.deepEqual(await t.send(out.message), { ok: true, id: "re_1", record: null });
    assert.deepEqual(await t.send(out.message), { ok: false, retryable: true, status: 503, error: "http_503" });
    assert.deepEqual(await t.send(out.message), { ok: false, retryable: false, status: 422, error: "validation_error" });
    assert.equal((await t.send(out.message)).ok, false);
    assert.equal(calls[0]!.url, "https://api.resend.com/emails");
    const headers = calls[0]!.init.headers as Record<string, string>;
    assert.equal(headers.authorization, "Bearer re_test_key");
    assert.equal(headers["idempotency-key"], "email:cnotification00000000001");
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)).to, ["martin@example.com"]);
  });
});
