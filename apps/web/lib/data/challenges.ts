// The challenge DAL for the web (phase-09 plan §5.3 share/accept rows, §6.4, §7.1, §7.4, §8.9). Server-only. It wires
// the use cases of `@repo/domain/play` to the web's adapters and transport:
//
//   - `challengeDeps()`: the P8 position source (lib/play/legend-source.ts `getPositionForPlay`, the WP-X adapter: today's
//     chess_positions rows, P8's catalogue after the swap) and P1's entitlement rule for the creator
//     (`creatorPlays`: paywall off, admin, or an entitled subscription — the same `isEntitled` the viewer uses).
//   - `getChallengeRecord(code)`: the public projection through Next's data cache (`['challenge', code]`, 10 s, tag
//     `challenge:<code>`): the accept page, its metadata and OG-1 share one read per window. The state a viewer sees is
//     decided outside the cache (`acceptPageState`).
//   - `getChallengeForCreator(viewer, code)`: the share page's uncached read (the creator must see their own changes).
//   - `toApiError(err)`: a domain ChallengeError → the contract's ApiError (same code, details, Retry-After).
//   - `purgeChallenge(ctx, code)`: the ISR / data-cache entry now (`revalidateTag`) and the CDN copy of CHL-2 and OG-1 in
//     `after()` (`invalidateByTag`; a no-op off Vercel).
//   - `emitChallengeEvent(…)`: `challenge:accepted` / `challenge:declined` to the creator's user room through
//     `internalFetch("/internal/emit")` (kid `web`, 2 s, no retry, dedupe key `chl:<code>:<event>`).
//
// Test seams (setChallengeLegendSource, setChallengePurger, setChallengeEmitFetch): node:test runs the routes without
// Next's incremental cache or the Vercel runtime, so the tests swap in the uncached reader of the same rows and record
// purges and emits.
// Server code without `import "server-only"`: the route modules import it, and the tsx contract and authz walkers
// (test/api/contract.test.ts) load every route module, where `server-only` does not resolve. Nothing client-side may
// import it (it signs internal requests: ESLint `replay/no-internal-auth-in-client`).
import { cache } from "react";
import { unstable_cache, revalidateTag } from "next/cache";
import { EVENTS, type EventProps, type PlayServerEventName } from "@repo/analytics";
import { challengeCacheTag, challengeEmitDedupeKey } from "@repo/contracts/http/play-paths";
import type { ChallengeCreateInput, PositionPreview } from "@repo/contracts/http/challenges";
import { Prisma } from "@repo/db";
import { clipDisplayName } from "@repo/contracts/socket/user";
import { normaliseCode } from "@repo/game-core/codes/normalise";
import { isChallengeError } from "@repo/domain/play/errors";
import { getChallengePublic, type ChallengeReadDeps, type ChallengeRecord, type CreatorBilling, type LegendStart } from "@repo/domain/play/getChallengePublic";
import { ApiError } from "@/lib/api/api-error";
import { isPaywallEnabled } from "@/lib/auth/membership";
import type { Viewer } from "@/lib/auth/viewer";
import { isEntitled } from "@/lib/billing/entitlement-rules";
import { rawDb } from "@/lib/games/snapshot.server";
import { internalFetch } from "@/lib/internal/fetch";
import { fenKey } from "@/lib/play/legend-play";
import type { PositionForPlay } from "@/lib/play/legend-source";
import { prisma } from "@/lib/prisma";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";

/** The accept page's data-cache window (= CHL-2's CDN window). */
export const CHALLENGE_DATA_CACHE_SEC = 10;
/** `/internal/emit` budget for the creator's toast (§7.4: 2 s, no retry; the share page also refetches on focus). */
export const CHALLENGE_EMIT_TIMEOUT_MS = 2_000;

// ── Adapters ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** P1's rule for whether the creator may still play (the public status turns `unavailable` otherwise). */
export function creatorPlays(billing: CreatorBilling, now: Date, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (!isPaywallEnabled(env)) return true;
  if (billing.role === "ADMIN") return true;
  return isEntitled(
    {
      subscriptionStatus: billing.subscriptionStatus,
      currentPeriodEnd: billing.currentPeriodEnd,
      cancelAtPeriodEnd: billing.cancelAtPeriodEnd,
    } as Parameters<typeof isEntitled>[0],
    now,
  );
}

/**
 * The engine balance of a practice position when it is in the verified LEGEND_POOL (WP-C's generated list, |cp| ≤ 150):
 * only those legend starts are rated-eligible (§8.3, §8.5 rule 3). A position outside the pool is casual.
 */
export function legendBalanceCp(
  slug: string,
  pool: readonly { slug: string; fen: string; balanceCp: number }[] = LEGEND_POOL,
  fen?: string,
): number | null {
  // The generated pool names the slugs of the reader it was built from (referenceIds or P8 slugs): a position from the
  // other slug space finds its entry by FEN (legend-play `fenKey`).
  const key = fen ? fenKey(fen) : null;
  return pool.find((e) => e.slug === slug || (key !== null && fenKey(e.fen) === key))?.balanceCp ?? null;
}

/** A practice position as a challenge stores and previews it (the P8 adapter's play DTO). */
export function legendStartOf(p: PositionForPlay): LegendStart {
  const card = p.meta.position ?? null;
  const preview: PositionPreview = {
    slug: p.slug,
    name: (card?.name ?? `${p.white} vs ${p.black}`).slice(0, 80),
    event: (card?.event ?? p.event)?.slice(0, 80) ?? null,
    year: card?.year ?? p.year,
    sideToMove: p.sideToMove,
    afterLabel: card?.afterLabel ?? null,
    fen: p.fen,
  };
  return { slug: p.slug, fen: p.fen, positionId: BigInt(p.positionId), balanceCp: legendBalanceCp(p.slug, LEGEND_POOL, p.fen), preview, meta: p.meta };
}

type LegendSource = (slug: string) => Promise<PositionForPlay | null>;
// The P8 adapter is `server-only` and uses Next's data cache: loaded on first use, so importing this module (route
// walkers, scripts) never needs either.
let legendSource: LegendSource = async (slug) => (await import("@/lib/play/legend-source")).getPositionForPlay(slug);

/** Test seam: the uncached reader of the same rows (`readPositionForPlay`), since tsx has no Next incremental cache. */
export function setChallengeLegendSource(next: LegendSource): () => void {
  const previous = legendSource;
  legendSource = next;
  return () => {
    legendSource = previous;
  };
}

export function challengeDeps(): ChallengeReadDeps {
  return {
    creatorPlays: (billing, now) => creatorPlays(billing, now),
    legend: async (slug) => {
      const p = await legendSource(slug);
      return p ? legendStartOf(p) : null;
    },
  };
}

// ── Reads ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A path segment as a stored code (hyphens, spaces, O→0, I/L→1, upper case), or null when it cannot be one. */
export function challengeCodeOf(segment: string): string | null {
  return normaliseCode("challenge", decodeURIComponent(segment));
}

/** The public projection by code, cached 10 s under `challenge:<code>` (accept page, metadata, OG-1). */
export const getChallengeRecord = cache(
  (code: string): Promise<ChallengeRecord | null> =>
    unstable_cache(() => getChallengePublic(rawDb(prisma), code, challengeDeps()), ["challenge", code], {
      revalidate: CHALLENGE_DATA_CACHE_SEC,
      tags: [challengeCacheTag(code)],
    })(),
);

/** The creator's own read (not data-cached; once per request), or null when the code is unknown, or "not_creator". */
export const getChallengeForCreator = cache(async (viewerId: bigint, code: string): Promise<ChallengeRecord | "not_creator" | null> => {
  const record = await getChallengePublic(rawDb(prisma), code, challengeDeps());
  if (!record) return null;
  return record.creatorId === String(viewerId) ? record : "not_creator";
});

// ── Errors ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Rethrows a domain refusal as the contract's ApiError; anything else unchanged. */
export function toApiError(err: unknown): unknown {
  if (!isChallengeError(err)) return err;
  return new ApiError(err.code, {
    // fix-r2 (F1): the one sentence the hub, the share page and the accept page show for a member who is playing.
    ...(err.details?.reason === "already_in_game" ? { message: "Finish your current game first." } : {}),
    ...(err.details ? { details: err.details } : {}),
    ...(err.retryAfterSec !== undefined ? { retryAfterSec: err.retryAfterSec } : {}),
  });
}

// ── Purge ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type ChallengePurger = {
  /** The data-cache entry of the accept page (next/cache revalidateTag). Inside the request. */
  page(tag: string): void;
  /** The CDN copies of CHL-2 and OG-1 (Vercel-Cache-Tag). In after(); a no-op off Vercel. */
  cdn(tag: string): Promise<void>;
};

const defaultPurger: ChallengePurger = {
  page: (tag) => revalidateTag(tag),
  cdn: async (tag) => {
    const { invalidateByTag } = await import("@vercel/functions");
    await invalidateByTag(tag);
  },
};
let purger: ChallengePurger = defaultPurger;

/** `play-hub-v3` for one viewer (CHL-1 creates only while it is on). */
export type ChallengeCreateFlag = (viewer: Viewer) => Promise<boolean>;
const defaultCreateFlag: ChallengeCreateFlag = async (viewer) => {
  const { getFlags } = await import("@/lib/flags");
  return (await getFlags(viewer))["play-hub-v3"];
};
let createFlag: ChallengeCreateFlag = defaultCreateFlag;

/**
 * CHL-1 is behind `play-hub-v3` (404 while off for the creator, as SP-1): a flags-off site makes no new links, so no rated
 * friend game starts there (verify-1 security F2). Reading, accepting, declining and cancelling a link are never
 * flagged: a link a flagged member made keeps working for a friend outside the rollout, and its creator can always
 * cancel it.
 */
export function challengeCreateEnabledFor(viewer: Viewer): Promise<boolean> {
  return createFlag(viewer);
}

/** Test seam: the CHL-1 flag. */
export function setChallengeCreateFlag(next: ChallengeCreateFlag): () => void {
  const previous = createFlag;
  createFlag = next;
  return () => {
    createFlag = previous;
  };
}

export function setChallengePurger(next: ChallengePurger): () => void {
  const previous = purger;
  purger = next;
  return () => {
    purger = previous;
  };
}

/** A status change purges the page's cached projection now and the CDN copy after the response. Never throws. */
export function purgeChallenge(ctx: { after(task: () => unknown): void }, code: string): void {
  const tag = challengeCacheTag(code);
  try {
    purger.page(tag);
  } catch {
    // Outside a Next request (scripts): nothing cached to purge.
  }
  ctx.after(() => purger.cdn(tag).catch(() => undefined));
}

// ── Emit ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
let emitFetch: typeof fetch | undefined;

/** Test seam: the fetch internalFetch uses (signed exactly as in production). */
export function setChallengeEmitFetch(next: typeof fetch | undefined): () => void {
  const previous = emitFetch;
  emitFetch = next;
  return () => {
    emitFetch = previous;
  };
}

export type ChallengeEmit =
  | { event: "challenge:accepted"; code: string; creatorRef: string; byName: string; gameRef: string }
  | { event: "challenge:declined"; code: string; creatorRef: string; byName: string };

/** The `/internal/emit` body (§7.4). */
export function challengeEmitBody(e: ChallengeEmit) {
  const by = { displayName: clipDisplayName(e.byName.trim() || "Your friend") };
  const data = e.event === "challenge:accepted" ? { v: 1 as const, code: e.code, gameRef: e.gameRef, by } : { v: 1 as const, code: e.code, by };
  return { v: 1 as const, targets: [{ userRef: e.creatorRef }], event: e.event, data, dedupeKey: challengeEmitDedupeKey(e.code, e.event) };
}

/** Sends the creator's event; failures are swallowed (the share page refetches on focus and after a reconnect gap). */
export async function emitChallengeEvent(e: ChallengeEmit): Promise<boolean> {
  try {
    const res = await internalFetch("/internal/emit", {
      body: challengeEmitBody(e),
      timeoutMs: CHALLENGE_EMIT_TIMEOUT_MS,
      ...(emitFetch ? { fetchImpl: emitFetch } : {}),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── Server telemetry (§10.2: `challenge_accepted`, `game_created`; from after(), never failing a request) ────────────
type PlayServerCapture = (event: PlayServerEventName, props: Record<string, unknown>, distinctId: string) => Promise<void>;

async function posthogCapture(event: PlayServerEventName, props: Record<string, unknown>, distinctId: string): Promise<void> {
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) return;
  const { PostHog } = await import("posthog-node");
  const client = new PostHog(key, { host: process.env.POSTHOG_HOST || "https://us.i.posthog.com", flushAt: 1, flushInterval: 0, disableGeoip: true });
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  const appEnv = env === "dev" || env === "test" || env === "production" ? env : "local";
  client.capture({ distinctId, event, properties: { ...props, app_env: appEnv } });
  await client.shutdown();
}

let capture: PlayServerCapture = posthogCapture;

/** Test seam: records server events instead of sending them. */
export function setChallengeEventSink(next: PlayServerCapture): () => void {
  const previous = capture;
  capture = next;
  return () => {
    capture = previous;
  };
}

/** Sends one registered play server event (validated against @repo/analytics first). Never throws. */
export async function capturePlayServerEvent<N extends PlayServerEventName>(event: N, props: EventProps<N>, distinctId: string): Promise<void> {
  try {
    const parsed = EVENTS[event].safeParse(props);
    if (!parsed.success) return;
    await capture(event, parsed.data as Record<string, unknown>, distinctId);
  } catch {
    // Telemetry must never fail a request.
  }
}

// ── The creator's "New Link" options ────────────────────────────────────────────────────────────────────────────────
/**
 * The create body that makes the same link again (the share page's New Link / Create a New Link, §4.4): the start, the
 * preset, the colour and `rated` as stored. A shared start needs the share's code, read once by the link's share id.
 */
export async function challengeOptionsOf(record: ChallengeRecord): Promise<ChallengeCreateInput> {
  const d = record.dto;
  const base = { tc: d.tc.preset, color: d.creatorColor, rated: d.rated };
  if (d.startFrom === "legend" && d.position?.slug) return { startFrom: "legend", positionSlug: d.position.slug, ...base };
  if (d.startFrom === "shared") {
    const rows = await rawDb(prisma).$queryRaw<{ code: string }[]>(Prisma.sql`
      SELECT s.code FROM challenges c JOIN shares s ON s.id = c."shareId" WHERE c.code = ${d.code}`);
    if (rows[0]) return { startFrom: "shared", sharedCode: rows[0].code, ...base };
  }
  return { startFrom: "start", ...base };
}

// ── fix-r7: a new challenge after a finished game reaches that game's opponent ──────────────────────────────────────
// Staging run 9: "New Challenge with <name>" on a result card made a link the creator had to send by hand, although
// the opponent was often still on the same result card. CHL-1 with `rematchOf` (the finished game's ref) now tells
// that opponent through `challenge:invited` to their user room; a tab of theirs shows a toast with Accept (the join
// page). Only for a FRIEND / ONLINE game the creator played and that has ended, never between players who block each
// other; the link itself is the same as any other.

/** The opponent of `creatorId` in their finished FRIEND / ONLINE game `gameRef`, or null (not theirs, live, a bot…). */
export async function rematchOpponent(creatorId: bigint, gameRef: string): Promise<{ userRef: string } | null> {
  const rows = await rawDb(prisma).$queryRaw<{ userRef: string }[]>(Prisma.sql`
    SELECT u."referenceId" AS "userRef"
      FROM games g
      JOIN game_players me ON me."gameId" = g.id AND me."userId" = ${creatorId}
      JOIN game_players opp ON opp."gameId" = g.id AND opp."userId" <> ${creatorId}
      JOIN users u ON u.id = opp."userId"
     WHERE g."referenceId" = ${gameRef}
       AND me.mode::text IN ('FRIEND', 'ONLINE')
       AND me."endedAt" IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM user_blocks b
          WHERE (b."blockerId" = ${creatorId} AND b."blockedId" = opp."userId") OR (b."blockerId" = opp."userId" AND b."blockedId" = ${creatorId}))
     LIMIT 1`);
  return rows[0] ?? null;
}

/** The `/internal/emit` body of `challenge:invited` (dedupe: one frame per link). */
export function challengeInvitedBody(e: { code: string; toRef: string; fromName: string; tc: string }) {
  return {
    v: 1 as const,
    targets: [{ userRef: e.toRef }],
    event: "challenge:invited" as const,
    data: { v: 1 as const, code: e.code, from: { displayName: clipDisplayName(e.fromName.trim() || "Your friend") }, tc: e.tc.slice(0, 8) },
    dedupeKey: `chl:${e.code}:challenge:invited`,
  };
}

/** Tells the finished game's opponent about the new challenge; never throws (the link works without it). */
export async function emitChallengeInvited(e: { creatorId: bigint; gameRef: string; code: string; fromName: string; tc: string }): Promise<boolean> {
  try {
    const opp = await rematchOpponent(e.creatorId, e.gameRef);
    if (!opp) return false;
    const res = await internalFetch("/internal/emit", {
      body: challengeInvitedBody({ code: e.code, toRef: opp.userRef, fromName: e.fromName, tc: e.tc }),
      timeoutMs: CHALLENGE_EMIT_TIMEOUT_MS,
      ...(emitFetch ? { fetchImpl: emitFetch } : {}),
    });
    return res.ok;
  } catch {
    return false;
  }
}
