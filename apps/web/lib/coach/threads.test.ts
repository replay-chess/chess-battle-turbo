// Thread and message mapping (phase-07 plan §6.3, §7.1): stored rows → CoachMessageView (lowercase enums, `v`-less
// JSON, ratings, ISO instants, a user's question vs the coach's sentences), the (createdAt, ref) keyset cursor and its
// validation, and paging (oldest → newest within a page, the cursor of the oldest row when more exist).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CoachMessageView, CoachThreadPage } from "@repo/contracts/http/coach";
import { encodeCursor } from "@repo/contracts/http/cursor";
import { buildAnnotations, buildFallback, buildSentences } from "@repo/db/json";
import { messageCursor, messageViewOf, pageOf, parseMessageCursor, tailSql, type MessageRow } from "./threads.server";

const REF = (n: number) => `cmsg${String(n).padStart(21, "0")}`;
const at = (n: number) => new Date(Date.UTC(2026, 10, 18, 12, 0, n));

function row(n: number, over: Partial<MessageRow> = {}): MessageRow {
  return {
    ref: REF(n),
    role: n % 2 ? "USER" : "COACH",
    kind: "CHIP",
    status: "COMPLETE",
    ply: 36,
    text: n % 2 ? "Why was 19.Qd2 a miss?" : null,
    sentences: n % 2 ? null : buildSentences([{ t: "After Bg3 nothing of Black’s defends the bishop on f5.", v: true }]),
    verified: n % 2 === 0,
    fallback: null,
    annotations: null,
    rating: null,
    createdAt: at(n),
    ...over,
  };
}

describe("messageViewOf", () => {
  it("a user question and a verified coach answer", () => {
    const q = CoachMessageView.parse(messageViewOf(row(1)));
    assert.deepEqual([q.role, q.kind, q.status, q.text, q.sentences.length, q.createdAt], ["user", "chip", "complete", "Why was 19.Qd2 a miss?", 0, "2026-11-18T12:00:01.000Z"]);
    const a = CoachMessageView.parse(messageViewOf(row(2, { rating: -1 })));
    assert.deepEqual([a.role, a.text, a.verified, a.rating], ["coach", null, true, "down"]);
    assert.deepEqual(a.sentences, [{ t: "After Bg3 nothing of Black’s defends the bishop on f5.", v: true }]);
    assert.equal(messageViewOf(row(2, { rating: 1 })).rating, "up");
  });

  it("a fallback with its engine line and annotations, without the stored `v`", () => {
    const engineLine = { fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19", moveNo: 19, sideToMove: "w" as const, san: ["Rxf5", "Bh2+", "Kh1"], uci: ["f1f5", "g3h2", "g1h1"], evalText: "+2.7" };
    const v = CoachMessageView.parse(
      messageViewOf(
        row(4, {
          status: "FALLBACK",
          sentences: null,
          verified: false,
          fallback: buildFallback({ reason: "unverified", text: "I’m not certain about this one.", engineLine }),
          annotations: buildAnnotations({ arrows: [{ from: "f1", to: "f5", tone: "pv-1" }], squares: ["f5"], line: null }),
        }),
      ),
    );
    assert.equal(v.status, "fallback");
    assert.deepEqual(v.fallback, { reason: "unverified", text: "I’m not certain about this one.", engineLine });
    assert.deepEqual(v.annotations, { arrows: [{ from: "f1", to: "f5", tone: "pv-1" }], squares: ["f5"], line: null });
  });

  it("round 11 (judge 13): retryable only for a fallback, failed or stopped answer of this prompt version with its question", async () => {
    const { PROMPT_VERSION } = await import("./prompts/system-v1");
    const coach = (over: Partial<MessageRow>) => CoachMessageView.parse(messageViewOf(row(2, { status: "FALLBACK", verified: false, promptVersion: PROMPT_VERSION, questionId: 1, ...over })));
    assert.equal(coach({}).retryable, true);
    assert.equal(coach({ status: "FAILED" }).retryable, true);
    assert.equal(coach({ status: "ABORTED" }).retryable, true);
    // An answer of an earlier build (older prompt version) is not offered again; nor one without its question.
    assert.equal(coach({ promptVersion: PROMPT_VERSION - 1 }).retryable, false);
    assert.equal(coach({ promptVersion: null }).retryable, false);
    assert.equal(coach({ questionId: null }).retryable, false);
    // A complete answer and a question have nothing to retry.
    assert.equal(coach({ status: "COMPLETE", verified: true }).retryable, false);
    assert.equal(CoachMessageView.parse(messageViewOf(row(1))).retryable, false);
  });

  it("tolerates bad stored JSON (reads as none) and a string timestamp", () => {
    const v = messageViewOf(row(2, { sentences: { v: 9 }, fallback: "nope", annotations: 3, createdAt: "2026-11-18 12:00:02.5", ply: null }));
    assert.deepEqual([v.sentences, v.fallback, v.annotations, v.ply, v.createdAt], [[], null, null, null, "2026-11-18T12:00:02.500Z"]);
  });
});

describe("cursors and pages", () => {
  it("a cursor round-trips and a malformed one is a 400 on `before`", () => {
    const c = messageCursor(row(3));
    assert.match(c, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(parseMessageCursor(c), { at: at(3), ref: REF(3) });
    assert.equal(parseMessageCursor(undefined), null);
    for (const bad of ["x", "WzEsMl0", encodeCursor(["not a date", REF(1)]), encodeCursor([at(1).toISOString(), "1; DROP"]), encodeCursor([at(1).toISOString()])]) {
      assert.throws(() => parseMessageCursor(bad), (e: { code?: string; fields?: Record<string, string> }) => e.code === "validation_failed" && !!e.fields?.before, bad);
    }
  });

  it("pageOf: newest-first rows → oldest-first items; a cursor only when more exist", () => {
    const rows = [5, 4, 3, 2, 1].map((n) => ({ threadRef: "cthread000000000000000001", ...row(n) }));
    const full = CoachThreadPage.parse(pageOf(rows, 4));
    assert.deepEqual(full.items.map((i) => i.ref), [REF(2), REF(3), REF(4), REF(5)]);
    assert.equal(full.nextCursor, messageCursor(row(2)));
    const last = pageOf(rows, 5);
    assert.equal(last.items.length, 5);
    assert.equal(last.nextCursor, null);
    assert.deepEqual(pageOf([{ threadRef: "cthread000000000000000001", ref: null }], 20), { items: [], nextCursor: null });
  });

  it("the tail statement never shows a streaming answer and keys on (createdAt, id)", () => {
    const sql = tailSql(20, { at: at(3), ref: REF(3) });
    assert.match(sql.text, /m\.status <> 'STREAMING'/);
    assert.match(sql.text, /\(m\."createdAt", m\.id\) < \(/);
    assert.match(sql.text, /ORDER BY m\."createdAt" DESC, m\.id DESC/);
    assert.equal(sql.values.at(-1), 21);
  });
});
