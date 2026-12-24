import { defineEndpoint } from "../endpoint";
import {
  CHALLENGE_ACCEPT_LIMIT,
  CHALLENGE_CDN_MAX_AGE_SEC,
  CHALLENGE_CREATE_LIMIT,
  ChallengeAcceptData,
  ChallengeCodeParams,
  ChallengeCreateBody,
  ChallengeCreateData,
  ChallengePublic,
  PLAY_WRITE_LIMIT,
} from "../challenges";
import { LegendResumeData, LegendResumeParams, PlayHubData } from "../play-hub";
import {
  POSITION_SHARE_CDN_MAX_AGE_SEC,
  POSITION_SHARE_CDN_SWR_SEC,
  POSITION_SHARE_CREATE_LIMIT,
  SharePositionCodeParams,
  SharePositionCreateBody,
  SharePositionCreateData,
  SharePublic,
} from "../position-share";
import { PREFS_WRITE_LIMIT, PrefsData, PrefsPatchBody } from "../preferences";

/**
 * Phase-09 plan §7.1 (CHL-1…5, SP-1…3, ME-3a/b), §7.5, §11.1. Handlers: WEB/app/api/challenges/** (WP-F),
 * WEB/app/api/shared-positions/** (WP-G), WEB/app/api/me/preferences/route.ts (WP-H); each is a thin route() that
 * calls one `@repo/domain` function.
 *
 * Cache: the two public GETs are `public-static` with a static area tag here; the handler adds the per-code tag
 * (`challengeCacheTag(code)` / `shareCacheTag(code)` = `challenge:<code>` / `share:<code>`) to `Vercel-Cache-Tag`
 * through `respondWith(…, { headers })`, which the purge on accept, cancel and revoke targets. They are not in the
 * middleware's `noClerkApi` list: route classes match paths, not methods, and CHL-3/4/5 and SP-3 share those paths
 * and need Clerk (route() asserts no Set-Cookie on a public response instead; WP-A1 hand-back).
 *
 * Daily caps (50 challenges, 20 position shares per 24 h) are durable and counted from the source rows inside the
 * domain statement (AP-11), so they are not route rate limits: they answer 429 with `details.window = "day"` and the
 * reasons `challenge_daily_limit` / `share_daily_limit` (codes.ts).
 */
export const playEndpoints = {
  /** Native 10 B1: the hub's first paint as data (`/play` renders the same loader). 404 while `play-hub-v3` is off. */
  hub: defineEndpoint({
    id: "play.hub",
    method: "GET",
    path: "/api/play/hub",
    auth: "member",
    class: "R1",
    cache: "no-store",
    response: PlayHubData,
    errors: ["not_found"],
    summary: "The Play hub: legend positions, ratings and the viewer's open game",
  }),
  /** Native 10 B2: what `/play/legend/<slug>` looks up before it starts a game. 404 unknown position or `learn-v3` off. */
  legendResume: defineEndpoint({
    id: "play.legend.resume",
    method: "GET",
    path: "/api/play/legend/{slug}/resume",
    auth: "member",
    class: "R1",
    cache: "no-store",
    params: LegendResumeParams,
    response: LegendResumeData,
    errors: ["not_found"],
    summary: "The viewer's unfinished practice game of a legend position",
  }),
  /** CHL-1. 201 a new open link; the 6th open link auto-cancels the oldest. Requires an Idempotency-Key (UUID v4). */
  challengeCreate: defineEndpoint({
    id: "challenges.create",
    method: "POST",
    path: "/api/challenges",
    auth: "member",
    class: "W2",
    cache: "no-store",
    rateLimit: CHALLENGE_CREATE_LIMIT,
    body: ChallengeCreateBody,
    response: ChallengeCreateData,
    status: 201,
    // fix-r2 (F1): 409 `conflict` already_in_game (+ gameRef) while the creator plays a human game.
    errors: ["not_found", "conflict", "illegal_position", "idempotency_key_reused", "in_flight"],
    maxBodyBytes: 1_024,
    summary: "Creates a friend challenge link",
  }),
  /** CHL-2. The public projection; expiry is derived on read (GETs never write). `isOwn` is computed on the client. */
  challengeGet: defineEndpoint({
    id: "challenges.get",
    method: "GET",
    path: "/api/challenges/{code}",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: { sMaxAge: CHALLENGE_CDN_MAX_AGE_SEC, swr: 30, tags: ["challenges"] },
    params: ChallengeCodeParams,
    response: ChallengePublic,
    summary: "A challenge link as anyone holding it sees it",
  }),
  /**
   * CHL-3. Natural idempotency: a repeat by the user who accepted answers 200 with the same gameRef. 409 `conflict`
   * (`already_started` + gameRef, `own_link`, `already_in_game` + gameRef); 410 `gone` (`expired`, `cancelled`,
   * `declined`, `creator_unavailable`).
   */
  challengeAccept: defineEndpoint({
    id: "challenges.accept",
    method: "POST",
    path: "/api/challenges/{code}/accept",
    auth: "member",
    class: "W2",
    cache: "no-store",
    rateLimit: CHALLENGE_ACCEPT_LIMIT,
    params: ChallengeCodeParams,
    response: ChallengeAcceptData,
    errors: ["conflict", "gone"],
    maxBodyBytes: 256,
    summary: "Accepts a friend challenge and creates the game",
  }),
  /** CHL-4. Needs a session only (it changes nothing for the invitee); a repeat is 204. 409 `own_link`; 410 `gone`. */
  challengeDecline: defineEndpoint({
    id: "challenges.decline",
    method: "POST",
    path: "/api/challenges/{code}/decline",
    auth: "user",
    class: "W1",
    cache: "no-store",
    rateLimit: PLAY_WRITE_LIMIT,
    params: ChallengeCodeParams,
    status: 204,
    errors: ["conflict", "gone"],
    maxBodyBytes: 256,
    summary: "Declines a friend challenge",
  }),
  /**
   * CHL-5. The creator only (403 for anyone else; checked inside the conditional UPDATE), even when lapsed; cancelled
   * again → 204; accepted → 409 `already_started` + gameRef.
   */
  challengeCancel: defineEndpoint({
    id: "challenges.cancel",
    method: "DELETE",
    path: "/api/challenges/{code}",
    auth: "user",
    class: "W1",
    cache: "no-store",
    rateLimit: PLAY_WRITE_LIMIT,
    params: ChallengeCodeParams,
    status: 204,
    errors: ["forbidden", "conflict"],
    summary: "Cancels an open challenge link",
  }),
  /**
   * SP-1. One source (practice slug, raw FEN, or own finished game + ply). 403 not the viewer's game; 404 unknown
   * slug or game; 409 `live_game`; 422 `illegal_position`. Requires an Idempotency-Key (created when the dialog opens).
   */
  sharedPositionCreate: defineEndpoint({
    id: "shared-positions.create",
    method: "POST",
    path: "/api/shared-positions",
    auth: "member",
    class: "W2",
    cache: "no-store",
    rateLimit: POSITION_SHARE_CREATE_LIMIT,
    body: SharePositionCreateBody,
    response: SharePositionCreateData,
    status: 201,
    errors: ["forbidden", "not_found", "conflict", "illegal_position", "idempotency_key_reused", "in_flight"],
    maxBodyBytes: 2_048,
    summary: "Shares a position at /s/<code>",
  }),
  /** SP-2. 404 unknown; 410 `gone` (`revoked`). Purged with the page and OG-2 on revoke. */
  sharedPositionGet: defineEndpoint({
    id: "shared-positions.get",
    method: "GET",
    path: "/api/shared-positions/{code}",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: { sMaxAge: POSITION_SHARE_CDN_MAX_AGE_SEC, swr: POSITION_SHARE_CDN_SWR_SEC, tags: ["shared-positions"] },
    params: SharePositionCodeParams,
    response: SharePublic,
    errors: ["gone"],
    summary: "A shared position as anyone holding the link sees it",
  }),
  /** SP-3. Owner only (403 for anyone else), even when lapsed; a repeat is 204. */
  sharedPositionRevoke: defineEndpoint({
    id: "shared-positions.revoke",
    method: "DELETE",
    path: "/api/shared-positions/{code}",
    auth: "user",
    class: "W1",
    cache: "no-store",
    rateLimit: PLAY_WRITE_LIMIT,
    params: SharePositionCodeParams,
    status: 204,
    errors: ["forbidden"],
    summary: "Stops sharing a position",
  }),
  /** ME-3a. `ETag: "<viewer ref>-<prefsVersion>"`, 304 on a match; zod defaults when the member has no row yet. */
  prefsGet: defineEndpoint({
    id: "me.preferences.get",
    method: "GET",
    path: "/api/me/preferences",
    auth: "user",
    class: "R1",
    cache: "private-etag",
    response: PrefsData,
    summary: "The viewer's synced preferences",
  }),
  /** ME-3b. Deep merge per leaf, last write wins (never 412); unknown keys stripped; emits `prefs:updated`. */
  prefsUpdate: defineEndpoint({
    id: "me.preferences.update",
    method: "PATCH",
    path: "/api/me/preferences",
    auth: "user",
    class: "W1",
    cache: "no-store",
    rateLimit: PREFS_WRITE_LIMIT,
    body: PrefsPatchBody,
    response: PrefsData,
    maxBodyBytes: 4_096,
    summary: "Updates the viewer's synced preferences",
  }),
} as const;
