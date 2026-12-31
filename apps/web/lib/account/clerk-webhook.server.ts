// P10's part of the Clerk webhook (phase-10 plan §7.5 "Clerk", §8.6, §8.12; P1's handler stays
// lib/webhooks/clerk-events.ts). Every P10 action is behind `account-v3` for the member it touches; with the flag off
// the webhook behaves exactly as P1 built it.
//
// | Event          | P10 handling (after P1's)                                                                                 |
// |----------------|------------------------------------------------------------------------------------------------------------|
// | `user.created` | P1 provisions the row; then the §8.6 generated username (retried on a unique violation) and the display   |
// |                | name from the Clerk name (≤ 24 characters) when the member has none                                       |
// | `user.updated` | P1 writes the new verified primary email; when it changed: one `account.email_changed` audit row (no      |
// |                | addresses), the `email_changed` ACCOUNT email, and in `after()` the payment provider's customer email     |
// |                | through the billing interface (INT-P3's function); a failure enqueues BILLING_CUSTOMER_SYNC (the worker retries INT-P3) |
// | `user.deleted` | `deleteAccount({ source: "clerk" })` (hard delete, idempotent; skips the Clerk step). Flag off: P1's soft |
// |                | `isActive = false`                                                                                         |
import "server-only";
import { Prisma } from "@repo/db";
import { audit } from "@/lib/audit";
import { readViewerRecordById, toViewer, viewerOptions } from "@/lib/auth/viewer";
import { rawDb } from "@/lib/games/snapshot.server";
import { accountSyncJobSql, runJobSql } from "@/lib/notify/jobs.server";
import { prisma } from "@/lib/prisma";
import { deleteAccount } from "@/lib/services/account-deletion";
import { accountV3For } from "@/lib/services/profile";
import { assignGeneratedUsername } from "@/lib/services/username";
import { onSessionCreated } from "./session-started";
import { displayName, handleClerkEvent, type ClerkEvent, type ClerkOutcome } from "@/lib/webhooks/clerk-events";

export type ClerkP10Ctx = { now: Date; eventId: string; after: (task: () => unknown) => void };

type Row = { id: bigint; ref: string; email: string };

async function rowByClerkId(clerkUserId: string): Promise<Row | null> {
  const rows = await rawDb(prisma).$queryRaw<Row[]>(
    Prisma.sql`SELECT id, "referenceId" AS ref, email FROM users WHERE "googleId" = ${clerkUserId}`,
  );
  return rows[0] ?? null;
}

let flagOverride: ((userId: bigint) => Promise<boolean>) | null = null;

/** Test seam: the per-member `account-v3` check of the webhook; returns a restore function. */
export function setClerkWebhookFlag(next: ((userId: bigint) => Promise<boolean>) | null): () => void {
  const previous = flagOverride;
  flagOverride = next;
  return () => {
    flagOverride = previous;
  };
}

/** `account-v3` for a member by id (the same evaluation as the routes: the viewer statement, then getFlags). */
export async function accountV3ForUserId(userId: bigint): Promise<boolean> {
  if (flagOverride) return flagOverride(userId);
  const record = await readViewerRecordById(prisma, userId);
  if (!record) return false;
  return accountV3For(toViewer(record, await viewerOptions()));
}

function clerkIdOf(event: ClerkEvent): string | null {
  const id = (event.data as { id?: unknown } | null)?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** P1's handler plus P10's additions (the table above). */
export async function handleClerkEventV3(event: ClerkEvent, ctx: ClerkP10Ctx): Promise<ClerkOutcome> {
  // fix-r28: a sign-in → `auth_session_started` (lib/account/session-started.ts); nothing is written.
  if (event.type === "session.created") {
    return onSessionCreated(event, {
      rowByClerkId,
      after: ctx.after,
      capture: async (name, props, distinctId) => (await import("@/lib/analytics/server-capture")).captureServerEvent(name, props, distinctId),
    });
  }
  const clerkId = clerkIdOf(event);
  if (!clerkId) return handleClerkEvent(event);

  if (event.type === "user.deleted") {
    const row = await rowByClerkId(clerkId);
    if (!row || !(await accountV3ForUserId(row.id))) return handleClerkEvent(event);
    const result = await deleteAccount({ userId: row.id, source: "clerk", now: ctx.now, after: ctx.after });
    return result ? { status: "applied", changed: true, userId: row.id, userRef: row.ref } : { status: "unmatched", changed: false };
  }

  if (event.type === "user.updated") {
    const before = await rowByClerkId(clerkId);
    const outcome = await handleClerkEvent(event);
    if (!before) return outcome;
    const afterRow = await rowByClerkId(clerkId);
    if (!afterRow || afterRow.email === before.email || !(await accountV3ForUserId(afterRow.id))) return outcome;
    await onEmailChanged(afterRow, ctx);
    return outcome;
  }

  const outcome = await handleClerkEvent(event);
  // fix-r28: the webhook linked the new Clerk user to an existing row (no insert, so no `account_created`).
  if (event.type === "user.created" && outcome.relinked && outcome.userRef) {
    const userRef = outcome.userRef;
    ctx.after(async () => {
      const { recordAccountRelinked } = await import("@/lib/auth/account-created");
      await recordAccountRelinked({ userRef, user: event.data });
    });
  }
  if (event.type === "user.created" && outcome.userId != null && (await accountV3ForUserId(BigInt(outcome.userId)))) {
    await assignGeneratedUsername(BigInt(outcome.userId), { displayName: displayName(event.data as never) || null, now: ctx.now });
  }
  return outcome;
}

async function onEmailChanged(row: Row, ctx: ClerkP10Ctx): Promise<void> {
  await audit(prisma as never, {
    category: "ACCOUNT",
    action: "account.email_changed",
    actorKind: "USER",
    actorUserId: row.id,
    targetType: "user",
    targetId: row.ref,
    meta: { source: "clerk" },
  });
  const { notifyAccount } = await import("@/lib/notify/producers.server");
  await notifyAccount(prisma as never, { userId: row.id, template: "email_changed", dedupeId: ctx.eventId.slice(0, 80), now: ctx.now }, { after: ctx.after });
  ctx.after(() => pushCustomerEmail(row, ctx.now));
}

/** The provider customer's email (INT-P3's function); any failure becomes a BILLING_CUSTOMER_SYNC job the worker retries. */
async function pushCustomerEmail(row: Row, now: Date): Promise<void> {
  const customer = await rawDb(prisma).$queryRaw<{ c: string | null }[]>(
    Prisma.sql`SELECT "billingCustomerId" AS c FROM users WHERE id = ${row.id}`,
  );
  // No billing customer: nothing to keep in sync.
  if (!customer[0]?.c) return;
  try {
    const { requireBillingApi, syncCustomerEmail } = await import("@/lib/billing/membership-actions.server");
    await syncCustomerEmail(row.ref, { api: await requireBillingApi({ budget: false }), db: prisma as never });
  } catch {
    try {
      await runJobSql(prisma, accountSyncJobSql(row.id, now));
      const { kickWorker } = await import("@/lib/services/analysis/kick");
      await kickWorker({ v: 1, reason: "retry", kinds: ["BILLING_CUSTOMER_SYNC"], runAt: now.toISOString() });
    } catch {
      // The job row is the retry; a lost kick is healed by the worker's next drain.
    }
  }
}
