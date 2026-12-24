// ADM-14 (phase-12 plan §4.15, §7.3, §11.3 "Admin safety"; interface check D-D): suspend or unsuspend a member.
//
// - Refuses the viewer (403 `forbidden {reason: "self"}`, "You can't suspend yourself.") and the last active admin
//   (409 `conflict {reason: "last_admin"}`, P10's reason).
// - Needs a Clerk reverification in the last 10 minutes (P10's step-up guard and its test seam
//   `setReverificationCheck`), else 403 `reverification_required`.
// - Writes `users."isActive"` (P1's viewer answers 401 for an inactive user, so the member is signed out of the app at
//   their next request) in the caller's transaction.
// - After the commit, the Clerk side (ban / unban, so live sessions end, and the claims sync) goes through `ClerkModeration`.
//   The default implementation reaches Clerk ONLY on a Vercel deployment of the dev or production app (P10's rule for
//   real Clerk deletes); every local `next dev` / `next start` and every test records the call instead, so no pool user
//   of the shared Clerk development instance is ever banned from a workstation.
import "server-only";
import type { ClearableProfileField } from "@repo/contracts/http/admin";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { requireRecentVerification } from "@/lib/services/account-deletion";
import type { Tx } from "./positions";

export type ClerkModeration = {
  ban(clerkUserId: string): Promise<void>;
  unban(clerkUserId: string): Promise<void>;
  syncClaims(userId: bigint): Promise<void>;
};

export type RecordedModeration = { at: string; action: "ban" | "unban" | "sync"; userRef: string };
const recorded: RecordedModeration[] = [];

/** The Clerk calls that were recorded instead of made (local and test runs). Refs only, never a Clerk id. */
export function recordedClerkModeration(): readonly RecordedModeration[] {
  return recorded;
}

/** True only on a Vercel deployment of the dev or production app (P10's `realClerkDeletesAllowed` rule). */
export function realClerkModerationAllowed(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const appEnv = env.NEXT_PUBLIC_APP_ENV;
  return env.VERCEL === "1" && (appEnv === "dev" || appEnv === "production");
}

let override: ClerkModeration | null = null;

/** Test seam: replaces the Clerk side; returns a restore function. */
export function setClerkModeration(next: ClerkModeration | null): () => void {
  const previous = override;
  override = next;
  return () => {
    override = previous;
  };
}

async function realModeration(): Promise<ClerkModeration> {
  const [{ clerkClient }, { syncClerkClaims }] = await Promise.all([import("@clerk/nextjs/server"), import("@/lib/auth/claims")]);
  return {
    ban: async (id) => void (await (await clerkClient()).users.banUser(id)),
    unban: async (id) => void (await (await clerkClient()).users.unbanUser(id)),
    syncClaims: (userId) => syncClerkClaims(userId),
  };
}

/** The Clerk steps of one suspend/unsuspend (run from `after()`). Never throws; a failure is logged by the caller. */
export async function applyClerkModeration(
  target: { id: bigint; ref: string; clerkUserId: string | null },
  suspended: boolean,
  now: Date,
): Promise<"called" | "recorded"> {
  const clerk = override ?? (realClerkModerationAllowed() ? await realModeration() : null);
  if (!clerk) {
    recorded.push({ at: now.toISOString(), action: suspended ? "ban" : "unban", userRef: target.ref });
    recorded.push({ at: now.toISOString(), action: "sync", userRef: target.ref });
    while (recorded.length > 100) recorded.shift();
    return "recorded";
  }
  if (target.clerkUserId) await (suspended ? clerk.ban(target.clerkUserId) : clerk.unban(target.clerkUserId));
  await clerk.syncClaims(target.id);
  return "called";
}

/** Clerk's step-up check with the admin action's own copy (P10's guard and seam). */
export async function requireAdminReverification(message: string): Promise<void> {
  await requireRecentVerification(message);
}

export type SuspendTarget = { id: bigint; ref: string; clerkUserId: string | null; usernameKey: string | null; wasActive: boolean };

/**
 * One transaction-scoped advisory lock for every suspension change. The "last admin" guard counts the other active
 * admins with a plain read; without this lock two admins suspending each other at once each saw one other active admin
 * and both committed, leaving none (write skew under READ COMMITTED; verify-1 correctness finding 5). Taken first, so the
 * second transaction's count runs after the first one committed and sees it.
 */
export function suspensionLockSql(): Prisma.Sql {
  return Prisma.sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${"admin-suspension"}::text, 0))) l`;
}

/** ADM-14's write (inside the caller's transaction). */
export async function setUserSuspended(tx: Tx, viewer: { id: bigint }, ref: string, suspended: boolean): Promise<SuspendTarget> {
  await tx.$queryRaw(suspensionLockSql());
  const rows = await tx.$queryRaw<{ id: bigint; ref: string; googleId: string | null; role: string; isActive: boolean; usernameKey: string | null }[]>(
    Prisma.sql`SELECT id, "referenceId" AS ref, "googleId", role::text AS role, "isActive", "usernameKey"
                 FROM users WHERE "referenceId" = ${ref} FOR UPDATE`,
  );
  const target = rows[0];
  if (!target) throw new ApiError("not_found", { message: "That member does not exist." });
  if (target.id === viewer.id) throw new ApiError("forbidden", { message: "You can't suspend yourself.", details: { reason: "self" } });
  if (suspended && target.role === "ADMIN" && target.isActive) {
    const others = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN'::"Role" AND "isActive" AND id <> ${target.id}`);
    if (!others[0]?.n) {
      throw new ApiError("conflict", { message: "You can't suspend the last admin.", details: { reason: "last_admin" } });
    }
  }
  await tx.$executeRaw(Prisma.sql`UPDATE users SET "isActive" = ${!suspended} WHERE id = ${target.id}`);
  // Pending-sign-in rows (`e2e_pending_*`, P1) have no Clerk user yet.
  const clerkUserId = target.googleId && target.googleId.startsWith("user_") ? target.googleId : null;
  return { id: target.id, ref: target.ref, clerkUserId, usernameKey: target.usernameKey, wasActive: target.isActive };
}

export type RenameOutcome = { id: bigint; ref: string; username: string; oldKey: string | null; key: string; changed: boolean };

/**
 * ADM-15's write (inside the caller's transaction; plan §4.15 Rename for `inappropriate_name`, O12-9): P10's username
 * rules (ME-7's pattern, reserved names, a key another member holds or held within 90 days) minus the member's own
 * 30-day cooldown, which binds the member and not a moderator. The member's old handle goes to `username_history` as a
 * change by the member would; `usernameChangedAt` is left alone, so the member may still pick a name of their own.
 */
export async function renameUser(tx: Tx, ref: string, username: string, now: Date): Promise<RenameOutcome> {
  const [{ usernameKeyOf }, { decideAvailability, staticUsernameProblem }, { usernameFactsSql }] = await Promise.all([
    import("@repo/contracts/http/profile.rules"),
    import("@/lib/profile/username"),
    import("@/lib/services/username"),
  ]);
  const problem = staticUsernameProblem(username);
  if (problem) throw new ApiError("validation_failed", { details: { reason: problem } });
  const rows = await tx.$queryRaw<{ id: bigint; ref: string }[]>(
    Prisma.sql`SELECT id, "referenceId" AS ref FROM users WHERE "referenceId" = ${ref} FOR UPDATE`,
  );
  const target = rows[0];
  if (!target) throw new ApiError("not_found", { message: "That member does not exist." });
  const key = usernameKeyOf(username);
  const facts = (
    await tx.$queryRaw<{ takenByOther: boolean; historyOfOtherAt: Date | null; callerKey: string | null; callerName: string | null }[]>(
      usernameFactsSql(target.id, key, false),
    )
  )[0]!;
  const decision = decideAvailability({
    username,
    takenByOther: facts.takenByOther,
    historyOfOtherAt: facts.historyOfOtherAt,
    callerChangedAt: null,
    callerKey: facts.callerKey,
    now,
  });
  if (!decision.available) {
    if (decision.reason === "taken") {
      throw new ApiError("conflict", { message: "Another member has that username.", details: { reason: "username_taken" } });
    }
    throw new ApiError("validation_failed", { details: { reason: decision.reason } });
  }
  if (facts.callerName === username) return { id: target.id, ref: target.ref, username, oldKey: facts.callerKey, key, changed: false };
  if (facts.callerKey && facts.callerKey !== key && facts.callerName) {
    await tx.$executeRaw(Prisma.sql`DELETE FROM username_history WHERE "oldKey" = ${key} AND "userId" = ${target.id}`);
    await tx.$executeRaw(Prisma.sql`INSERT INTO username_history ("oldKey", "oldName", "userId", "changedAt")
      VALUES (${facts.callerKey}, ${facts.callerName}, ${target.id}, ${now})
      ON CONFLICT ("oldKey") DO UPDATE SET "oldName" = EXCLUDED."oldName", "userId" = EXCLUDED."userId", "changedAt" = EXCLUDED."changedAt"`);
  }
  await tx.$executeRaw(Prisma.sql`UPDATE users SET username = ${username}, "usernameKey" = ${key}, "updatedAt" = ${now} WHERE id = ${target.id}`);
  return { id: target.id, ref: target.ref, username, oldKey: facts.callerKey, key, changed: true };
}

export type ClearProfileOutcome = { id: bigint; ref: string; usernameKey: string | null; cleared: ClearableProfileField[]; oldAvatarKey: string | null };

/**
 * A moderator's clear of a reported profile (docs/native, 11-profile-settings-onboarding.md B13; inside the caller's
 * transaction). A cleared display name becomes the username, not NULL: a NULL falls back to the sign-in provider's
 * name, which may be the reported one. The photo goes in both columns for the same reason. Only fields that held
 * something are written and returned.
 */
export async function clearUserProfile(tx: Tx, ref: string, fields: readonly ClearableProfileField[], now: Date): Promise<ClearProfileOutcome> {
  const rows = await tx.$queryRaw<
    { id: bigint; ref: string; username: string | null; usernameKey: string | null; shown: string | null; bio: string | null; avatarKey: string | null; photo: string | null }[]
  >(Prisma.sql`SELECT id, "referenceId" AS ref, username, "usernameKey", COALESCE("displayName", name) AS shown, bio, "avatarKey",
                      COALESCE("avatarUrl", "profilePictureUrl") AS photo
                 FROM users WHERE "referenceId" = ${ref} FOR UPDATE`);
  const u = rows[0];
  if (!u) throw new ApiError("not_found", { message: "That member does not exist." });
  const plain = u.username ?? "Player";
  const cleared: ClearableProfileField[] = [];
  const sets: Prisma.Sql[] = [];
  if (fields.includes("displayName") && u.shown !== plain) {
    cleared.push("displayName");
    sets.push(Prisma.sql`"displayName" = ${plain}`);
  }
  if (fields.includes("bio") && u.bio) {
    cleared.push("bio");
    sets.push(Prisma.sql`bio = NULL`);
  }
  if (fields.includes("avatar") && (u.photo || u.avatarKey)) {
    cleared.push("avatar");
    sets.push(Prisma.sql`"avatarKey" = NULL, "avatarUrl" = NULL, "profilePictureUrl" = NULL`);
  }
  if (sets.length > 0) {
    await tx.$executeRaw(Prisma.sql`UPDATE users SET ${Prisma.join(sets, ", ")}, "updatedAt" = ${now} WHERE id = ${u.id}`);
  }
  return { id: u.id, ref: u.ref, usernameKey: u.usernameKey, cleared, oldAvatarKey: cleared.includes("avatar") ? u.avatarKey : null };
}
