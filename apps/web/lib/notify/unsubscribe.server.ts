// One-click unsubscribe (phase-10 plan §7.1 ME-17a/b, §7.3, RFC 8058). The token (`<payload>.<hmac>`, UNSUBSCRIBE_SECRET,
// one year) names a member ref and one email channel row, or `all`. The page (GET) only verifies the token and asks;
// the POST turns the channel's email off through `patchPreferences` (the one preferences writer: version bump, the
// derived opt-in columns, then `prefs:updated` to the member's devices). No session is read on either.
import { CHANNEL_KEYS, type UnsubscribeKind } from "@repo/contracts/http/notifications.plain";
import type { PreferencesV1Patch } from "@repo/contracts/http/preferences";
import { Prisma } from "@repo/db";
import { patchPreferences } from "@repo/domain/prefs/patchPreferences";
import { verifyUnsubscribeToken, type UnsubscribeVerification } from "@repo/domain/notify/tokens";
import { p10WebEnv } from "@/lib/p10/env.server";
import { deriveNotificationColumns } from "@/lib/prefs/derived";

/** What each kind reads as on the page ("Stop weekly progress emails?"). */
export const UNSUBSCRIBE_LABEL: Record<UnsubscribeKind, string> = {
  challenge: "challenge",
  tournament_start: "tournament start",
  tournament_new: "new tournament",
  review_ready: "review ready",
  mistakes_due: "training reminder",
  weekly_progress: "weekly progress",
  product_news: "product news",
  all: "ReplayChess",
};

/** Verifies a token (no database): any failure reads "This link has expired." */
export function checkUnsubscribeToken(token: string | null | undefined, now: Date, env: Record<string, string | undefined> = process.env): UnsubscribeVerification {
  const secret = p10WebEnv(env).unsubscribeSecret;
  if (!secret) return { ok: false, reason: "malformed" };
  return verifyUnsubscribeToken(token, secret, now);
}

/** The patch that turns `kind`'s email off (every row for `all`). */
export function unsubscribePatch(kind: UnsubscribeKind): PreferencesV1Patch {
  const keys = kind === "all" ? CHANNEL_KEYS : [kind];
  return { notifications: { channels: Object.fromEntries(keys.map((k) => [k, { email: false }])) } };
}

export type UnsubscribeResult =
  | { ok: true; kind: UnsubscribeKind; userRef: string; version: number | null; changed: boolean }
  | { ok: false };

/** ME-17b: verify, find the member by ref, patch. A member who no longer exists is answered as done (nothing to stop). */
export async function applyUnsubscribe(
  db: Parameters<typeof patchPreferences>[0] & { $queryRaw<T = unknown>(q: Prisma.Sql): Promise<T> },
  token: string,
  now: Date,
): Promise<UnsubscribeResult> {
  const v = checkUnsubscribeToken(token, now);
  if (!v.ok) return { ok: false };
  const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE "referenceId" = ${v.userRef}`);
  const user = rows[0];
  if (!user) return { ok: true, kind: v.kind, userRef: v.userRef, version: null, changed: false };
  // The notifications path of the one writer: the derived opt-in columns follow (WP2's derivation, the B12 one).
  const out = await patchPreferences(db, BigInt(user.id), unsubscribePatch(v.kind), { derive: deriveNotificationColumns, now });
  return { ok: true, kind: v.kind, userRef: v.userRef, version: out.data.version, changed: out.changed };
}
