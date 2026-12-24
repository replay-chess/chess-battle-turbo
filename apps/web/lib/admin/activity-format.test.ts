// Phase-12 plan §12.1 `WEB/lib/admin/activity-format.test.ts`: each action → message and href, the unknown-action
// fallback, the 160-character cap, and a property test that no output contains "@" (no email ever reaches the feed).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ADMIN_ACTIVITY_KINDS, ActivityRow } from "@repo/contracts/http/admin";
import { ACTIVITY_MESSAGE_MAX, formatActivity, type ActivitySource, type AuditCategoryDb } from "./activity-format";

const AT = new Date("2026-11-02T12:41:00.000Z");
const REF = "cm3k2v9x0000a1b2c3d4e5f6g";
const row = (over: Partial<ActivitySource>): ActivitySource => ({
  at: AT,
  category: "SYSTEM",
  action: "x",
  targetType: null,
  targetId: null,
  meta: {},
  ...over,
});

describe("formatActivity (§4.10 activity rows)", () => {
  const cases: [Partial<ActivitySource>, { kind: string; message: string; href: string | null }][] = [
    [
      { category: "TOURNAMENT", action: "tournament.started", targetType: "tournament", targetId: "friday-opera-arena-k3m", meta: { slug: "friday-opera-arena-k3m", name: "Friday Opera Arena", players: 24 } },
      { kind: "tournament", message: "Friday Opera Arena started · 24 players", href: "/t/friday-opera-arena-k3m" },
    ],
    [
      { category: "TOURNAMENT", action: "tournament.created", meta: { slug: "sunday-cup-a1b", name: "Sunday Cup" } },
      { kind: "tournament", message: "Sunday Cup created", href: "/t/sunday-cup-a1b" },
    ],
    [
      { category: "TOURNAMENT", action: "tournament.finalized", meta: { slug: "x-1", name: "X", players: 1 } },
      { kind: "tournament", message: "X finished · 1 player", href: "/t/x-1" },
    ],
    [
      { category: "BILLING", action: "billing.payment_failed", actorUsername: "knightowl_88" },
      { kind: "billing", message: "Payment failed for knightowl_88 · retrying", href: null },
    ],
    [
      { category: "BILLING", action: "billing.payment_failed", actorUsername: null },
      { kind: "billing", message: "Payment failed for a member · retrying", href: null },
    ],
    [
      { category: "CONTENT", action: "admin.position_updated", targetType: "chess_position", targetId: REF, meta: { title: "Topalov vs Shirov, move 47", fields: ["status"], status: "published" } },
      { kind: "positions", message: "“Topalov vs Shirov, move 47” published", href: `/admin/positions?selected=${REF}` },
    ],
    [
      { category: "CONTENT", action: "admin.position_updated", targetId: REF, meta: { title: "Byrne vs Fischer", fields: ["fen", "blurb"] } },
      { kind: "positions", message: "“Byrne vs Fischer” FEN and blurb edited", href: `/admin/positions?selected=${REF}` },
    ],
    [
      { category: "CONTENT", action: "admin.position_created", targetId: REF, meta: { title: null, fields: [] } },
      { kind: "positions", message: "A position created as a draft", href: `/admin/positions?selected=${REF}` },
    ],
    [
      { category: "CONTENT", action: "admin.position_archived", targetId: REF, meta: { title: "Opera Game" } },
      { kind: "positions", message: "“Opera Game” archived", href: `/admin/positions?selected=${REF}` },
    ],
    [
      { category: "CONTENT", action: "admin.legend_updated", targetType: "legend", targetId: REF, meta: { name: "Mikhail Tal", fields: ["bio"] } },
      { kind: "legends", message: "Mikhail Tal bio edited", href: `/admin/legends?selected=${REF}` },
    ],
    [
      { category: "CONTENT", action: "admin.legend_portrait_replaced", targetId: REF, meta: { name: "Mikhail Tal", fields: ["profilePhotoUrl"], licence: "public_domain" } },
      { kind: "legends", message: "Mikhail Tal portrait replaced", href: `/admin/legends?selected=${REF}` },
    ],
    [
      { category: "CONTENT", action: "admin.legend_created", targetId: REF, meta: { name: "Vera Menchik" } },
      { kind: "legends", message: "Vera Menchik added", href: `/admin/legends?selected=${REF}` },
    ],
    [
      { category: "ACCOUNT", action: "account.created", meta: { signupSource: "/legends/positions/kasparov-topalov-1999" } },
      { kind: "users", message: "New sign-up from /legends/positions/kasparov-topalov-1999", href: null },
    ],
    [{ category: "ACCOUNT", action: "account.created", meta: {} }, { kind: "users", message: "New sign-up", href: null }],
    // verify-1 UI finding 14: never a /try source; the wire's lowercase target and an old uppercase one read the same;
    // a backfill's run row reads as words.
    [{ category: "ACCOUNT", action: "account.created", meta: { signupSource: "/try/kasparov-topalov" } }, { kind: "users", message: "New sign-up", href: null }],
    [
      { category: "MODERATION", action: "moderation.report_resolved", meta: { action: "dismiss", targetType: "POSITION" } },
      { kind: "moderation", message: "Report on a position dismissed", href: "/admin/reports" },
    ],
    [
      { category: "MODERATION", action: "moderation.profile_cleared", targetUsername: "quiet_rook", meta: { fields: "bio" } },
      { kind: "moderation", message: "Profile details of quiet_rook were cleared", href: null },
    ],
    [
      { category: "MODERATION", action: "moderation.share_taken_down", meta: {} },
      { kind: "moderation", message: "A shared position was taken down", href: null },
    ],
    [
      { category: "MODERATION", action: "moderation.user_renamed", targetUsername: "quiet_rook", meta: {} },
      { kind: "moderation", message: "A member was renamed to quiet_rook", href: null },
    ],
    [
      { category: "SYSTEM", action: "backfill.usernames", meta: { candidates: 12, changed: 12 } },
      { kind: "system", message: "Backfill usernames applied · 12 changed", href: null },
    ],
    [
      { category: "MODERATION", action: "moderation.report_resolved", meta: { action: "dismiss", targetType: "coach_message" } },
      { kind: "moderation", message: "Report on a coach message dismissed", href: "/admin/reports" },
    ],
    [
      { category: "MODERATION", action: "moderation.user_suspended", targetUsername: "spammer_1", meta: { suspended: true } },
      { kind: "moderation", message: "spammer_1 suspended", href: null },
    ],
    [
      { category: "MODERATION", action: "moderation.user_suspended", targetUsername: null, meta: { suspended: false } },
      { kind: "moderation", message: "A member unsuspended", href: null },
    ],
    [
      { category: "SYSTEM", action: "system.queue", meta: { message: "Analysis queue back to normal (median 8 s)" } },
      { kind: "system", message: "Analysis queue back to normal (median 8 s)", href: null },
    ],
    // P13 adapter AD-1: the launch and backup rows (the feed draws the time and the kind itself).
    [
      { category: "SYSTEM", action: "launch.data_migrated", meta: { users: 104, games: 378, openings: 3641 } },
      { kind: "system", message: "Production data migrated · 104 users · 378 games · 3,641 openings", href: null },
    ],
    [{ category: "SYSTEM", action: "launch.opened" }, { kind: "system", message: "New app opened to everyone", href: null }],
    [
      { category: "SYSTEM", action: "backup.completed", meta: { plainBytes: 18_200_000, durationMs: 41_200, manual: false } },
      { kind: "system", message: "Nightly backup OK · 18.2 MB · 41 s", href: null },
    ],
    [
      { category: "SYSTEM", action: "backup.failed", meta: { attempt: 2, retriesLeft: 2 } },
      { kind: "system", message: "Nightly backup failed · retry 2 of 3", href: null },
    ],
    [
      { category: "SYSTEM", action: "backup.restore_drill", meta: { ok: true, tables: 52 } },
      { kind: "system", message: "Restore drill passed · 52 tables match", href: null },
    ],
    // Unknown actions: "{Category} · {action}".
    [{ category: "ACCOUNT", action: "account.linked" }, { kind: "users", message: "Account · account.linked", href: null }],
    [{ category: "BILLING", action: "billing.something_new" }, { kind: "billing", message: "Billing · billing.something_new", href: null }],
  ];

  for (const [input, expected] of cases) {
    it(`${input.action} → ${expected.message}`, () => {
      const out = formatActivity(row(input));
      assert.deepEqual(out, { at: AT.toISOString(), ...expected });
      assert.ok(ActivityRow.safeParse(out).success, "matches the wire schema");
    });
  }

  it("an email in meta or a username never reaches the message", () => {
    assert.equal(
      formatActivity(row({ category: "BILLING", action: "billing.payment_failed", actorUsername: "a@b.co" })).message,
      "Payment failed for a member · retrying",
    );
    assert.equal(formatActivity(row({ category: "ACCOUNT", action: "account.created", meta: { signupSource: "x@y.z" } })).message, "New sign-up");
  });

  it("caps the message at 160 characters", () => {
    const out = formatActivity(row({ category: "SYSTEM", action: "system.note", meta: { message: "x".repeat(400) } }));
    assert.ok(out.message.length <= ACTIVITY_MESSAGE_MAX);
    const long = formatActivity(row({ category: "TOURNAMENT", action: "tournament.started", meta: { name: "N".repeat(300), players: 3 } }));
    assert.ok(long.message.length <= ACTIVITY_MESSAGE_MAX);
  });

  it("property: no output contains '@', every output matches the wire schema (2,000 random rows)", () => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const cats: AuditCategoryDb[] = ["TOURNAMENT", "BILLING", "CONTENT", "ACCOUNT", "MODERATION", "SYSTEM"];
    const actions = [
      "tournament.started",
      "tournament.cancelled",
      "billing.payment_failed",
      "billing.refund",
      "admin.position_updated",
      "admin.legend_updated",
      "account.created",
      "account.username_changed",
      "moderation.user_suspended",
      "moderation.report_resolved",
      "system.note",
      "whatever.unknown",
    ];
    const strings = ["vera@example.com", "@", "a@b", "Tal", "knightowl_88", "x".repeat(200), "", "  @@ ", "/try/x@y"];
    for (let i = 0; i < 2000; i++) {
      const s = () => pick(strings);
      const out = formatActivity(
        row({
          category: pick(cats),
          action: pick(actions),
          targetType: pick([null, "legend", "user", "tournament"]),
          targetId: pick([null, REF, "a@b.c", "slug-1"]),
          meta: { name: s(), title: s(), slug: s(), signupSource: s(), message: s(), targetType: s(), players: pick([1, "7", -1, "x"]), fields: [s(), "bio"] },
          actorUsername: pick([null, s()]),
          targetUsername: pick([null, s()]),
        }),
      );
      assert.ok(!out.message.includes("@"), out.message);
      assert.ok(!(out.href ?? "").includes("@"), String(out.href));
      assert.ok(ActivityRow.safeParse(out).success, JSON.stringify(out));
      assert.ok((ADMIN_ACTIVITY_KINDS as readonly string[]).includes(out.kind));
    }
  });
});
