// Phase 11 wire contracts (phase-11 plan §7.2, §12.1-§12.2 edge cases): search query lengths and types, the public
// path refusing `game`, return-target kinds (D23), contact honeypot / lengths / reference, consent anonId and
// ConsentV1, feedback, and SystemNoticeV1 dates and areas.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONSENT_COOKIE, CONSENT_VERSION, ConsentRequest, ConsentResponse, ConsentV1 } from "./consent";
import {
  CONTACT_TOPIC_DB,
  CONTACT_TOPICS,
  ContactRequest,
  ContactResponse,
  contactReference,
} from "./contact";
import { FeedbackRequest } from "./feedback";
import { RETURN_TARGET_KINDS_WITH_BOARD, ReturnTarget, ReturnTargetKind, ReturnTargetQuery } from "./return-target";
import { PublicSearchQuery, SearchQuery, SearchResponse, SEARCH_TYPES, normaliseSearchQ } from "./search";
import { ClientUpgradeDetails, MaintenanceNoticeDetails, NoticeResponse, SystemNoticeV1 } from "./system";

const KT_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";

describe("SearchQuery / PublicSearchQuery (§7.2, §12.2 A1)", () => {
  it("q: 1 and 65 characters are refused, 2 and 64 accepted; trimmed, lower-cased, whitespace collapsed", () => {
    assert.equal(SearchQuery.safeParse({ q: "k" }).success, false);
    assert.equal(SearchQuery.safeParse({ q: "k".repeat(65) }).success, false);
    assert.equal(SearchQuery.safeParse({ q: "  k  " }).success, false, "trimmed before the length check");
    assert.equal(SearchQuery.parse({ q: "ka" }).q, "ka");
    assert.equal(SearchQuery.parse({ q: "k".repeat(64) }).q.length, 64);
    assert.equal(SearchQuery.parse({ q: "  Kasparov   VS  Topalov " }).q, "kasparov vs topalov");
    assert.equal(normaliseSearchQ(" Fair\tUse "), "fair use");
  });

  it("limit defaults to 4, coerces from the query string, caps at 10", () => {
    assert.equal(SearchQuery.parse({ q: "bank" }).limit, 4);
    assert.equal(SearchQuery.parse({ q: "bank", limit: "10" }).limit, 10);
    assert.equal(SearchQuery.safeParse({ q: "bank", limit: "11" }).success, false);
    assert.equal(SearchQuery.safeParse({ q: "bank", limit: "0" }).success, false);
  });

  it("types is a csv of known types; unknown types are refused", () => {
    assert.deepEqual(SearchQuery.parse({ q: "bank", types: "page,help" }).types, ["page", "help"]);
    assert.equal(SearchQuery.parse({ q: "bank" }).types, undefined);
    assert.equal(SearchQuery.safeParse({ q: "bank", types: "page,users" }).success, false);
    assert.deepEqual([...SEARCH_TYPES], ["page", "help", "legend", "position", "opening", "game"]);
  });

  it("the public path refuses types=game; the member path accepts it", () => {
    assert.equal(PublicSearchQuery.safeParse({ q: "martin", types: "game" }).success, false);
    assert.equal(PublicSearchQuery.safeParse({ q: "martin", types: "legend,game" }).success, false);
    assert.equal(PublicSearchQuery.safeParse({ q: "martin", types: "legend" }).success, true);
    assert.deepEqual(SearchQuery.parse({ q: "martin", types: "game" }).types, ["game"]);
  });

  it("SearchResponse: internal hrefs only, a FEN only as a thumbnail, at most 30 results", () => {
    const row = { type: "position", ref: "kasparov-topalov-1999", title: "Kasparov vs Topalov", subtitle: "Wijk aan Zee 1999", href: "/legends", fen: KT_FEN };
    assert.equal(SearchResponse.safeParse({ results: [row] }).success, true);
    assert.equal(SearchResponse.safeParse({ results: [{ ...row, href: "https://evil.example" }] }).success, false);
    assert.equal(SearchResponse.safeParse({ results: Array.from({ length: 31 }, () => row) }).success, false);
  });
});

describe("ReturnTarget (§7.2, D23)", () => {
  it("has no game or tournament kind", () => {
    assert.deepEqual([...ReturnTargetKind.options], ["legend_position", "legend", "opening", "challenge", "page"]);
    assert.equal(ReturnTarget.safeParse({ kind: "game", label: "your game", verb: "open" }).success, false);
    assert.equal(ReturnTarget.safeParse({ kind: "tournament", label: "a tournament", verb: "join" }).success, false);
    assert.deepEqual([...RETURN_TARGET_KINDS_WITH_BOARD], ["legend_position", "opening", "challenge"]);
  });

  it("accepts the legend-position answer and caps the path at 512", () => {
    const ok = ReturnTarget.safeParse({
      kind: "legend_position",
      label: "Kasparov vs Topalov",
      detail: "Wijk aan Zee 1999 · White to move after 23…Qd6",
      verb: "play",
      fen: KT_FEN,
      orientation: "white",
    });
    assert.ok(ok.success);
    assert.equal(ReturnTargetQuery.safeParse({ path: "/" + "a".repeat(511) }).success, true);
    assert.equal(ReturnTargetQuery.safeParse({ path: "/" + "a".repeat(512) }).success, false);
    assert.equal(ReturnTargetQuery.safeParse({ path: "" }).success, false);
  });
});

describe("ContactRequest (§7.2, §12.2 A3)", () => {
  const base = { name: "Martin K", email: "Martin.K@Example.com ", topic: "billing", message: "My trial did not start after paying." };

  it("normalises the email, trims fields and keeps the honeypot optional", () => {
    const r = ContactRequest.parse({ ...base, name: "  Martin K  " });
    assert.equal(r.email, "martin.k@example.com");
    assert.equal(r.name, "Martin K");
    assert.equal(r.website, undefined);
    assert.equal(ContactRequest.parse({ ...base, website: "http://spam.example" }).website, "http://spam.example");
  });

  it("refuses an empty name, a bad email, an unknown topic, a short or long message", () => {
    for (const bad of [
      { ...base, name: "   " },
      { ...base, name: "x".repeat(121) },
      { ...base, email: "not-an-email" },
      { ...base, email: `${"a".repeat(250)}@x.io` },
      { ...base, topic: "refund" },
      { ...base, message: "too short" },
      { ...base, message: "x".repeat(5001) },
      { ...base, website: "x".repeat(201) },
    ]) {
      assert.equal(ContactRequest.safeParse(bad).success, false, JSON.stringify(bad).slice(0, 80));
    }
    assert.equal(ContactRequest.safeParse({ ...base, message: "x".repeat(10) }).success, true);
  });

  it("drops NUL characters (Postgres refuses them in text and jsonb), then applies the rules", () => {
    const r = ContactRequest.parse({ ...base, name: "Mar\0tin", message: "My trial\0 did not start\0 after paying.", context: { path: "/check\0out" } });
    assert.equal(r.name, "Martin");
    assert.equal(r.message, "My trial did not start after paying.");
    assert.equal(r.context?.path, "/checkout");
    assert.equal(ContactRequest.safeParse({ ...base, name: "\0\0" }).success, false, "a name of NULs only is empty");
    assert.equal(ContactRequest.safeParse({ ...base, message: `short${"\0".repeat(20)}` }).success, false, "NULs do not count towards the minimum");
  });

  it("context: an internal path and a safe ref only", () => {
    assert.equal(ContactRequest.safeParse({ ...base, context: { path: "/pricing", ref: "RC-20418" } }).success, true);
    assert.equal(ContactRequest.safeParse({ ...base, context: { path: "https://x.example/" } }).success, false);
    assert.equal(ContactRequest.safeParse({ ...base, context: { ref: "a b" } }).success, false);
  });

  it("reference is RC- plus 20000 + id; topics map to the DB enum", () => {
    assert.equal(contactReference(418n), "RC-20418");
    assert.equal(contactReference(1), "RC-20001");
    assert.ok(ContactResponse.safeParse({ reference: contactReference(123_456n) }).success);
    assert.equal(ContactResponse.safeParse({ reference: "RC-1234" }).success, false);
    assert.deepEqual(CONTACT_TOPICS.map((t) => CONTACT_TOPIC_DB[t]), ["BILLING", "IMPORTING", "COACH", "BUG", "OTHER"]);
  });
});

describe("ConsentRequest / ConsentV1 (§7.2, §12.2 A4)", () => {
  const req = { v: 1, analytics: true, replay: false, marketing: false, method: "save", source: "banner" };

  it("anonId is exactly 16 URL-safe characters", () => {
    assert.equal(ConsentRequest.safeParse({ ...req, anonId: "aZ09_-aZ09_-aZ09" }).success, true);
    assert.equal(ConsentRequest.safeParse({ ...req, anonId: "aZ09_-aZ09_-aZ0" }).success, false);
    assert.equal(ConsentRequest.safeParse({ ...req, anonId: "aZ09_-aZ09_-aZ09x" }).success, false);
    assert.equal(ConsentRequest.safeParse({ ...req, anonId: "aZ09_-aZ09_-aZ0=" }).success, false);
    assert.equal(ConsentRequest.safeParse(req).success, true);
  });

  it("refuses another version, method or source", () => {
    assert.equal(ConsentRequest.safeParse({ ...req, v: 2 }).success, false);
    assert.equal(ConsentRequest.safeParse({ ...req, method: "dismiss" }).success, false);
    assert.equal(ConsentRequest.safeParse({ ...req, source: "footer" }).success, false);
  });

  it("ConsentV1 needs an ISO time; the response carries it or null", () => {
    const c = { v: 1, analytics: true, replay: false, marketing: false, at: "2026-11-19T10:00:00.000Z", source: "settings" };
    assert.ok(ConsentV1.safeParse(c).success);
    assert.equal(ConsentV1.safeParse({ ...c, at: "yesterday" }).success, false);
    assert.ok(ConsentResponse.safeParse({ consent: null }).success);
    assert.ok(ConsentResponse.safeParse({ consent: c }).success);
    assert.ok(JSON.stringify(c).length <= 120, "≈ 120 B per stored choice");
    assert.equal(CONSENT_VERSION, "v1");
    assert.equal(CONSENT_COOKIE, "rc_consent");
  });
});

describe("FeedbackRequest (§7.2, §12.2 A5)", () => {
  it("eventId is 32 lowercase hex; message defaults to empty; path is internal", () => {
    const eventId = "0123456789abcdef0123456789abcdef";
    assert.equal(FeedbackRequest.parse({ path: "/review/x" }).message, "");
    assert.ok(FeedbackRequest.safeParse({ eventId, message: "It broke after I clicked Retry", path: "/review/x" }).success);
    assert.equal(FeedbackRequest.safeParse({ eventId: eventId.toUpperCase(), path: "/" }).success, false);
    assert.equal(FeedbackRequest.safeParse({ eventId: "abc", path: "/" }).success, false);
    assert.equal(FeedbackRequest.safeParse({ path: "https://x.example" }).success, false);
    assert.equal(FeedbackRequest.safeParse({ path: "/", message: "x".repeat(2001) }).success, false);
  });
});

describe("SystemNoticeV1 (§7.2, §12.1 notice)", () => {
  const notice = {
    v: 1,
    id: "2026-11-20-db-move",
    mode: "scheduled",
    startsAt: "2026-11-20T13:00:00.000Z",
    endsAt: "2026-11-20T14:00:00.000Z",
    message: "We're moving games to faster servers.",
    affects: ["online"],
  };

  it("accepts the board's notice, with or without a status URL and with a UTC offset", () => {
    assert.ok(SystemNoticeV1.safeParse(notice).success);
    assert.ok(SystemNoticeV1.safeParse({ ...notice, statusUrl: "https://status.example.com" }).success);
    assert.ok(SystemNoticeV1.safeParse({ ...notice, startsAt: "2026-11-20T18:30:00+05:30", endsAt: "2026-11-20T19:30:00+05:30" }).success);
    assert.ok(NoticeResponse.safeParse({ notice: null }).success);
    const none = { min: null, latest: null, storeUrl: null };
    const ios = { min: "1.2.0", latest: "1.10.3", storeUrl: "https://apps.apple.com/app/id6480000001" };
    assert.ok(NoticeResponse.safeParse({ notice: null, clients: { ios, android: none } }).success, "the native app versions (docs/native R10)");
    assert.equal(NoticeResponse.safeParse({ notice: null, clients: { ios: { ...ios, min: "1.2" }, android: none } }).success, false);
    assert.ok(ClientUpgradeDetails.safeParse({ minVersion: "1.2.0", storeUrl: null }).success);
  });

  it("refuses bad dates, an end before the start, an empty or unknown area, long text", () => {
    for (const bad of [
      { ...notice, startsAt: "tomorrow" },
      { ...notice, endsAt: "2026-11-20" },
      { ...notice, endsAt: "2026-11-20T12:00:00.000Z" },
      { ...notice, affects: [] },
      { ...notice, affects: ["payments"] },
      { ...notice, message: "x".repeat(201) },
      { ...notice, id: "x".repeat(41) },
      { ...notice, mode: "paused" },
      { ...notice, v: 2 },
      { ...notice, statusUrl: "not a url" },
    ]) {
      assert.equal(SystemNoticeV1.safeParse(bad).success, false, JSON.stringify(bad).slice(0, 120));
    }
  });

  it("the 503 maintenance details carry retryAt and the notice", () => {
    assert.ok(MaintenanceNoticeDetails.safeParse({ retryAt: "2026-11-20T14:00:00.000Z", notice: { ...notice, mode: "active" } }).success);
    assert.equal(MaintenanceNoticeDetails.safeParse({ notice }).success, false);
  });
});
