// The web's notification and milestone producers (phase-10 plan §7.5, §7.7, §7.8, §8.9, §8.11, §8.17). P10-WP4 (the
// payment webhook) and P10-WP5 (the Clerk webhook, the export request) call these; P10-WP3A's own routes call the
// challenge, test and milestone ones. Every producer:
//
//   - checks `account-v3` for THAT member (not the caller): flag off → nothing is written, `{ skipped: "flag_off" }`;
//   - is idempotent: the notification's `dedupeKey` is unique and the insert is `ON CONFLICT DO NOTHING` (a repeat
//     answers `{ created: false, skipped: "exists" }`); the milestone job is the one debounced row per member;
//   - writes the notification and its NOTIFY_DISPATCH drain row (`notify-drain:<minute>` at the row's runAt) in ONE
//     transaction, then wakes the worker with that runAt (`kickAt`, never throws; `after()` when the caller passes it);
//   - never stores an email address (the worker reads it through `notification_recipient_email(id)` at send time).
//
// Signatures (fixed on day 1 for WP4/WP5; documented in handback-P10-WP3A.md):
//   scheduleTrialEnding(db, { userId, trialEndsAt?, now }, opts?)              TRIAL_ENDING at trialEndsAt − 48 h (§8.17)
//   notifyPaymentFailed(db, { userId, paymentId, now }, opts?)                 PAYMENT_FAILED `payfail:<paymentId>`
//   notifyAccount(db, { userId, template, dedupeId, now, data? }, opts?)       ACCOUNT email (export_ready | export_failed |
//                                                                              email_changed) `account:<template>:<dedupeId>`
//   notifyChallengeAccepted(db, { creatorRef, byName, code, gameRef, now, creatorOnline? }, opts?)  CHALLENGE
//   createTestNotification(db, { userId, subscriptionRef, now }, opts?)        TEST to one device (ME-10b)
//   enqueueMilestones(db, { userId, trigger, now, silent? }, opts?)            MILESTONES_EVALUATE `ms:<userId>`
// `opts`: `{ after?(task) }` (run the kick after the response), `{ flagOn?: boolean }` (the caller already evaluated the
// flag for this member, e.g. the viewer's own route), `{ kick?: false }` (tests).
import { randomBytes } from "node:crypto";
import type { MilestoneTrigger } from "@repo/contracts/internal/jobs";
import type { NotificationKindName } from "@repo/contracts/http/notifications.plain";
import { Prisma, type PrismaClient } from "@repo/db";
import type { DeliveryStatusName } from "@repo/domain/notify/dispatch-rules";
import { TRIAL_PLAN_PRICES, trialEndingNotification } from "@repo/domain/notify/trial-ending";
import { accountV3On, loadNotifyUser, plannedDelivery, type NotifyUser } from "./dispatch-policy.server";
import { kickAt, milestonesJobSql, notifyDispatchJobSql, runJobSql, type RawQueryClient } from "./jobs.server";

/** A client that can run the producer's two statements in one transaction (the PrismaClient). */
export type ProducerDb = Pick<PrismaClient, "$transaction" | "$queryRaw">;

export type ProduceSkip = "flag_off" | "no_user" | "inactive" | "no_channel" | "exists" | "not_trialing" | "trial_over";

export interface ProduceResult {
  created: boolean;
  /** notifications."referenceId" (or the job id for enqueueMilestones). */
  ref: string | null;
  runAt: Date | null;
  skipped: ProduceSkip | null;
}

export interface ProduceOptions {
  /** Defer the worker kick to after the response (Next `after()` / `ctx.after`). Default: kick now. */
  after?: (task: () => unknown) => void;
  /** The flag was already evaluated for this member by the caller. */
  flagOn?: boolean;
  /** Skip the kick (scripts, tests that drive the worker themselves). */
  kick?: false;
}

const skip = (skipped: ProduceSkip): ProduceResult => ({ created: false, ref: null, runAt: null, skipped });

/** A cuid-shaped reference (`Ref`: c + 20-31 base36): the signed push click carries it. */
export function newNotificationRef(nowMs: number = Date.now()): string {
  const time = nowMs.toString(36).padStart(8, "0").slice(-8);
  let random = "";
  for (const b of randomBytes(16)) random += (b % 36).toString(36);
  return `c${time}${random}`;
}

export interface NotificationRow {
  userId: bigint;
  kind: NotificationKindName;
  dedupeKey: string;
  title: string;
  body: string;
  url: string | null;
  data: Record<string, unknown> | null;
  runAt: Date;
  pushStatus: DeliveryStatusName;
  emailStatus: DeliveryStatusName;
}

const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

export function insertNotificationSql(row: NotificationRow, ref: string, now: Date): Prisma.Sql {
  return Prisma.sql`INSERT INTO notifications ("referenceId", "userId", kind, "dedupeKey", title, body, url, data, "runAt", "pushStatus", "emailStatus", "createdAt")
  VALUES (${ref}, ${row.userId}, ${row.kind}::"NotificationKind", ${row.dedupeKey}::varchar(120), ${clip(row.title, 120)}, ${clip(row.body, 300)},
          ${row.url}, ${row.data === null ? null : JSON.stringify(row.data)}::jsonb, ${utc(row.runAt)},
          ${row.pushStatus}::"DeliveryStatus", ${row.emailStatus}::"DeliveryStatus", ${utc(now)})
  ON CONFLICT ("dedupeKey") DO NOTHING
  RETURNING "referenceId" AS ref`;
}

/** The notification and its drain row in one transaction, then the kick. */
export async function produceNotification(db: ProducerDb, row: NotificationRow, now: Date, opts: ProduceOptions = {}): Promise<ProduceResult> {
  const ref = newNotificationRef(now.getTime());
  const [inserted] = await db.$transaction([
    db.$queryRaw<{ ref: string }[]>(insertNotificationSql(row, ref, now)),
    db.$queryRaw<unknown[]>(notifyDispatchJobSql(row.runAt)),
  ]);
  if (inserted.length === 0) return skip("exists");
  if (opts.kick !== false) {
    const kick = () => kickAt(row.runAt, "notify");
    if (opts.after) opts.after(kick);
    else await kick();
  }
  return { created: true, ref: inserted[0]!.ref, runAt: row.runAt, skipped: null };
}

/** Loads the member and checks the flag; the reason when the producer must stop. */
async function gate(db: ProducerDb, userId: bigint, now: Date, opts: ProduceOptions): Promise<NotifyUser | ProduceSkip> {
  const user = await loadNotifyUser(db, userId, now);
  if (!user) return "no_user";
  if (!user.isActive) return "inactive";
  const on = opts.flagOn ?? (await accountV3On(user));
  return on ? user : "flag_off";
}

// ── TRIAL_ENDING (§8.17) ─────────────────────────────────────────────────────────────────────────────────────────
/**
 * The trial-ending reminder of one member: `runAt = trialEndsAt − 48 h` (now when that is already past and the trial
 * still runs). `trialEndsAt` defaults to the stored one. Price: yearly when the member switched during the trial.
 */
export async function scheduleTrialEnding(
  db: ProducerDb,
  input: { userId: bigint; trialEndsAt?: Date | null; now: Date },
  opts: ProduceOptions = {},
): Promise<ProduceResult> {
  const user = await gate(db, input.userId, input.now, opts);
  if (typeof user === "string") return skip(user);
  const trialEndsAt = input.trialEndsAt ?? user.trialEndsAt;
  if (!trialEndsAt || !user.trialStartedAt) return skip("not_trialing");
  if (trialEndsAt.getTime() <= input.now.getTime()) return skip("trial_over");
  if (user.cancelAtPeriodEnd) return skip("not_trialing");
  const yearly = user.scheduledPlanKey === "yearly" || user.planInterval === "year";
  const row = trialEndingNotification({
    userRef: user.ref,
    trialEndsAt,
    priceCents: TRIAL_PLAN_PRICES[yearly ? "yearly" : "monthly"],
    hasPushSubscription: user.hasDevice,
    timeZone: user.timeZone,
  });
  const runAt = row.runAt.getTime() < input.now.getTime() ? input.now : row.runAt;
  return produceNotification(
    db,
    {
      userId: user.id,
      kind: "TRIAL_ENDING",
      dedupeKey: row.dedupeKey,
      title: row.title,
      body: row.body,
      url: row.url,
      data: { trialEndsAt: trialEndsAt.toISOString(), plan: yearly ? "yearly" : "monthly" },
      runAt,
      pushStatus: row.pushStatus,
      emailStatus: row.emailStatus,
    },
    input.now,
    opts,
  );
}

// ── PAYMENT_FAILED (§7.5 payment.failed) ─────────────────────────────────────────────────────────────────────────
export async function notifyPaymentFailed(
  db: ProducerDb,
  input: { userId: bigint; paymentId: string; now: Date },
  opts: ProduceOptions = {},
): Promise<ProduceResult> {
  const user = await gate(db, input.userId, input.now, opts);
  if (typeof user === "string") return skip(user);
  const d = plannedDelivery("PAYMENT_FAILED", user);
  if (!d) return skip("no_channel");
  return produceNotification(
    db,
    {
      userId: user.id,
      kind: "PAYMENT_FAILED",
      dedupeKey: `payfail:${input.paymentId}`.slice(0, 120),
      title: "Your payment didn't go through",
      body: "We couldn't take the payment for Coaching. Update your payment method to keep your membership.",
      url: "/settings/membership",
      data: null,
      runAt: input.now,
      ...d,
    },
    input.now,
    opts,
  );
}

// ── ACCOUNT (export ready / failed, email changed) ──────────────────────────────────────────────────────────────
export const ACCOUNT_TEMPLATES = ["export_ready", "export_failed", "email_changed"] as const;
export type AccountTemplate = (typeof ACCOUNT_TEMPLATES)[number];

const ACCOUNT_COPY: Record<AccountTemplate, { title: string; body: string; url: string }> = {
  export_ready: { title: "Your data is ready", body: "The export you asked for is ready to download.", url: "/settings/account?export=ready" },
  export_failed: { title: "Your export didn't finish", body: "Something went wrong while building your data export.", url: "/settings/account" },
  email_changed: { title: "Your sign-in email was changed", body: "The email address you sign in with was changed.", url: "/settings/account" },
};

/**
 * An ACCOUNT email (email only, transactional, no quiet hours). `dedupeId` makes it one email per event (the export
 * ref, the Clerk event id). `data` carries template values (`expiresOn`), never an address. The deletion confirmation is
 * not here: the account is gone by then, ACCOUNT_PURGE sends it with the worker's `accountDeletedEmail`.
 */
export async function notifyAccount(
  db: ProducerDb,
  input: { userId: bigint; template: AccountTemplate; dedupeId: string; now: Date; data?: Record<string, string | number> },
  opts: ProduceOptions = {},
): Promise<ProduceResult> {
  const user = await gate(db, input.userId, input.now, opts);
  if (typeof user === "string") return skip(user);
  const copy = ACCOUNT_COPY[input.template];
  return produceNotification(
    db,
    {
      userId: user.id,
      kind: "ACCOUNT",
      dedupeKey: `account:${input.template}:${input.dedupeId}`.slice(0, 120),
      title: copy.title,
      body: copy.body,
      url: copy.url,
      data: { template: input.template, ...(input.data ?? {}) },
      runAt: input.now,
      pushStatus: "SKIPPED",
      emailStatus: "PENDING",
    },
    input.now,
    opts,
  );
}

// ── CHALLENGE (§8.11: P9's accept path notifies the link's creator) ─────────────────────────────────────────────
export async function notifyChallengeAccepted(
  db: ProducerDb,
  input: {
    creatorRef: string;
    byName: string;
    code: string;
    gameRef: string;
    now: Date;
    /** Whether the creator has a live socket; a function is asked only once the creator passed the gate (account-v3). */
    creatorOnline?: boolean | (() => Promise<boolean>);
  },
  opts: ProduceOptions = {},
): Promise<ProduceResult> {
  // The creator watching their link page hears `challenge:accepted` live; the notification is for the absent creator.
  if (input.creatorOnline === true) return skip("exists");
  const ids = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE "referenceId" = ${input.creatorRef}`);
  if (!ids[0]) return skip("no_user");
  const user = await gate(db, BigInt(ids[0].id), input.now, opts);
  if (typeof user === "string") return skip(user);
  // The socket is asked only for a creator P10 serves (verify-2 m11: no presence round trip with account-v3 off).
  if (typeof input.creatorOnline === "function" && (await input.creatorOnline())) return skip("exists");
  const d = plannedDelivery("CHALLENGE", user);
  if (!d) return skip("no_channel");
  const name = (input.byName.trim() || "Your friend").slice(0, 40);
  return produceNotification(
    db,
    {
      userId: user.id,
      kind: "CHALLENGE",
      dedupeKey: `challenge:${input.code}`.slice(0, 120),
      title: "Challenge accepted",
      body: `${name} accepted your challenge. The game is starting.`,
      url: `/game/${input.gameRef}`,
      data: { gameRef: input.gameRef },
      runAt: input.now,
      ...d,
    },
    input.now,
    opts,
  );
}

/**
 * P10's block rule on P9's accept (§7.4: "POST /api/challenges/{code}/accept adds the same check"): true when the
 * link's creator and the accepter block each other in either direction. One index read (user_blocks PK both ways).
 */
export async function challengeBlocked(db: RawQueryClient, code: string, accepterId: bigint): Promise<boolean> {
  const rows = await db.$queryRaw<{ blocked: boolean }[]>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM challenges c JOIN user_blocks b
        ON (b."blockerId" = c."creatorId" AND b."blockedId" = ${accepterId}) OR (b."blockerId" = ${accepterId} AND b."blockedId" = c."creatorId")
       WHERE c.code = ${code}) AS blocked`);
  return rows[0]?.blocked === true;
}

// ── TEST (ME-10b) ───────────────────────────────────────────────────────────────────────────────────────────────
/** One TEST push to one device (`test:<subRef>:<minute>`: a second press in the same minute is the same test). */
export async function createTestNotification(
  db: ProducerDb,
  input: { userId: bigint; subscriptionRef: string; now: Date },
  opts: ProduceOptions = {},
): Promise<ProduceResult> {
  const user = await gate(db, input.userId, input.now, opts);
  if (typeof user === "string") return skip(user);
  const minute = input.now.toISOString().slice(0, 16);
  return produceNotification(
    db,
    {
      userId: user.id,
      kind: "TEST",
      dedupeKey: `test:${input.subscriptionRef}:${minute}`,
      title: "ReplayChess",
      body: "Notifications are on. This is how your reminders will look.",
      url: "/train",
      data: { subscriptionRef: input.subscriptionRef },
      runAt: input.now,
      pushStatus: "PENDING",
      emailStatus: "SKIPPED",
    },
    input.now,
    opts,
  );
}

/** The TEST row of this subscription in this minute (a repeat press answers the same notification). */
export async function existingTestRef(db: RawQueryClient, subscriptionRef: string, now: Date): Promise<string | null> {
  const key = `test:${subscriptionRef}:${now.toISOString().slice(0, 16)}`;
  const rows = await db.$queryRaw<{ ref: string }[]>(Prisma.sql`SELECT "referenceId" AS ref FROM notifications WHERE "dedupeKey" = ${key}`);
  return rows[0]?.ref ?? null;
}

// ── MILESTONES_EVALUATE (§8.9 triggers on the web: session end; WP1/WP5 may add theirs) ──────────────────────────
export async function enqueueMilestones(
  db: ProducerDb,
  input: { userId: bigint; trigger: MilestoneTrigger; now: Date; silent?: boolean },
  opts: ProduceOptions = {},
): Promise<ProduceResult> {
  const user = await gate(db, input.userId, input.now, opts);
  if (typeof user === "string") return skip(user);
  const job = await runJobSql(db, milestonesJobSql(user.id, input.trigger, { now: input.now, ...(input.silent ? { silent: true } : {}) }));
  if (!job) return skip("exists");
  if (opts.kick !== false) {
    const kick = () => kickAt(job.runAt, "milestones");
    if (opts.after) opts.after(kick);
    else await kick();
  }
  return { created: job.created, ref: job.id.toString(), runAt: job.runAt, skipped: null };
}
