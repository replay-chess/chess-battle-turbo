// fix-r28: Clerk `session.created` → the server event `auth_session_started` (a sign-in, or the first session of a new
// sign-up), under the member's public ref. The client's `auth_signin_completed` needs analytics consent and is not sent
// by Clerk's prebuilt forms at all; this one counts every session. Clerk's session payload names the user (`user_id`)
// but not how they signed in, so the event carries no `method`. Nothing is written to the database. A session of a
// user without a row yet (the webhook beat the provisioning) is `unmatched` and sends nothing; the same Svix event is
// handled once (processWebhook's dedupe). The endpoint must be subscribed to `session.created` in the Clerk dashboard.
// Pure (the row read, `after` and the capture are injected), so it is unit-tested without a database.
import type { ClerkEvent, ClerkOutcome } from "@/lib/webhooks/clerk-events";

export type SessionStartedDeps = {
  rowByClerkId(clerkUserId: string): Promise<{ id: bigint; ref: string } | null>;
  after(task: () => unknown): void;
  capture(event: "auth_session_started", props: Record<string, never>, distinctId: string): Promise<unknown>;
};

export async function onSessionCreated(event: ClerkEvent, deps: SessionStartedDeps): Promise<ClerkOutcome> {
  const userId = (event.data as { user_id?: unknown } | null | undefined)?.user_id;
  if (typeof userId !== "string" || userId.length === 0) return { status: "ignored", changed: false, error: "payload_missing_user" };
  const row = await deps.rowByClerkId(userId);
  if (!row) return { status: "unmatched", changed: false };
  deps.after(() => deps.capture("auth_session_started", {}, row.ref));
  return { status: "applied", changed: false, userId: row.id, userRef: row.ref };
}
