// API contract tests (plan §12.2, API §2.14). Imports HTTP_ENDPOINTS and every route() handler under app/api, then
// runs the matrix with the injected auth seam (lib/api/context.ts):
//   signed out → 401 (user/member/owner/admin) · non-member → 402 + details.reason · non-admin → 403 ·
//   malformed JSON → 400 invalid_json, oversize → 413 (endpoints with a body) · 429 Retry-After = retryAfterSec ·
//   response parses with spec.response (ROUTE_VALIDATE_RESPONSES=1) · every error body parses with ErrorEnvelope ·
//   every route() spec equals its registry entry · every GET is called once in strict mode (GET purity is enforced by
//   the wrapper; the DB-backed check is test/integration/query-budget.int.test.ts).
// Registry entries whose route file is not route() yet (legacy subscription.get; cron.daily until it moves) are
// reported as skipped here and covered by the authz walker.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Webhook } from "standardwebhooks";
import { SUBSCRIPTION_REASONS } from "@repo/contracts/http/codes";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { type EndpointDef, rateLimitsOf } from "@repo/contracts/http/endpoint";
import { HTTP_ENDPOINTS } from "@repo/contracts/http/registry";
import type { RouteHandler } from "@/lib/api/route";
import { route } from "@/lib/api/route";
import { p11SwitchOf } from "@/lib/p11/api-gate";
import { createMemoryProvider } from "@/lib/billing/providers/memory";
import { appleNotification, appleTx, TEST_BUNDLE } from "@/lib/billing/stores/testing/apple";
import { fakeGoogle, PLAY_PRODUCTS, PUSH_ACCOUNT, TEST_PACKAGE } from "@/lib/billing/stores/testing/google";
import { testChain } from "@/lib/billing/stores/testing/x509";
import { WORKER_SIGNED_ROUTE_IDS } from "@/lib/auth/internal-worker";
import { SOCKET_SIGNED_ROUTE_IDS } from "@/lib/auth/internal-socket";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { FIXED_NOW, installTestDeps, jsonOf, noParams, request, viewerFixture } from "../helpers/route-harness";
import { listRouteFiles, loadRouteHandlers, toRegistryPath } from "../helpers/route-modules";

// The route modules import lib/prisma; give them a fake client (lib/prisma reuses globalThis.prismaRc outside
// production) so nothing here opens a database connection.
const OPENINGS = [
  { referenceId: "caaaaaaaaaaaaaaaaaaaaaaaa", eco: "A00", name: "Amar Opening" },
  { referenceId: "cbbbbbbbbbbbbbbbbbbbbbbbb", eco: "C50", name: "Italian Game" },
];
(globalThis as { prismaRc?: unknown }).prismaRc = {
  opening: { findMany: async () => OPENINGS },
  user: { findUnique: async () => null },
  $queryRaw: async () => [{ "?column?": 1 }],
  // One row for every raw statement: a rate-limit bucket, and a webhook claim this delivery owns (lib/webhooks/record.ts
  // reads `claimed`; a row without it is another attempt in flight, answered 503).
  $queryRawUnsafe: async () => [{ count: 1, resetAt: new Date(Date.now() + 60_000), claimed: true, status: null }],
  $executeRawUnsafe: async () => 1,
};
// P10: a key ring (the socket's internal token compares the whole string, as before) that also holds the worker's `wk`
// key, so the worker-signed P10 internal routes (lib/auth/internal-worker.ts) pass their header stage here.
// P12: and the socket's `ws` key, for the socket-signed INT-9/10/11 routes (lib/auth/internal-socket.ts).
process.env.INTERNAL_API_SECRET ||= `web:${randomBytes(32).toString("base64")},wk:${randomBytes(32).toString("base64")},ws:${randomBytes(32).toString("base64")}`;
// P7: the coach routes' flag gate (route() `gate`, P7-R36) answers 404 before the body and the limiter; the walk opens
// it (the test-hook flag override) so their 400 / 413 / 429 stages are checked like every other route's.
process.env.NEXT_PUBLIC_APP_ENV ||= "test";
process.env.ALLOW_TEST_HOOKS = "1";
// P10: the account-v3 gate of the P10 routes is opened the same way.
// P12: the tournaments-v3 / admin-v3 gates of the P12 routes (where a route has one) are opened the same way.
process.env.FLAGS_OVERRIDE = "coach:on,account-v3:on,tournaments-v3:on,admin-v3:on";
// The billing provider (POST /api/billing/refresh 1B·F4a, the billing webhook): the in-memory adapter, reachable, with
// no customers or subscriptions; it also verifies the billing webhook deliveries it signs.
// The registry starts with `import "server-only"`: loaded once the route-modules helper has stubbed it.
const { setBillingProviderForTests } = await import("@/lib/billing/providers");
const billing = createMemoryProvider({ now: new Date(FIXED_NOW) });
setBillingProviderForTests(billing);

// Webhook signing secrets for this process only (1B·F4b): the happy path signs an event the handlers ignore.
const WEBHOOK_SECRET = `whsec_${randomBytes(32).toString("base64")}`;
process.env.CLERK_WEBHOOK_SIGNING_SECRET = WEBHOOK_SECRET;

/**
 * A signed body + headers for a webhook entry: the billing provider's Standard Webhooks delivery (stamped at the route
 * clock) or Svix header names (Clerk).
 */
function signedWebhook(def: EndpointDef): { headers: Record<string, string>; body: string } {
  const id = `msg_contract_${randomBytes(4).toString("hex")}`;
  if (def.id === "webhook.billing") {
    billing.clock.now = new Date(FIXED_NOW);
    const signed = billing.sign("contract.ignored", { kind: "ignored", reason: "contract" }, { id });
    const headers: Record<string, string> = { "content-type": "application/json" };
    signed.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return { body: signed.body, headers };
  }
  const at = new Date();
  const body = JSON.stringify({ type: "contract.ignored", timestamp: at.toISOString(), data: { id: "x" } });
  const signature = new Webhook(WEBHOOK_SECRET).sign(id, at, body);
  const prefix = def.id === "webhook.clerk" ? "svix" : "webhook";
  return {
    body,
    headers: {
      "content-type": "application/json",
      [`${prefix}-id`]: id,
      [`${prefix}-timestamp`]: String(Math.floor(at.getTime() / 1000)),
      [`${prefix}-signature`]: signature,
    },
  };
}

/**
 * The stores' notifications carry their proof inside (Apple) or as Google's OIDC token, and "no secret" is the switch
 * that is off. `forged`: a complete delivery signed by a certificate chain or a token that is not the store's.
 */
function storeWebhook(id: string): { on: Record<string, string>; forged: { headers: Record<string, string>; body: string }[] } | null {
  const json = { "content-type": "application/json" };
  if (id === "webhook.appStore") {
    return {
      on: { BILLING_STORE_PURCHASES: "on", APP_STORE_BUNDLE_ID: TEST_BUNDLE, APP_STORE_PRODUCT_ID_MONTHLY: "coaching.monthly" },
      forged: [{ headers: json, body: JSON.stringify(appleNotification(testChain(), "SUBSCRIBED", appleTx())) }],
    };
  }
  if (id === "webhook.googlePlay") {
    const google = fakeGoogle(() => new Date(FIXED_NOW));
    const push = google.push({ testNotification: { version: "1.0" } });
    const unsigned = push.authorization.split(".").slice(0, 2).join(".");
    return {
      on: {
        BILLING_STORE_PURCHASES: "on",
        GOOGLE_PLAY_PACKAGE_NAME: TEST_PACKAGE,
        GOOGLE_PLAY_PRODUCT_ID_MONTHLY: PLAY_PRODUCTS.monthly,
        GOOGLE_PLAY_SERVICE_ACCOUNT: google.serviceAccountJson,
        GOOGLE_PLAY_PUBSUB_AUDIENCE: "https://another.invalid/api/webhook/google-play",
        GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT: PUSH_ACCOUNT,
        ACCOUNT_DATA_KEYS: `t:${randomBytes(32).toString("base64")}`,
      },
      forged: [
        { headers: json, body: push.body },
        { headers: { ...json, authorization: push.authorization }, body: push.body },
        { headers: { ...json, authorization: `${unsigned}.` }, body: push.body },
      ],
    };
  }
  return null;
}

const ENV = { ROUTE_VALIDATE_RESPONSES: "1", CRON_SECRET: "contract-cron-secret", INTERNAL_API_SECRET: process.env.INTERNAL_API_SECRET };

/**
 * Endpoints whose happy path needs database rows: their success status and body contract are asserted in the named
 * file (an in-memory client per SQL statement). Every other matrix row here (401/402/400/413/429) still runs for them.
 */
const HAPPY_PATH_ELSEWHERE: Record<string, string> = {
  // The native apps' read endpoints (docs/native/analysis 01, 08-11): real SQL on Docker Postgres, beside their area.
  "catalog.legends.get": "test/api/learn/catalog.contract.int.test.ts",
  "catalog.lessons.list": "test/api/learn/catalog.contract.int.test.ts",
  "learn.lessons.get": "test/api/learn/lessons.contract.int.test.ts",
  "play.hub": "test/api/play-hub.contract.int.test.ts",
  "play.legend.resume": "test/api/play-hub.contract.int.test.ts",
  "review.completeView": "test/api/review.contract.int.test.ts",
  "share.get": "test/api/share.contract.int.test.ts",
  "accounts.preview": "test/api/accounts.contract.int.test.ts",
  "me.profile.overview": "test/api/me-profile.int.test.ts",
  "train.prefs.get": "test/api/train/cards.contract.int.test.ts",
  "games.create": "test/api/games-routes.test.ts",
  "games.detail": "test/api/games-routes.test.ts",
  "games.checkpoint": "test/api/games-routes.test.ts",
  "games.complete": "test/api/games-routes.test.ts",
  "games.pgn": "test/api/games-routes.test.ts",
  // P3 review (phase-03 plan §12.2): real SQL on Docker Postgres.
  "review.get": "test/api/review.contract.int.test.ts",
  "review.status": "test/api/review.contract.int.test.ts",
  "review.analyse": "test/api/review.contract.int.test.ts",
  "review.retry": "test/api/review.contract.int.test.ts",
  "review.progress": "test/api/review.contract.int.test.ts",
  "review.moment": "test/api/review.contract.int.test.ts",
  "review.complete": "test/api/review.contract.int.test.ts",
  "review.pgn": "test/api/review.contract.int.test.ts",
  "review.legend": "test/api/review.contract.int.test.ts",
  "review.legend.compute": "test/api/review.contract.int.test.ts",
  "share.create": "test/api/share.contract.int.test.ts",
  "share.update": "test/api/share.contract.int.test.ts",
  "share.revoke": "test/api/share.contract.int.test.ts",
  "me.games": "test/api/archive.contract.int.test.ts",
  "practice.context": "test/api/archive.contract.int.test.ts",
  // P4 billing (phase-04 plan §12.3): the checkout needs a body + Idempotency-Key, the provider and the users row.
  "billing.checkout": "test/api/billing.contract.int.test.ts",
  // Store purchases (docs/runbooks/store-billing.md): off by default (503); on, with generated certificates, on Postgres.
  "billing.iap.apple": "test/api/store-billing.int.test.ts",
  "billing.iap.google": "test/api/store-billing.int.test.ts",
  "webhook.appStore": "test/api/store-billing.int.test.ts",
  "webhook.googlePlay": "test/api/store-billing.int.test.ts",
  // P4 accounts and import (phase-04 plan §12.3): real SQL on Docker Postgres, behind the `import-v3` flag.
  "accounts.list": "test/api/accounts.contract.int.test.ts",
  "accounts.chesscom.lookup": "test/api/accounts.contract.int.test.ts",
  "accounts.chesscom.link": "test/api/accounts.contract.int.test.ts",
  "accounts.lichess.start": "test/api/accounts.contract.int.test.ts",
  "accounts.lichess.callback": "test/api/accounts.contract.int.test.ts",
  "accounts.lichess.exchange": "test/api/accounts.contract.int.test.ts",
  "accounts.sync": "test/api/accounts.contract.int.test.ts",
  "accounts.update": "test/api/accounts.contract.int.test.ts",
  "accounts.unlink": "test/api/accounts.contract.int.test.ts",
  "import.status": "test/api/accounts.contract.int.test.ts",
  "import.retry": "test/api/accounts.contract.int.test.ts",
  // P4 onboarding (phase-04 plan §12.3): real SQL on Docker Postgres.
  "me.onboarding": "test/api/onboarding.contract.int.test.ts",
  // P5 Train, Home and reports (phase-05 plan §12.2): real SQL on Docker Postgres, persona states, the CI shard server.
  "train.today": "test/api/train/today.contract.int.test.ts",
  "train.themes": "test/api/train/today.contract.int.test.ts",
  "me.badges": "test/api/train/today.contract.int.test.ts",
  "train.bank": "test/api/train/bank.contract.int.test.ts",
  "train.sessions.create": "test/api/train/sessions.contract.int.test.ts",
  "train.sessions.get": "test/api/train/sessions.contract.int.test.ts",
  "train.sessions.extend": "test/api/train/sessions.contract.int.test.ts",
  "train.sessions.end": "test/api/train/sessions.contract.int.test.ts",
  "train.attempts": "test/api/train/attempts.contract.int.test.ts",
  "train.cards.skip": "test/api/train/cards.contract.int.test.ts",
  "train.cards.remove": "test/api/train/cards.contract.int.test.ts",
  "train.prefs": "test/api/train/cards.contract.int.test.ts",
  "reports.create": "test/api/train/cards.contract.int.test.ts",
  "home.get": "test/api/home.contract.int.test.ts",
  // P6 Weakness Profile (phase-06 plan §12.2): real SQL on Docker Postgres (real games, the A6 bank, computeWeakness
  // snapshots), behind the `weakness` flag.
  "train.weakness.get": "test/api/train-weakness.int.test.ts",
  "train.weakness.recompute": "test/api/train-weakness.int.test.ts",
  "train.weakness.seen": "test/api/train-weakness.int.test.ts",
  // P7 coach reads, hint, feedback and stop (phase-07 plan §12.3): real SQL on Docker Postgres, the review seed's G-01.
  "coach.context": "test/api/coach/context.int.test.ts",
  "coach.threads.messages": "test/api/coach/threads.int.test.ts",
  "coach.messages.get": "test/api/coach/message.int.test.ts",
  "coach.hint": "test/api/coach/hint.int.test.ts",
  "coach.messages.feedback": "test/api/coach/feedback.int.test.ts",
  "coach.suggestions": "test/api/coach/suggestions.int.test.ts",
  "coach.messages.stop": "test/api/coach/stop.int.test.ts",
  "coach.messages.create": "test/api/coach/ask.int.test.ts",
  "coach.messages.retry": "test/api/coach/retry.int.test.ts",
  // P8 catalogue, admin and internal routes (phase-08 plan §12.2): the volumes on Docker Postgres with the seeded
  // catalogue (3,641 openings, the legends and positions after B3/B11), headers included.
  "catalog.legends": "test/api/learn/catalog.contract.int.test.ts",
  "catalog.openings.get": "test/api/learn/catalog.contract.int.test.ts",
  "catalog.openings.list": "test/api/learn/catalog.contract.int.test.ts",
  "catalog.openings.index": "test/api/learn/catalog.contract.int.test.ts",
  "catalog.positions.get": "test/api/learn/catalog.contract.int.test.ts",
  "catalog.positions.list": "test/api/learn/catalog.contract.int.test.ts",
  "admin.positions.verify": "test/api/learn/catalog.contract.int.test.ts",
  "admin.legends.list": "test/api/learn/catalog.contract.int.test.ts",
  "learn.revalidate": "test/api/learn/catalog.contract.int.test.ts",
  "catalog.legacy.pickers": "test/api/learn/catalog.contract.int.test.ts",
  // P8 lessons (phase-08 plan §12.2 LRN-1/LRN-2): real SQL on Docker Postgres, the J7-built Opera Game lesson.
  "learn.progress": "test/api/learn/lessons.contract.int.test.ts",
  "learn.lessons.progress": "test/api/learn/lessons.contract.int.test.ts",
  "learn.openings.drill": "test/api/learn/drill.contract.int.test.ts",
  // P9 synced preferences (phase-09 plan §12.2): real SQL on Docker Postgres, the real limiter, the emit.
  "me.preferences.get": "test/api/preferences.int.test.ts",
  "me.preferences.update": "test/api/preferences.int.test.ts",
  // P9 shared positions (phase-09 plan §12.2): real SQL on Docker Postgres, the perf-archive games, the P8 seam's reader.
  "shared-positions.create": "test/api/shared-positions.int.test.ts",
  "shared-positions.get": "test/api/shared-positions.int.test.ts",
  "shared-positions.revoke": "test/api/shared-positions.int.test.ts",
  // P9 friend challenges (phase-09 plan §12.2): real SQL on Docker Postgres, real viewers, the accept transaction.
  "challenges.create": "test/api/challenges.contract.int.test.ts",
  "challenges.get": "test/api/challenges.contract.int.test.ts",
  "challenges.accept": "test/api/challenges.contract.int.test.ts",
  "challenges.decline": "test/api/challenges.contract.int.test.ts",
  "challenges.cancel": "test/api/challenges.contract.int.test.ts",
  // P10 notifications (phase-10 plan §12.2 push/unsubscribe): real SQL on Docker Postgres, real members and devices.
  "me.push.list": "test/api/push.int.test.ts",
  "me.push.create": "test/api/push.int.test.ts",
  "me.pushDevices.create": "test/api/push.int.test.ts",
  "me.pushDevices.delete": "test/api/push.int.test.ts",
  "me.push.delete": "test/api/push.int.test.ts",
  "me.push.test": "test/api/push.int.test.ts",
  "email.unsubscribe": "test/api/unsubscribe.int.test.ts",
  // P10 profiles (phase-10 plan §12.2 WP1 rows): real SQL on Docker Postgres, games played through the live writers,
  // the real Next data cache, an S3-compatible fake for the avatar (players-world.ts, helpers/s3-fake.ts).
  "players.get": "test/api/players.int.test.ts",
  "players.ratingHistory": "test/api/players.int.test.ts",
  "players.games": "test/api/players.int.test.ts",
  "players.stats": "test/api/players.int.test.ts",
  "players.milestones": "test/api/players.int.test.ts",
  "players.search": "test/api/players.int.test.ts",
  "profile.alias": "test/api/players.int.test.ts",
  "players.viewer": "test/api/players-me.int.test.ts",
  "me.players.search": "test/api/players-me.int.test.ts",
  "me.ratingHistory": "test/api/me-profile.int.test.ts",
  "me.stats": "test/api/me-profile.int.test.ts",
  "me.milestones": "test/api/me-profile.int.test.ts",
  "me.profile.get": "test/api/me-profile.int.test.ts",
  "me.profile.update": "test/api/me-profile.int.test.ts",
  // P10-WP4 membership (phase-10 §12.2): the provider through the seam at the upstream mock and real billing rows.
  "billing.membership": "test/api/billing-membership.int.test.ts",
  "billing.details": "test/api/billing-membership.int.test.ts",
  "billing.invoice": "test/api/billing-membership.int.test.ts",
  "billing.portal": "test/api/billing-membership.int.test.ts",
  "billing.refresh": "test/api/billing-membership.int.test.ts",
  "customerPortal.get": "test/api/billing-membership.int.test.ts",
  "subscription.pause": "test/api/subscription-pause.int.test.ts",
  "subscription.paymentMethod": "test/api/subscription-pause.int.test.ts",
  "subscription.changePlan": "test/api/subscription-pause.int.test.ts",
  "subscription.changePlan.preview": "test/api/subscription-pause.int.test.ts",
  "subscription.changePlan.cancel": "test/api/subscription-pause.int.test.ts",
  "subscription.cancel": "test/api/subscription-pause.int.test.ts",
  "subscription.resume": "test/api/subscription-pause.int.test.ts",
  "internal.billing.pauseEdge": "test/api/subscription-pause.int.test.ts",
  "internal.billing.customerSync": "test/api/subscription-pause.int.test.ts",
  "me.avatar.uploadUrl": "test/api/me-profile.int.test.ts",
  "me.blocks.create": "test/api/blocks.int.test.ts",
  "me.blocks.list": "test/api/blocks.int.test.ts",
  "me.blocks.delete": "test/api/blocks.int.test.ts",
  "me.games.reviewBatch": "test/api/review-batch.int.test.ts",
  "me.games.exportPgn": "test/api/review-batch.int.test.ts",
  // P10-WP5 (account): DB-backed happy paths, asserted on Docker Postgres in their .int tests.
  "usernames.availability": "test/api/me-username.int.test.ts",
  "me.username.update": "test/api/me-username.int.test.ts",
  "me.export.create": "test/api/me-export.int.test.ts",
  "me.export.get": "test/api/me-export.int.test.ts",
  "me.export.download": "test/api/me-export.int.test.ts",
  "me.deletionPreview": "test/api/me-delete.int.test.ts",
  "me.delete": "test/api/me-delete.int.test.ts",
  "internal.accountPurge": "test/api/me-delete.int.test.ts",
  // P11 return targets (phase-11 plan §12.2): needs a `path` query; 200/204 and 0 statements there, rows in the .int test.
  "returnTarget.get": "test/api/return-target.test.ts",
  // P11 consent (phase-11 plan §12.2): real SQL on Docker Postgres, the real limiter (WP-G).
  "consent.put": "test/api/consent.contract.int.test.ts",
  "consent.get": "test/api/consent.contract.int.test.ts",
  // P11 search and feedback (phase-11 plan §12.2; WP-D): a `q` / a body is required; real SQL, the Data Cache and the
  // real limiter on Docker Postgres.
  "search.public": "test/api/search.contract.int.test.ts",
  "search.me": "test/api/search.contract.int.test.ts",
  "feedback.create": "test/api/feedback.contract.int.test.ts",
  // P11 WP-B: the contact form writes support_requests and idempotency_keys (Postgres).
  "contact.create": "test/api/contact.contract.int.test.ts",
  // P12 (build plan P12-C2, P12-G1): every tournament and admin route reads or writes Postgres rows (tournaments,
  // participants, positions, games, audit_logs, reports); their success contracts run on the rc-p12 database in these
  // files. The INT routes need the socket's `ws` signature as well (lib/auth/internal-socket.ts).
  "tournaments.list": "test/api/tournaments.contract.int.test.ts",
  "tournaments.get": "test/api/tournaments.contract.int.test.ts",
  "tournaments.participants": "test/api/tournaments.contract.int.test.ts",
  "tournaments.join": "test/api/tournaments.contract.int.test.ts",
  "tournaments.leave": "test/api/tournaments.contract.int.test.ts",
  "tournaments.standings": "test/api/tournaments.contract.int.test.ts",
  "tournaments.me": "test/api/tournaments.contract.int.test.ts",
  "tournaments.start": "test/api/tournaments.contract.int.test.ts",
  "tournaments.end": "test/api/tournaments.contract.int.test.ts",
  "tournaments.results": "test/api/tournaments.contract.int.test.ts",
  "tournaments.results.me": "test/api/tournaments.contract.int.test.ts",
  "tournaments.invite": "test/api/tournaments.contract.int.test.ts",
  "me.tournaments": "test/api/tournaments.contract.int.test.ts",
  "internal.tournaments.schedule": "test/api/internal-tournaments.int.test.ts",
  "internal.tournaments.pairings": "test/api/internal-tournaments.int.test.ts",
  "internal.tournaments.start": "test/api/internal-tournaments.int.test.ts",
  "internal.tournaments.finalize": "test/api/internal-tournaments.int.test.ts",
  "admin.tournaments.list": "test/api/admin-tournaments.int.test.ts",
  "admin.tournaments.create": "test/api/admin-tournaments.int.test.ts",
  "admin.tournaments.get": "test/api/admin-tournaments.int.test.ts",
  "admin.tournaments.update": "test/api/admin-tournaments.int.test.ts",
  "admin.tournaments.cancel": "test/api/admin-tournaments.int.test.ts",
  "admin.tournaments.duplicate": "test/api/admin-tournaments.int.test.ts",
  "admin.metrics": "test/api/admin.contract.int.test.ts",
  "admin.health": "test/api/admin.contract.int.test.ts",
  "admin.activity": "test/api/admin.contract.int.test.ts",
  "admin.positions.list": "test/api/admin.contract.int.test.ts",
  "admin.positions.create": "test/api/admin.contract.int.test.ts",
  "admin.positions.update": "test/api/admin.contract.int.test.ts",
  "admin.positions.archive": "test/api/admin.contract.int.test.ts",
  "admin.legends.create": "test/api/admin.contract.int.test.ts",
  "admin.legends.update": "test/api/admin.contract.int.test.ts",
  "admin.uploads.create": "test/api/admin.contract.int.test.ts",
  "admin.reports.list": "test/api/admin.contract.int.test.ts",
  "admin.reports.resolve": "test/api/admin.contract.int.test.ts",
  "admin.users.suspend": "test/api/admin.contract.int.test.ts",
  "admin.users.rename": "test/api/admin.contract.int.test.ts",
  "admin.users.clearProfile": "test/api/admin.contract.int.test.ts",
  "admin.shares.takeDown": "test/api/admin.contract.int.test.ts",
};

/**
 * Browser navigations whose rate limit answers a 302 instead of a JSON 429 (phase-04 §7.3.4: the Lichess OAuth start
 * redirects to `returnTo?lichess=error&reason=rate_limited`); asserted in test/api/accounts.contract.int.test.ts.
 */
const RATE_LIMIT_AS_REDIRECT: ReadonlySet<string> = new Set(["accounts.lichess.start"]);

/** Requests that make a route's rate limit apply (rateLimitWhen). */
const RATE_LIMIT_PROBE: Record<string, string> = {
  "health.get": "?deep=1",
  // P12: the participant search (TOU-3) and the admin position search (ADM-3a) limit only when `q` is set.
  "tournaments.participants": "?q=ve",
  "admin.positions.list": "?q=fischer",
};

/** Sample path params per registry path. */
function samplePath(path: string): { url: string; params: Record<string, string> } {
  const params: Record<string, string> = {};
  const url = path.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_, name: string) => {
    // A legal document's id is one of a fixed list (docs/native R28); every other param is a ref, a code or a slug.
    params[name] = path.startsWith("/api/content/legal/") ? "privacy" : "cabcdefghijklmnopqrstuvwx";
    return params[name];
  });
  return { url, params };
}

type Loaded = { def: EndpointDef; handler: RouteHandler; file: string };

/**
 * Runs `check` for every entry and fails once at the end, listing every entry that failed, so one red entry can never
 * hide the rest of a matrix (verify-2 security N2).
 */
async function forEachEntry(entries: Iterable<Loaded>, check: (entry: Loaded) => Promise<void>): Promise<void> {
  const failures: string[] = [];
  for (const entry of entries) {
    try {
      await check(entry);
    } catch (error) {
      failures.push(`${entry.def.id} (${entry.file}): ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    }
  }
  assert.deepEqual(failures, [], `${failures.length} endpoint(s) failed:\n${failures.join("\n")}`);
}

/**
 * The Phase 11 routes sit behind their deploy switches (lib/p11/api-gate.ts) and answer 404 while a switch is off. The
 * matrices below must cover them as the on-build serves them, so the switches are on for this file (the handlers read
 * them per call); each P11 *.contract.int.test.ts proves the off-case 404.
 */
const P11_SWITCH_ENV = ["NEXT_PUBLIC_PUBLIC_V3", "NEXT_PUBLIC_CONSENT_BAR", "NEXT_PUBLIC_PWA_V3"] as const;
const savedSwitches = new Map(P11_SWITCH_ENV.map((name) => [name, process.env[name]]));
const loaded = new Map<string, Loaded>();
const unwrapped: { id: string; reason: string }[] = [];

before(async () => {
  for (const name of P11_SWITCH_ENV) process.env[name] = "on";
  const files = listRouteFiles();
  for (const file of files.filter((f) => f.usesRoute)) {
    const handlers = await loadRouteHandlers(file);
    for (const handler of Object.values(handlers)) loaded.set(handler.spec.id, { def: handler.spec, handler, file: file.file });
  }
  for (const def of HTTP_ENDPOINTS as readonly EndpointDef[]) {
    if (loaded.has(def.id)) continue;
    const file = files.find((f) => toRegistryPath(f.urlPath) === def.path);
    unwrapped.push({ id: def.id, reason: file ? `${file.file} is not route() yet` : "route file not written yet" });
  }
});

after(() => {
  for (const [name, value] of savedSwitches) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (unwrapped.length) {
    console.log(`contract: ${unwrapped.length} registry entries without a route() handler (authz walker covers them):`);
    for (const u of unwrapped) console.log(`  - ${u.id}: ${u.reason}`);
  }
});

function call(entry: Loaded, init: { query?: string; method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const { url, params } = samplePath(entry.def.path);
  const req = request(`${url}${init.query ?? ""}`, { method: init.method ?? entry.def.method, headers: init.headers, body: init.body });
  return entry.handler(req, noParams(params));
}

async function assertErrorEnvelope(res: Response, status: number, code?: string) {
  assert.equal(res.status, status);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const body = ErrorEnvelope.parse(await jsonOf(res));
  assert.equal(body.error.requestId, res.headers.get("x-request-id"));
  if (code) assert.equal(body.error.code, code);
  return body.error;
}

function authHeaders(def: EndpointDef): Record<string, string> {
  if (def.auth === "cron") return { authorization: `Bearer ${ENV.CRON_SECRET}` };
  // P10: the worker-signed internal routes take the worker's HMAC headers (kid `wk`); the handler checks the body.
  if (def.auth === "internal" && WORKER_SIGNED_ROUTE_IDS.has(def.id)) {
    return signInternal({ keys: parseKeyRing(ENV.INTERNAL_API_SECRET!), kid: "wk", method: def.method, path: def.path, body: "", nowMs: Date.now() });
  }
  // P12: the socket-signed tournament routes take the socket's HMAC headers (kid `ws`); the handler checks the body.
  if (def.auth === "internal" && SOCKET_SIGNED_ROUTE_IDS.has(def.id)) {
    return signInternal({ keys: parseKeyRing(ENV.INTERNAL_API_SECRET!), kid: "ws", method: def.method, path: def.path, body: "", nowMs: Date.now() });
  }
  if (def.auth === "internal") return { "x-internal-token": ENV.INTERNAL_API_SECRET! };
  return {};
}

describe("contract: registry ↔ route()", () => {
  it("found the P1 reference routes", () => {
    for (const id of ["health.get", "healthcheck.get", "catalog.openings.index", "socket-token.get", "session.clear", "me.get", "billing.refresh"]) {
      assert.ok(loaded.has(id), `${id} should be a route() handler`);
    }
  });

  it("every route() handler is a registry entry with the same method, path, auth, cache, limits and side effects", () => {
    const byId = new Map((HTTP_ENDPOINTS as readonly EndpointDef[]).map((e) => [e.id, e]));
    for (const { def, file } of loaded.values()) {
      const entry = byId.get(def.id);
      assert.ok(entry, `${file}: ${def.id} is not in the registry`);
      for (const key of ["method", "path", "auth", "cache", "class", "versionParam", "responseFormat", "status"] as const) {
        assert.deepEqual(def[key], entry[key], `${def.id}.${key}`);
      }
      assert.deepEqual(def.rateLimit, entry.rateLimit, `${def.id}.rateLimit`);
      assert.deepEqual(def.sideEffects, entry.sideEffects, `${def.id}.sideEffects`);
      assert.deepEqual(def.publicStatic, entry.publicStatic, `${def.id}.publicStatic`);
      assert.equal(toRegistryPath(`/${file.replace(/^app\//, "").replace(/\/route\.tsx?$/, "")}`), def.path, `${def.id}: file path`);
    }
  });
});

// Review round 3 (brief g): the same walker with every P11 switch OFF, as today's dev site and a flags-off deploy serve
// it. A gated P11 handler answers 404 not_found before route() runs (no auth, no body, no limiter); every other handler
// still answers its signed-out 401: the gate can neither hide nor change a non-P11 route.
describe("contract: P11 switches off", () => {
  it("every switched P11 route answers 404 not_found; every other user/member/owner/admin route still answers 401", async () => {
    for (const name of P11_SWITCH_ENV) process.env[name] = "off";
    const gated: string[] = [];
    try {
      await forEachEntry(loaded.values(), async (entry) => {
        const t = installTestDeps({ env: ENV });
        try {
          if (p11SwitchOf(entry.handler)) {
            gated.push(entry.def.id);
            await assertErrorEnvelope(await call(entry, entry.def.method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: "{}" }), 404, "not_found");
          } else if (["user", "member", "owner", "admin"].includes(entry.def.auth)) {
            await assertErrorEnvelope(await call(entry), 401, "unauthorized");
          }
        } finally {
          t.restore();
        }
      });
    } finally {
      for (const name of P11_SWITCH_ENV) process.env[name] = "on";
    }
    assert.deepEqual(
      gated.sort(),
      ["consent.get", "consent.put", "contact.create", "feedback.create", "returnTarget.get", "search.me", "search.public"].sort(),
      "the gated P11 routes (lib/p11/api-gate.ts)",
    );
  });
});

describe("contract: auth matrix", () => {
  it("signed out → 401 on user/member/owner/admin endpoints", async () => {
    await forEachEntry(loaded.values(), async (entry) => {
      if (!["user", "member", "owner", "admin"].includes(entry.def.auth)) return;
      const t = installTestDeps({ env: ENV });
      try {
        await assertErrorEnvelope(await call(entry), 401, "unauthorized");
      } finally {
        t.restore();
      }
    });
  });

  it("internal and cron endpoints → 401 without their credential", async () => {
    await forEachEntry(loaded.values(), async (entry) => {
      if (entry.def.auth !== "internal" && entry.def.auth !== "cron") return;
      const t = installTestDeps({ env: ENV });
      try {
        await assertErrorEnvelope(await call(entry), 401, "unauthorized");
      } finally {
        t.restore();
      }
    });
  });

  it("non-admin → 403 on admin endpoints", async () => {
    await forEachEntry(loaded.values(), async (entry) => {
      if (entry.def.auth !== "admin") return;
      const t = installTestDeps({ env: ENV, userId: "user_1", viewer: viewerFixture() });
      try {
        await assertErrorEnvelope(await call(entry), 403, "forbidden");
      } finally {
        t.restore();
      }
    });
  });

  it("non-member → 402 with each details.reason (throwaway test.member endpoint; no P1 route is member)", async () => {
    const memberRoute = route({ id: "test.member", method: "GET", path: "/api/test/member", auth: "member" }, async () => ({ ok: true }));
    const entry: Loaded = { def: memberRoute.spec, handler: memberRoute, file: "(test)" };
    const viewers = {
      trial_available: viewerFixture({ entitlement: { member: false, state: "none", trial: { used: false, eligible: true } } }),
      trial_used: viewerFixture({ entitlement: { member: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: true } }),
      expired: viewerFixture({ entitlement: { member: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: false } }),
      payment_failed: viewerFixture({ entitlement: { member: false, state: "lapsed", paymentIssue: { state: "expired" } } }),
    } as const;
    // P10 appended `paused` (a pause window, phase-10 §11.4); its 402 case is asserted by P10's membership tests.
    for (const reason of SUBSCRIPTION_REASONS.filter((r): r is keyof typeof viewers => r !== "paused")) {
      const t = installTestDeps({ env: ENV, userId: "user_1", viewer: viewers[reason] });
      try {
        const error = await assertErrorEnvelope(await call(entry), 402, "subscription_required");
        assert.equal(error.details?.reason, reason);
      } finally {
        t.restore();
      }
    }
  });
});

describe("contract: body, rate limit, responses", () => {
  it("malformed JSON → 400 invalid_json and oversize → 413 on every endpoint with a body", async () => {
    await forEachEntry(loaded.values(), async (entry) => {
      if (!entry.def.body) return;
      const t = installTestDeps({ env: ENV, userId: "user_1", viewer: viewerFixture({ role: "admin" }) });
      try {
        await assertErrorEnvelope(await call(entry, { headers: authHeaders(entry.def), body: "{nope" }), 400, "invalid_json");
        const limit = (entry.def as { maxBodyBytes?: number }).maxBodyBytes ?? 16_384;
        await assertErrorEnvelope(
          await call(entry, { headers: { ...authHeaders(entry.def), "content-length": String(limit + 1) }, body: "{}" }),
          413,
          "payload_too_large",
        );
      } finally {
        t.restore();
      }
    });
  });

  it("429 carries Retry-After equal to retryAfterSec on every rate-limited endpoint", async () => {
    await forEachEntry(loaded.values(), async (entry) => {
      if (!rateLimitsOf(entry.def).length || RATE_LIMIT_AS_REDIRECT.has(entry.def.id)) return;
      const t = installTestDeps({
        env: ENV,
        userId: "user_1",
        viewer: viewerFixture({ role: "admin" }),
        rateLimit: { allowed: false, retryAfterSec: 23, bucket: rateLimitsOf(entry.def)[0]!.bucket },
      });
      try {
        const res = await call(entry, { query: RATE_LIMIT_PROBE[entry.def.id] ?? "", headers: authHeaders(entry.def) });
        const error = await assertErrorEnvelope(res, 429, "rate_limited");
        assert.equal(res.headers.get("retry-after"), String(error.retryAfterSec));
        assert.equal(error.retryAfterSec, 23);
      } finally {
        t.restore();
      }
    });
  });

  it("happy path: each route() endpoint answers its success status and its body parses with the contract", async () => {
    await forEachEntry(loaded.values(), async (entry) => {
      if (HAPPY_PATH_ELSEWHERE[entry.def.id]) return;
      const t = installTestDeps({ env: ENV, userId: "user_1", viewer: viewerFixture({ role: "admin" }) });
      try {
        const res = await call(entry, entry.def.auth === "webhook" ? signedWebhook(entry.def) : { headers: authHeaders(entry.def) });
        const expected = entry.def.status ?? (entry.def.response || entry.def.responseFormat === "text" ? 200 : 204);
        assert.equal(res.status, expected, `${entry.def.id}: ${res.status} ${res.status >= 400 ? await res.clone().text() : ""}`);
        // A public-* success is replayed by the CDN to every client, so it carries no per-request id (FIX-B).
        if (entry.def.cache?.startsWith("public-")) assert.equal(res.headers.get("x-request-id"), null, entry.def.id);
        else assert.ok(res.headers.get("x-request-id"), entry.def.id);
        if (!entry.def.response || res.status === 204) return;
        if (entry.def.responseFormat === "text") {
          entry.def.response.parse(await res.text());
        } else if (entry.def.responseFormat === "legacy") {
          entry.def.response.parse(await res.json());
        } else {
          ok(entry.def.response).parse(await res.json());
        }
      } finally {
        t.restore();
      }
    });
  });

  it("webhooks: unsigned or forged → 401; a missing secret → 503 not_configured (1B·F4b)", async () => {
    await forEachEntry(loaded.values(), async (entry) => {
      if (entry.def.auth !== "webhook") return;
      const store = storeWebhook(entry.def.id);
      if (store) {
        const on = installTestDeps({ env: { ...ENV, ...store.on } });
        try {
          for (const forged of store.forged) await assertErrorEnvelope(await call(entry, forged), 401, "unauthorized");
        } finally {
          on.restore();
        }
        const off = installTestDeps({ env: { ...ENV, ...store.on, BILLING_STORE_PURCHASES: "" } });
        try {
          await assertErrorEnvelope(await call(entry, store.forged[0]!), 503, "not_configured");
        } finally {
          off.restore();
        }
        return;
      }
      const t = installTestDeps({ env: ENV });
      try {
        await assertErrorEnvelope(await call(entry, { body: "{}" }), 401, "unauthorized");
        const signed = signedWebhook(entry.def);
        await assertErrorEnvelope(await call(entry, { ...signed, body: signed.body.replace("ignored", "changed") }), 401, "unauthorized");
        // No secret: Clerk's env name unset; billing without a configured provider (the registry answers null).
        const signedNow = signedWebhook(entry.def);
        let unset: () => void;
        if (entry.def.id === "webhook.clerk") {
          delete process.env.CLERK_WEBHOOK_SIGNING_SECRET;
          unset = () => void (process.env.CLERK_WEBHOOK_SIGNING_SECRET = WEBHOOK_SECRET);
        } else {
          unset = setBillingProviderForTests(null);
        }
        try {
          await assertErrorEnvelope(await call(entry, signedNow), 503, "not_configured");
        } finally {
          unset();
        }
      } finally {
        t.restore();
      }
    });
  });

  it("A1 deep=1 adds db; A5 keeps the legacy top-level mirror; A18 sends Clear-Site-Data cache", async () => {
    const t = installTestDeps({ env: ENV, userId: "user_1", viewer: viewerFixture() });
    try {
      const deep = (await jsonOf(await call(loaded.get("health.get")!, { query: "?deep=1" }))) as { data: { db?: { ok: boolean } } };
      assert.equal(deep.data.db?.ok, true);
      const token = (await jsonOf(await call(loaded.get("socket-token.get")!))) as {
        data: { token: string; expiresAt: number };
        token: string;
        expiresAt: number;
      };
      assert.equal(token.token, token.data.token);
      assert.equal(token.expiresAt, token.data.expiresAt);
      const clear = await call(loaded.get("session.clear")!);
      assert.equal(clear.headers.get("clear-site-data"), '"cache"');
      assert.equal(clear.headers.get("cache-control"), "private, no-store");
      // P8: the openings reference read (A4) became CAT-3/CAT-6; its headers and body are asserted on Postgres in
      // test/api/learn/catalog.contract.int.test.ts.
    } finally {
      t.restore();
    }
  });

  it("public endpoints never call auth()", async () => {
    await forEachEntry(loaded.values(), async (entry) => {
      if (entry.def.auth !== "public") return;
      const t = installTestDeps({ env: ENV, userId: "user_1" });
      try {
        await call(entry);
        assert.equal(t.recorded.authCalls, 0, entry.def.id);
      } finally {
        t.restore();
      }
    });
  });
});
