// Access matrix after P1 (plan §11.1), encoded against the auth of every registry entry, the legacy rows, and (once
// 1B·F4c lands lib/auth/route-classes) the page/API classes from classify(). A change to who may call what has to
// change this table on purpose.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";
import type { AuthMode, EndpointDef } from "@repo/contracts/http/endpoint";
import { HTTP_ENDPOINTS } from "@repo/contracts/http/registry";
import { INTERNAL_ROUTE_IDS } from "@/lib/auth/internal";
import { WEB } from "../helpers/route-modules";
import { LEGACY_ROUTES } from "./legacy-routes";

const byKey = new Map((HTTP_ENDPOINTS as readonly EndpointDef[]).map((e) => [`${e.method} ${e.path}`, e]));

/** §11.1 API rows that are registry entries: method + path → auth mode. */
const REGISTRY_ROWS: [string, AuthMode][] = [
  ["GET /api/openings", "public"],
  ["GET /api/health", "public"],
  ["GET /api/healthcheck", "public"],
  ["POST /api/session/clear", "optional"],
  ["GET /api/me", "user"],
  ["GET /api/socket-token", "user"],
  ["GET /api/subscription", "user"],
  ["POST /api/billing/refresh", "user"],
  ["POST /api/webhook/billing", "webhook"],
  ["POST /api/webhook/clerk", "webhook"],
  ["GET /api/cron/daily", "cron"],
  // Phase 2 (§11.1 of the P2 plan).
  ["POST /api/games", "member"],
  ["GET /api/games/{ref}", "user"],
  ["POST /api/games/{ref}/checkpoint", "user"],
  ["POST /api/games/{ref}/complete", "user"],
  ["GET /api/games/{ref}/pgn", "member"],
  // Phase 3 (§11.1 of the P3 plan): reads answer 402 from the handler (review-lapsed-read), writes are member.
  ["GET /api/review/{ref}", "user"],
  ["GET /api/review/{ref}/status", "user"],
  ["POST /api/review/{ref}/analyse", "member"],
  ["POST /api/review/{ref}/retry", "member"],
  ["PATCH /api/review/{ref}/progress", "member"],
  ["PATCH /api/review/{ref}/moments/{ply}", "member"],
  ["POST /api/review/{ref}/complete", "member"],
  ["GET /api/review/{ref}/pgn", "user"],
  ["GET /api/review/{ref}/legend", "user"],
  ["POST /api/review/{ref}/legend/compute", "member"],
  // A10 (member), A11 (user: any signed-in owner can anonymise or stop a link, even after the membership lapsed;
  // owner-scoped in the statement → 404, FIX-1), G1 (handler 402, review-lapsed-read), PR1 (member).
  ["POST /api/review/{ref}/share", "member"],
  ["PATCH /api/share/{code}", "user"],
  ["DELETE /api/share/{code}", "user"],
  ["GET /api/me/games", "user"],
  ["GET /api/practice/context", "member"],
  // Phase 4 (§7.0, §11.1 of the P4 plan): sync and retry are member (402 renders inline); everything a non-member
  // needs to link, onboard, check out and wait for activation is user; the Lichess OAuth hops are optional (the
  // handler redirects a signed-out browser to sign-in instead of answering 401).
  ["GET /api/accounts", "user"],
  ["POST /api/accounts/chesscom/lookup", "user"],
  ["POST /api/accounts/chesscom", "user"],
  ["GET /api/accounts/lichess/start", "optional"],
  ["GET /api/accounts/lichess/callback", "optional"],
  ["POST /api/accounts/lichess/exchange", "user"],
  ["POST /api/accounts/{provider}/sync", "member"],
  ["PATCH /api/accounts/{provider}", "user"],
  ["DELETE /api/accounts/{provider}", "user"],
  ["GET /api/import/status", "user"],
  ["POST /api/import/{ref}/retry", "member"],
  ["PATCH /api/me/onboarding", "user"],
  ["POST /api/checkout", "user"],
  ["GET /api/billing/activation", "user"],
  // Phase 5 (§7, §11 of the P5 plan): every train, home and report route is member (402 subscription_required for a
  // non-member, 404 for another member's session or card ref).
  ["GET /api/train/today", "member"],
  ["GET /api/train/bank", "member"],
  ["GET /api/train/themes", "member"],
  ["POST /api/train/sessions", "member"],
  ["GET /api/train/sessions/{ref}", "member"],
  ["POST /api/train/sessions/{ref}/extend", "member"],
  ["POST /api/train/sessions/{ref}/end", "member"],
  ["POST /api/train/attempts", "member"],
  ["POST /api/train/cards/{ref}/skip", "member"],
  ["DELETE /api/train/cards/{ref}", "member"],
  ["PATCH /api/train/prefs", "member"],
  ["GET /api/home", "member"],
  ["GET /api/me/badges", "member"],
  // The member rule applies to positions and puzzles only (docs/native 11 B6); the handler answers its 402.
  ["POST /api/reports", "user"],
  // Phase 6 (§7.1, §11 of the P6 plan): the weakness profile routes are member (402 subscription_required with
  // details.reason for a non-member; 404 while the `weakness` flag is off).
  ["GET /api/train/weakness", "member"],
  ["POST /api/train/weakness/recompute", "member"],
  ["POST /api/train/weakness/seen", "member"],
  // Phase 7 (§7.2, §11.1 of the P7 plan): every coach route is member (402 for a non-member or a lapsed member, 404
  // for another member's thread, message or game), except Stop: stopping your own stream is always allowed (owner).
  ["GET /api/coach/context", "member"],
  ["GET /api/coach/threads/{ref}/messages", "member"],
  ["POST /api/coach/messages", "member"],
  ["POST /api/coach/messages/{ref}/retry", "member"],
  ["GET /api/coach/messages/{ref}", "member"],
  ["POST /api/coach/hint", "member"],
  ["POST /api/coach/messages/{ref}/feedback", "member"],
  ["GET /api/coach/suggestions", "member"],
  ["POST /api/coach/messages/{ref}/stop", "owner"],
  // Phase 8 (§7, §11 of the P8 plan): the catalogue reads are public and cookie-free (CAT-1…6); ADM-5/ADM-6 are admin;
  // INT-R is internal (x-internal-token, INTERNAL_ROUTE_IDS); every LRN-* route is member.
  ["GET /api/legends", "public"],
  ["GET /api/openings/{slug}", "public"],
  ["GET /api/openings/index", "public"],
  ["GET /api/legacy/pickers", "public"],
  ["GET /api/positions", "public"],
  ["GET /api/positions/{slug}", "public"],
  ["POST /api/admin/positions/{slug}/verify", "admin"],
  ["GET /api/admin/legends", "admin"],
  ["POST /api/internal/revalidate", "internal"],
  ["GET /api/learn/progress", "member"],
  ["POST /api/learn/lessons/{slug}/progress", "member"],
  ["POST /api/learn/openings/{slug}/drill", "member"],
  // Phase 9 (§11.1 of the P9 plan): create and accept need membership; decline needs a session only; cancel and revoke
  // are any signed-in owner (even lapsed; owner-scoped in the statement → 403); the two link reads are public (never
  // read a session, CDN-cached); synced preferences are user.
  ["POST /api/challenges", "member"],
  ["GET /api/challenges/{code}", "public"],
  ["POST /api/challenges/{code}/accept", "member"],
  ["POST /api/challenges/{code}/decline", "user"],
  ["DELETE /api/challenges/{code}", "user"],
  ["POST /api/shared-positions", "member"],
  ["GET /api/shared-positions/{code}", "public"],
  ["DELETE /api/shared-positions/{code}", "user"],
  ["GET /api/me/preferences", "user"],
  ["PATCH /api/me/preferences", "user"],
  // Phase 10 (§11.1 of the P10 plan, D1, D14): the player reads PLY-1…6 are public and read no session (same body for
  // everyone); the per-viewer bits, own reads, blocks, push, export, deletion and every billing read and action are any
  // signed-in user (even lapsed); the bulk game actions need membership; push-subscription id and invoice are
  // owner-scoped (404 on mismatch); the unsubscribe and push-click endpoints verify a signed token; INT-P1…P3 internal.
  ["GET /api/players/{username}", "public"],
  ["GET /api/players/{username}/rating-history", "public"],
  ["GET /api/players/{username}/games", "public"],
  ["GET /api/players/{username}/stats", "public"],
  ["GET /api/players/{username}/milestones", "public"],
  ["GET /api/players/search", "public"],
  ["GET /api/players/{username}/me", "user"],
  ["GET /api/me/players/search", "user"],
  ["GET /api/me/rating-history", "user"],
  ["GET /api/me/stats", "user"],
  ["GET /api/me/milestones", "user"],
  ["GET /api/me/profile", "user"],
  ["PATCH /api/me/profile", "user"],
  ["POST /api/me/avatar/upload-url", "user"],
  ["GET /api/usernames/availability", "user"],
  ["PATCH /api/me/username", "user"],
  ["GET /api/me/push-subscriptions", "user"],
  ["POST /api/me/push-subscriptions", "user"],
  ["DELETE /api/me/push-subscriptions/{id}", "owner"],
  ["POST /api/me/push-subscriptions/{id}/test", "owner"],
  ["POST /api/email/unsubscribe", "public"],
  ["POST /api/push/clicked", "public"],
  ["POST /api/me/blocks", "user"],
  ["DELETE /api/me/blocks/{username}", "user"],
  ["POST /api/me/games/review-batch", "member"],
  ["GET /api/me/games/export.pgn", "member"],
  ["POST /api/me/export", "user"],
  ["GET /api/me/export", "user"],
  ["GET /api/me/export/download", "user"],
  ["GET /api/me/deletion-preview", "user"],
  ["DELETE /api/me", "user"],
  ["GET /api/billing/membership", "user"],
  ["GET /api/billing/details", "user"],
  ["GET /api/billing/invoices/{paymentId}", "owner"],
  ["POST /api/billing/portal", "user"],
  ["POST /api/subscription/change-plan", "user"],
  ["POST /api/subscription/change-plan/preview", "user"],
  ["DELETE /api/subscription/change-plan", "user"],
  ["POST /api/subscription/cancel", "user"],
  ["POST /api/subscription/resume", "user"],
  ["POST /api/subscription/pause", "user"],
  ["POST /api/subscription/payment-method", "user"],
  ["GET /api/customer-portal", "user"],
  ["GET /api/profile/{referenceId}", "public"],
  ["POST /api/internal/account-purge/{deletionId}/{step}", "internal"],
  ["POST /api/internal/billing/pause-edge", "internal"],
  ["POST /api/internal/billing/customer-sync", "internal"],
  // Phase 12 (§11.1 of the P12 plan, D12-9): every tournament read is public (lists, snapshot, participants, standings,
  // results, invite preview: the same bytes for everyone, CDN-cached); joining needs membership (402 with the P1
  // reason); leaving, my state, my results and my tournaments need a session; Start / End are any signed-in user and the
  // handler answers 403 `not_host` unless host or admin (DB role); every admin route is admin (DB role); the socket's
  // calls are internal (kid `ws`).
  ["GET /api/tournaments", "public"],
  ["GET /api/tournaments/{slug}", "public"],
  ["GET /api/tournaments/{slug}/participants", "public"],
  ["POST /api/tournaments/{slug}/participants", "member"],
  ["DELETE /api/tournaments/{slug}/participants/me", "user"],
  ["GET /api/tournaments/{slug}/standings", "public"],
  ["GET /api/tournaments/{slug}/me", "user"],
  ["POST /api/tournaments/{slug}/start", "user"],
  ["POST /api/tournaments/{slug}/end", "user"],
  ["GET /api/tournaments/{slug}/results", "public"],
  ["GET /api/tournaments/{slug}/results/me", "user"],
  ["GET /api/tournament-invites/{code}", "public"],
  ["GET /api/me/tournaments", "user"],
  ["GET /api/internal/tournaments/schedule", "internal"],
  ["POST /api/internal/tournaments/{slug}/pairings", "internal"],
  ["POST /api/internal/tournaments/{slug}/start", "internal"],
  ["POST /api/internal/tournaments/{slug}/finalize", "internal"],
  ["GET /api/admin/metrics", "admin"],
  ["GET /api/admin/health", "admin"],
  ["GET /api/admin/activity", "admin"],
  ["GET /api/admin/positions", "admin"],
  ["POST /api/admin/positions", "admin"],
  ["PATCH /api/admin/positions/{slug}", "admin"],
  ["DELETE /api/admin/positions/{slug}", "admin"],
  ["POST /api/admin/legends", "admin"],
  ["PATCH /api/admin/legends/{ref}", "admin"],
  ["POST /api/admin/uploads", "admin"],
  ["GET /api/admin/tournaments", "admin"],
  ["POST /api/admin/tournaments", "admin"],
  ["GET /api/admin/tournaments/{slug}", "admin"],
  ["PATCH /api/admin/tournaments/{slug}", "admin"],
  ["POST /api/admin/tournaments/{slug}/cancel", "admin"],
  ["POST /api/admin/tournaments/{slug}/duplicate", "admin"],
  ["GET /api/admin/reports", "admin"],
  ["POST /api/admin/reports/{ref}/resolve", "admin"],
  ["POST /api/admin/users/{ref}/suspend", "admin"],
  ["POST /api/admin/users/{ref}/rename", "admin"],
  ["POST /api/admin/users/{ref}/clear-profile", "admin"],
  ["POST /api/admin/shares/{code}/take-down", "admin"],
  // The native apps' reads (docs/native/analysis 01, 08-11): what an RSC page read with the same gate, as data.
  ["GET /api/catalog/legends/{slug}", "public"],
  ["GET /api/catalog/lessons", "public"],
  ["GET /api/help", "public"],
  ["GET /api/content/legal/{id}", "public"],
  ["GET /api/share/{code}", "public"],
  ["GET /api/learn/lessons/{slug}", "member"],
  ["GET /api/play/hub", "member"],
  ["GET /api/play/legend/{slug}/resume", "member"],
  ["GET /api/train/prefs", "member"],
  ["GET /api/accounts/{provider}/preview", "user"],
  ["GET /api/me/profile/overview", "user"],
  ["GET /api/review/{ref}/complete", "user"],
];

/** §11.1 rows still served by legacy handlers: file + method → signed out / signed in non-admin. */
const LEGACY_ROWS: [string, string, number, number | undefined][] = [
  // Admin content APIs (A10, A11): 401 / 403.
  ["app/api/legends/create/route.ts", "POST", 401, 403],
  ["app/api/legends/[id]/route.ts", "PUT", 401, 403],
  ["app/api/legends/[id]/route.ts", "DELETE", 401, 403],
  ["app/api/chess-positions/create/route.ts", "POST", 401, 403],
  ["app/api/chess-positions/[id]/route.ts", "PUT", 401, 403],
  ["app/api/chess-positions/[id]/route.ts", "DELETE", 401, 403],
  ["app/api/chess-positions/[id]/route.ts", "GET", 401, 403],
  ["app/api/chess-positions/route.ts", "GET", 401, 403],
  // Socket-only routes (A12): 401 signed out, 403 signed in, 200 with the internal token.
  ["app/api/chess/move/route.ts", "POST", 401, 403],
  ["app/api/chess/game-over/route.ts", "POST", 401, 403],
  ["app/api/chess/game-state/route.ts", "POST", 401, 403],
];

describe("access matrix (plan §11.1)", () => {
  it("registry rows have the auth the matrix says", () => {
    for (const [key, auth] of REGISTRY_ROWS) {
      const entry = byKey.get(key);
      assert.ok(entry, `${key} is missing from the registry`);
      assert.equal(entry.auth, auth, key);
    }
  });

  it("no registry entry is admin, member or internal except where the matrix says", () => {
    const listed = new Map(REGISTRY_ROWS);
    for (const e of HTTP_ENDPOINTS as readonly EndpointDef[]) {
      if (!["admin", "member", "internal", "owner"].includes(e.auth)) continue;
      assert.equal(listed.get(`${e.method} ${e.path}`), e.auth, `${e.id} is ${e.auth}; add it to the matrix`);
    }
  });

  it("legacy rows match the matrix", () => {
    for (const [file, method, anonymous, signedIn] of LEGACY_ROWS) {
      const row = LEGACY_ROUTES.find((r) => r.file === file && r.method === method);
      assert.ok(row, `${method} ${file} has no legacy row (moved to route()? then move it to REGISTRY_ROWS)`);
      assert.equal(row.anonymous, anonymous, `${method} ${file} anonymous`);
      if (signedIn !== undefined) assert.equal(row.signedInNonAdmin, signedIn, `${method} ${file} signed in`);
    }
  });

  it("the removed /api/user/[referenceId] route stays removed (H3)", () => {
    assert.equal(existsSync(path.join(WEB, "app/api/user/[referenceId]/route.ts")), false);
  });

  it("the removed /api/user/email/[email] route stays removed (A15, 1B·F4d)", () => {
    assert.equal(existsSync(path.join(WEB, "app/api/user/email/[email]/route.ts")), false);
  });

  it("the internal token is honoured only on the socket routes, the game read and P8's catalogue revalidation", () => {
    assert.deepEqual([...INTERNAL_ROUTE_IDS].sort(), [
      "chess.game-by-ref", "chess.game-over", "chess.game-state", "chess.move", "learn.revalidate",
    ]);
  });

  it("page and API classes from classify() (1B·F4c)", async (t) => {
    const modPath = path.join(WEB, "lib/auth/route-classes/index.ts");
    if (!existsSync(modPath)) {
      t.skip("lib/auth/route-classes arrives with 1B·F4c");
      return;
    }
    const mod = (await import(pathToFileURL(modPath).href)) as { classify?: (p: string) => unknown };
    assert.equal(typeof mod.classify, "function");
    const classOf = (p: string) => {
      const c = mod.classify!(p);
      return typeof c === "string" ? c : (c as { kind?: string; class?: string }).kind ?? (c as { class?: string }).class;
    };
    const rows: [string, string][] = [
      ["/", "public"],
      ["/pricing", "public"],
      ["/play", "member"],
      ["/game/x", "member"],
      // P12 (lib/auth/route-classes/p12.ts, D12-9): public at the edge while tournaments-v3 may be on (no override here),
      // and the flag-off pages keep their own member gate (interface check D-A); p12.test.ts proves the off classes.
      ["/tournaments", "public"],
      ["/join-tournament/x", "public"],
      ["/t/x", "public"],
      ["/onboarding", "signed_in"],
      ["/admin", "signed_in"],
      ["/admin/positions", "signed_in"],
      ["/api/openings", "api_no_clerk"],
      ["/api/tournaments", "api_no_clerk"],
      ["/api/tournaments/x/participants", "api"],
      ["/api/webhook/billing", "api_no_clerk"],
      ["/wp-login.php", "scanner"],
      ["/x/.env", "scanner"],
    ];
    for (const [p, expected] of rows) assert.equal(classOf(p), expected, p);
  });
});
