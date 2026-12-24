// NOTIFY_DISPATCH against a real Postgres (phase-10 plan §12.4 `notify-dispatch.test`, §12.3 `notifications-claim`
// and `email-budget`; §7.8, §8.11): the real dispatcher with the real web-push encryption and VAPID signing delivering
// to a local push service (testing/p10 startPushSink: the device keys decrypt what arrived, as a browser would) and the
// email dry-run transport (records, never sends). Rows are written by the worker's own producer statement
// (notify/rows insertNotificationsStatement), devices as the web's upsert writes them; members are real `users` rows.
// Runs as replay_worker when TEST_WORKER_DATABASE_URL is set (the grants of replay_worker.p10.sql). Each drain is
// scoped to this file's members (the test seam), so parallel files never take each other's rows.
//
//   push    201 → SENT (device failures 0, lastSuccessAt), the payload decrypts to the contract's PushPayload with a
//           click signature that verifies, ≤ 3 KB, no address; TEST reaches only its own device; 404/410 delete the
//           device; 500 → back-off with a future runAt and the drain re-armed at it; 5 consecutive failures disable it
//   email   bulk kinds carry List-Unsubscribe (+ One-Click) with a token that verifies, transactional kinds do not;
//           over the day's budget a bulk email waits 24 h while ACCOUNT still goes; a transactional email over 90 retries
//           in 1 h and reports; a 5xx retries in 60 s and gives the reservation back; a 4xx fails
//   rules   quiet hours defer to 08:00 local without using an attempt (TEST is never deferred); NOTIFY_SENDING=off →
//           SKIPPED "sending_off"; a cancelled trial's TRIAL_ENDING → SKIPPED "no_longer_trialing"
//   claim   two drains at once never claim the same row (FOR UPDATE SKIP LOCKED); a future-dated row waits for its runAt
//   budget  20 concurrent bulk reservations at total 68 → exactly 2 admitted; transactional ones up to 90
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PushPayload } from "@repo/contracts/http/notifications";
import { verifyPushClick, verifyUnsubscribeToken } from "@repo/domain/notify/tokens";
import webpush from "web-push";
import { parseAccountSettings, type AccountSettings } from "../../config/env";
import { reserveEmailStatement } from "../../notify/budget";
import { RecordingProductEvents } from "../../obs/posthog";
import { insertNotificationsStatement, type NotificationInsert } from "../../notify/rows";
import { DryRunTransport, type DryRunRecord } from "../../notify/transport";
import { CompositePushSender } from "../../notify/sender";
import { WebPushSender, type PushDevice, type PushSender, type PushSendStatus } from "../../notify/webpush";
import { realClock } from "../../scheduler/clock";
import { RecordingEmitter } from "../../socket/emit";
import { jobContext, jobOutcome, setupP10Int, startPushSink, type PushSink, type SinkDevice } from "../../testing/p10";
import { makeUser, run, skipInt, type IntEnv, type TestUser } from "../../testing/pg";
import { notifyDispatchHandler } from "./dispatch";

const HOUR = 3_600_000;
const UNSUB = `unsub-${"u".repeat(40)}`;
const CLICK = `click-${"c".repeat(40)}`;
const vapid = webpush.generateVAPIDKeys();

function settings(over: Record<string, string> = {}): AccountSettings {
  return parseAccountSettings(
    {
      NOTIFY_SENDING: "on",
      EMAIL_TRANSPORT: "dry-run",
      WEB_APP_URL: "http://localhost:4000",
      UNSUBSCRIBE_SECRET: UNSUB,
      PUSH_CLICK_SECRET: CLICK,
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: "mailto:hello@playchess.tech",
      ...over,
    },
    "test",
  );
}

/** A fixed-offset zone where it is now between 23:00 and 02:59 (quiet), or 12:00-14:59 (not quiet). */
function zoneAtLocalHour(quiet: boolean): string {
  for (let off = -12; off <= 14; off++) {
    const tz = off === 0 ? "Etc/GMT" : `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;
    const h = (new Date().getUTCHours() + off + 24) % 24;
    if (quiet ? h >= 23 || h < 3 : h >= 12 && h < 15) return tz;
  }
  throw new Error("no zone");
}

describe("NOTIFY_DISPATCH (Postgres, local push service, dry-run email)", { skip: skipInt }, () => {
  let env: IntEnv;
  let sink: PushSink;
  const members: TestUser[] = [];
  let seq = 0;

  before(async () => {
    env = await setupP10Int("p10dispatch");
    sink = await startPushSink();
  });
  after(async () => {
    if (members.length) {
      await env.owner.query(`DELETE FROM notifications WHERE "userId" = ANY($1::bigint[])`, [members.map((m) => m.id)]);
      await env.owner.query(`DELETE FROM users WHERE id = ANY($1::bigint[])`, [members.map((m) => m.id)]);
    }
    await sink?.close();
    await env?.close();
  });

  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await env.owner.query<T>(sql, params)).rows;

  async function member(opts: { tz?: string; trial?: { cancelled: boolean } } = {}): Promise<TestUser> {
    const u = await makeUser(env.owner, "p10disp");
    members.push(u);
    await env.owner.query(
      `UPDATE users SET "subscriptionStatus" = 'active', "currentPeriodEnd" = now() + interval '20 days', "timeZone" = $2,
              "trialStartedAt" = CASE WHEN $3::boolean IS NULL THEN NULL ELSE now() - interval '5 days' END,
              "trialEndsAt" = CASE WHEN $3::boolean IS NULL THEN NULL ELSE now() + interval '2 days' END,
              "cancelAtPeriodEnd" = COALESCE($3::boolean, false), "planInterval" = 'month'
        WHERE id = $1`,
      [u.id, opts.tz ?? zoneAtLocalHour(false), opts.trial ? opts.trial.cancelled : null],
    );
    return u;
  }

  async function device(u: TestUser): Promise<SinkDevice & { ref: string }> {
    const d = sink.device();
    const ref = `cpd${run}${String(++seq).padStart(4, "0")}`.slice(0, 25);
    await env.owner.query(
      `INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, p256dh, auth, platform, "createdAt")
       VALUES ($1, $2, $3, $4, $5, 'desktop', now() AT TIME ZONE 'UTC')`,
      [ref, u.id, d.endpoint, d.p256dh, d.auth],
    );
    return { ...d, ref };
  }

  async function notify(u: TestUser, row: Partial<NotificationInsert> & Pick<NotificationInsert, "kind">): Promise<{ id: string; ref: string }> {
    const full: NotificationInsert = {
      userId: u.id,
      dedupeKey: `t:${run}:${++seq}`,
      title: "ReplayChess",
      body: "6 mistakes are due. About 4 minutes.",
      url: "/train",
      data: null,
      runAt: new Date(Date.now() - 1_000),
      pushStatus: "PENDING",
      emailStatus: "SKIPPED",
      ...row,
    };
    const rows = await env.db.query(insertNotificationsStatement([full], Date.now()));
    return { id: String(rows[0]!.id), ref: String(rows[0]!.ref) };
  }

  /** An app install, as the web's upsertDeviceSql writes it. */
  async function appDevice(u: TestUser, transport: "apns" | "fcm"): Promise<{ ref: string; endpoint: string }> {
    const ref = `cpd${run}${String(++seq).padStart(4, "0")}`.slice(0, 25);
    const endpoint = transport === "apns" ? `apns:sandbox:${randomBytes(32).toString("hex")}` : `fcm:${randomBytes(48).toString("base64url")}`;
    await env.owner.query(
      `INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, transport, "apnsEnv", "appId", "deviceId", "appVersion", platform, "createdAt")
       VALUES ($1, $2, $3, $4, $5, 'tech.playchess.app', $6, '1.0.0', $7, now() AT TIME ZONE 'UTC')`,
      [ref, u.id, endpoint, transport, transport === "apns" ? "sandbox" : null, randomUUID(), transport === "apns" ? "ios_app" : "android_app"],
    );
    return { ref, endpoint };
  }

  async function drain(scope: TestUser[], opts: { settings?: AccountSettings; transport?: DryRunTransport; online?: Set<string>; push?: PushSender } = {}) {
    const s = opts.settings ?? settings();
    const transport = opts.transport ?? new DryRunTransport();
    const events = new RecordingProductEvents();
    const online = opts.online;
    const handler = notifyDispatchHandler(
      { settings: s, events, ...(online ? { online: async (refs: readonly string[]) => new Set(refs.filter((r) => online.has(r))) } : {}) },
      {
        transport,
        push: opts.push ?? new WebPushSender({ vapid: s.vapid!, pushClickSecret: s.pushClickSecret!, appEnv: "test" }),
        scopeUserIds: scope.map((m) => m.id),
      },
    );
    const { ctx, jobId, telemetry } = await jobContext(env, "NOTIFY_DISPATCH", { v: 1, minute: new Date().toISOString().slice(0, 16) }, { clock: realClock(), emitter: new RecordingEmitter() });
    assert.equal(await handler.run(ctx), "done");
    return { outcome: await jobOutcome(env, jobId), transport, telemetry, events };
  }

  const row = async (id: string) =>
    (
      await q<{ pushStatus: string; emailStatus: string; attempts: number; lastError: string | null; runAtMs: number; sentAt: Date | null; data: Record<string, unknown> | null }>(
        `SELECT "pushStatus"::text AS "pushStatus", "emailStatus"::text AS "emailStatus", attempts, "lastError",
                (extract(epoch FROM "runAt") * 1000)::float8 AS "runAtMs", "sentAt", data FROM notifications WHERE id = $1`,
        [id],
      )
    )[0]!;
  const deviceRow = async (ref: string) =>
    (await q<{ failures: number; lastSuccessAt: Date | null; disabledAt: Date | null }>(`SELECT failures, "lastSuccessAt", "disabledAt" FROM push_subscriptions WHERE "referenceId" = $1`, [ref]))[0] ?? null;

  it("push 201 → SENT: the decrypted payload is the contract's, signed, small, address-free; TEST reaches only its device", async () => {
    const u = await member();
    const a = await device(u);
    const b = await device(u);
    const t = await notify(u, { kind: "TEST", title: "ReplayChess", body: "Notifications are on.", data: { subscriptionRef: a.ref } });
    const { outcome, events } = await drain([u]);
    assert.equal(outcome.status, "DONE");
    assert.equal(outcome.result?.pushSent, 1);
    // Plan §10.1: one `notification_sent` (server event, the member's ref, a registered shape) for the medium that went.
    assert.deepEqual(events.refused, []);
    assert.deepEqual(
      events.events.map((e) => [e.event, e.distinctId, e.props.kind, e.props.channel, typeof e.props.lagSec]),
      [["notification_sent", u.ref, "TEST", "push", "number"]],
    );
    assert.ok((events.events[0]!.props.lagSec as number) <= 60, "sent within a minute of its runAt");
    const r = await row(t.id);
    assert.equal(r.pushStatus, "SENT");
    assert.ok(r.sentAt);
    assert.equal(sink.received(b.token).length, 0, "the TEST push goes to the asking device only");
    const [msg] = sink.received(a.token);
    assert.ok(msg);
    assert.equal(msg.status, 201);
    assert.equal(msg.headers.ttl, "60");
    assert.equal(msg.headers.topic, "TEST");
    assert.equal(msg.headers.urgency, "normal");
    assert.equal(msg.headers["content-encoding"], "aes128gcm");
    assert.match(msg.headers.authorization ?? "", /^vapid t=/);
    assert.ok(msg.bytes <= 4_096);
    const payload = PushPayload.parse(msg.payload);
    assert.equal(payload.id, t.ref);
    assert.ok(verifyPushClick(payload.id, payload.sig, CLICK), "the click signature verifies with PUSH_CLICK_SECRET");
    assert.ok(!JSON.stringify(payload).includes("@"), "no address in a push payload");
    assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= 3_072);
    const dev = await deviceRow(a.ref);
    assert.equal(dev?.failures, 0);
    assert.ok(dev?.lastSuccessAt);
  });

  it("404 and 410 delete the device; with no device left the push FAILED", async () => {
    const u = await member();
    const a = await device(u);
    const b = await device(u);
    sink.answer(a.token, 410);
    sink.answer(b.token, 404);
    const n = await notify(u, { kind: "MISTAKES_DUE" });
    const { events } = await drain([u]);
    assert.deepEqual(
      events.events.map((e) => [e.event, e.props.kind, e.props.channel]),
      [["notification_failed", "MISTAKES_DUE", "push"]],
    );
    assert.match(String(events.events[0]!.props.code), /^gone_41|^gone_404/);
    assert.equal(await deviceRow(a.ref), null);
    assert.equal(await deviceRow(b.ref), null);
    const r = await row(n.id);
    assert.equal(r.pushStatus, "FAILED");
    assert.match(r.lastError ?? "", /gone_41|gone_404/);
  });

  it("500 → back-off with a future runAt and the drain re-armed there; 5 consecutive failures disable the device", async () => {
    const u = await member();
    const d = await device(u);
    const first = await notify(u, { kind: "MISTAKES_DUE" });
    sink.answer(d.token, 500);
    await drain([u]);
    const r = await row(first.id);
    assert.equal(r.pushStatus, "PENDING");
    assert.equal(r.attempts, 1);
    assert.ok(r.runAtMs > Date.now() + 30_000 && r.runAtMs < Date.now() + 120_000, "retry in about 60 s");
    const rearm = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${env.schema}.jobs WHERE kind = 'NOTIFY_DISPATCH' AND status = 'QUEUED' AND "runAt" >= to_timestamp($1 / 1000.0) AT TIME ZONE 'UTC'`,
      [r.runAtMs - 60_000],
    );
    assert.ok(rearm[0]!.n >= 1, "a drain row waits at the retry");
    assert.equal((await deviceRow(d.ref))?.failures, 1);
    for (let i = 2; i <= 5; i++) {
      await notify(u, { kind: "MISTAKES_DUE" });
      sink.answer(d.token, 500);
      await drain([u]);
      assert.equal((await deviceRow(d.ref))?.failures, i);
    }
    assert.ok((await deviceRow(d.ref))?.disabledAt, "disabled after 5 consecutive failures");
    // A disabled device gets nothing more: the next push finds no device.
    const later = await notify(u, { kind: "MISTAKES_DUE" });
    const before = sink.received(d.token).length;
    await drain([u]);
    assert.equal(sink.received(d.token).length, before);
    assert.equal((await row(later.id)).pushStatus, "SKIPPED");
  });

  it("app devices: each transport's sender gets its row; a transport without keys is left alone; a dead token is deleted", async () => {
    const u = await member();
    const web = await device(u);
    const ios = await appDevice(u, "apns");
    const android = await appDevice(u, "fcm");
    const sent: PushDevice[] = [];
    const answers = new Map<string, PushSendStatus>();
    const fake: PushSender = { send: async (d) => (sent.push(d), answers.get(d.endpoint) ?? { status: 200 }) };
    const web200 = new WebPushSender({ vapid: settings().vapid!, pushClickSecret: CLICK, appEnv: "test" });

    // No FCM keys here: the browser and the iPhone get it, the Android row is untouched.
    const noFcm = new CompositePushSender({ webpush: web200, apns: fake });
    const n = await notify(u, { kind: "MISTAKES_DUE" });
    await drain([u], { push: noFcm });
    assert.equal((await row(n.id)).pushStatus, "SENT");
    assert.equal(sink.received(web.token).length, 1);
    assert.deepEqual(sent.map(({ endpoint, transport, apnsEnv, appId, p256dh }) => ({ endpoint, transport, apnsEnv, appId, p256dh })), [
      { endpoint: ios.endpoint, transport: "apns", apnsEnv: "sandbox", appId: "tech.playchess.app", p256dh: null },
    ]);
    assert.ok((await deviceRow(ios.ref))!.lastSuccessAt);
    assert.deepEqual(await deviceRow(android.ref), { failures: 0, lastSuccessAt: null, disabledAt: null });

    // "Send a test" to a phone this worker has no keys for: skipped, not failed.
    const t = await notify(u, { kind: "TEST", data: { subscriptionRef: android.ref } });
    await drain([u], { push: noFcm });
    assert.deepEqual([(await row(t.id)).pushStatus, (await row(t.id)).lastError], ["SKIPPED", "push_not_configured"]);

    // A fault of our own is tried again and never counted against the device.
    const all = new CompositePushSender({ webpush: web200, apns: fake, fcm: fake });
    answers.set(android.endpoint, { status: null, error: "fcm_auth", ours: true });
    const o = await notify(u, { kind: "TEST", data: { subscriptionRef: android.ref } });
    await drain([u], { push: all });
    const waiting = await row(o.id);
    assert.deepEqual([waiting.pushStatus, waiting.lastError, waiting.attempts], ["PENDING", "push_fcm_auth", 1]);
    assert.ok(waiting.runAtMs > Date.now() + 4 * 60_000);
    assert.deepEqual(await deviceRow(android.ref), { failures: 0, lastSuccessAt: null, disabledAt: null });

    // Uninstalled apps: both rows go, the browser's stays.
    answers.set(android.endpoint, { status: 410 });
    answers.set(ios.endpoint, { status: 410 });
    const last = await notify(u, { kind: "MISTAKES_DUE" });
    const { outcome } = await drain([u], { push: all });
    assert.equal((await row(last.id)).pushStatus, "SENT", "the browser took it");
    assert.equal(outcome.result?.devicesDeleted, 2);
    assert.deepEqual([await deviceRow(ios.ref), await deviceRow(android.ref)], [null, null]);
    assert.ok(await deviceRow(web.ref));
  });

  it("an accepted challenge is pushed during quiet hours (the game is starting)", async () => {
    const u = await member({ tz: zoneAtLocalHour(true) });
    const d = await device(u);
    const c = await notify(u, { kind: "CHALLENGE", body: "Ava accepted your challenge. The game is starting.", url: "/play" });
    await drain([u]);
    assert.equal((await row(c.id)).pushStatus, "SENT");
    assert.equal(sink.received(d.token).length, 1);
  });

  it("quiet hours defer to 08:00 local without an attempt; TEST is never deferred", async () => {
    const tz = zoneAtLocalHour(true);
    const u = await member({ tz });
    const d = await device(u);
    const reminder = await notify(u, { kind: "MISTAKES_DUE" });
    const test = await notify(u, { kind: "TEST", data: { subscriptionRef: d.ref } });
    await drain([u]);
    const r = await row(reminder.id);
    assert.equal(r.pushStatus, "PENDING");
    assert.equal(r.attempts, 0);
    assert.equal(r.lastError, "quiet_hours");
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(r.runAtMs));
    assert.equal(local, "08:00");
    assert.ok(r.runAtMs > Date.now());
    assert.equal((await row(test.id)).pushStatus, "SENT");
    assert.equal(sink.received(d.token).length, 1, "only the TEST push");
  });

  it("NOTIFY_SENDING=off → every pending medium SKIPPED sending_off; a cancelled trial's TRIAL_ENDING → no_longer_trialing", async () => {
    const u = await member();
    await device(u);
    const n = await notify(u, { kind: "MISTAKES_DUE", emailStatus: "PENDING" });
    await drain([u], { settings: settings({ NOTIFY_SENDING: "off" }) });
    const r = await row(n.id);
    assert.deepEqual([r.pushStatus, r.emailStatus, r.lastError], ["SKIPPED", "SKIPPED", "sending_off; sending_off"]);

    const t = await member({ trial: { cancelled: true } });
    const tn = await notify(t, { kind: "TRIAL_ENDING", pushStatus: "SKIPPED", emailStatus: "PENDING", title: "Your trial ends on 4 Dec 2026", url: "/settings/membership" });
    const transport = new DryRunTransport();
    await drain([t], { transport });
    const tr = await row(tn.id);
    assert.equal(tr.emailStatus, "SKIPPED");
    assert.equal(tr.lastError, "no_longer_trialing");
    assert.equal(transport.sent.length, 0);

    const live = await member({ trial: { cancelled: false } });
    const ln = await notify(live, { kind: "TRIAL_ENDING", pushStatus: "SKIPPED", emailStatus: "PENDING", title: "Your trial ends on 4 Dec 2026", body: "On 4 Dec 2026 we charge $4.99 for Coaching unless you cancel.", url: "/settings/membership" });
    await drain([live], { transport });
    assert.equal((await row(ln.id)).emailStatus, "SENT");
    assert.equal(transport.sent.at(-1)?.headers["List-Unsubscribe"], undefined, "transactional: no List-Unsubscribe");
  });

  // verify-1 M7 (plan §8.11): REVIEW_READY only for a member with no live socket (the socket's /internal/presence).
  it("REVIEW_READY: a member on the site (live socket) is SKIPPED online; an absent one gets the push", async () => {
    const here = await member();
    const away = await member();
    await device(here);
    await device(away);
    const hn = await notify(here, { kind: "REVIEW_READY", title: "Your review is ready", url: "/review/cg1" });
    const an = await notify(away, { kind: "REVIEW_READY", title: "Your review is ready", url: "/review/cg2" });
    const { telemetry } = await drain([here, away], { online: new Set([here.ref]) });
    const h = await row(hn.id);
    assert.deepEqual([h.pushStatus, h.lastError], ["SKIPPED", "online"]);
    assert.equal((await row(an.id)).pushStatus, "SENT");
    // verify-1 M10 (plan §10.2): the drain's metrics.
    const results = telemetry.metrics.filter((m) => m.name === "notify.push.result").map((m) => m.attributes.status).sort();
    assert.deepEqual(results, ["sent", "skipped"]);
    assert.equal(telemetry.metrics.filter((m) => m.name === "notify.lag_s").length, 1);
    assert.equal(telemetry.metrics.find((m) => m.name === "notify.queue.depth")?.value, 2);
  });

  // verify-2 M5 (plan §8.11 is an OR): an analysis that took over 2 minutes (`data.longWait`) is sent even to a member
  // who is on the site; the socket is not asked for it.
  it("REVIEW_READY after a long wait: sent to a member on the site too", async () => {
    const here = await member();
    await device(here);
    const n = await notify(here, { kind: "REVIEW_READY", title: "Your review is ready", url: "/review/cg3", data: { gameRef: "cg3", longWait: true } });
    await drain([here], { online: new Set([here.ref]) });
    assert.equal((await row(n.id)).pushStatus, "SENT");
  });

  it("email: bulk kinds carry the one-click headers with a verifying token; transactional kinds do not; recorded in data.email", async () => {
    const u = await member();
    const bulk = await notify(u, { kind: "MISTAKES_DUE", pushStatus: "SKIPPED", emailStatus: "PENDING", data: { due: 6 } });
    const account = await notify(u, { kind: "ACCOUNT", pushStatus: "SKIPPED", emailStatus: "PENDING", title: "Your data is ready", body: "x", url: "/settings/account?export=ready", data: { template: "export_ready" } });
    const transport = new DryRunTransport();
    await drain([u], { transport });
    const b = await row(bulk.id);
    assert.equal(b.emailStatus, "SENT");
    const rec = b.data?.email as DryRunRecord;
    assert.equal(rec.transport, "dry-run");
    assert.equal(rec.subject, "6 mistakes are due today");
    assert.equal(rec.to, "p1***@test.invalid", "the record keeps a masked address only");
    const lu = rec.headers["List-Unsubscribe"]!;
    const token = /\/api\/email\/unsubscribe\?t=([A-Za-z0-9_.-]+)>/.exec(lu)?.[1];
    assert.ok(token && lu.startsWith("<http://localhost:4000/api/email/unsubscribe?t=") && lu.includes("<mailto:unsubscribe@playchess.tech"));
    assert.equal(rec.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    const v = verifyUnsubscribeToken(token, UNSUB, new Date());
    assert.ok(v.ok && v.kind === "mistakes_due" && v.userRef === u.ref);
    assert.match(rec.text, /http:\/\/localhost:4000\/train/);
    assert.ok(!rec.text.includes(`@test.invalid`), "no address in the body");
    const a = await row(account.id);
    assert.equal(a.emailStatus, "SENT");
    const arec = a.data?.email as DryRunRecord;
    assert.equal(arec.subject, "Your ReplayChess data is ready");
    assert.deepEqual(arec.headers, {});
  });

  it("budget: over the bulk 70 a bulk email waits 24 h while ACCOUNT still goes; over 90 a transactional email retries in 1 h and reports", async () => {
    const u = await member();
    await env.owner.query(`DELETE FROM ${env.schema}.email_budget_days`);
    await env.owner.query(`INSERT INTO ${env.schema}.email_budget_days (day, total, bulk) VALUES ((now() AT TIME ZONE 'UTC')::date, 70, 70)`);
    const weekly = await notify(u, { kind: "WEEKLY_PROGRESS", pushStatus: "SKIPPED", emailStatus: "PENDING", data: { games: 3 } });
    const account = await notify(u, { kind: "ACCOUNT", pushStatus: "SKIPPED", emailStatus: "PENDING", data: { template: "export_failed" } });
    await drain([u]);
    const w = await row(weekly.id);
    assert.equal(w.emailStatus, "PENDING");
    assert.equal(w.lastError, "email_budget_day");
    assert.ok(Math.abs(w.runAtMs - (Date.now() + 24 * HOUR)) < 5 * 60_000, "deferred about 24 h");
    assert.equal((await row(account.id)).emailStatus, "SENT");
    assert.equal((await q<{ total: number }>(`SELECT total FROM ${env.schema}.email_budget_days`))[0]!.total, 71);

    await env.owner.query(`UPDATE ${env.schema}.email_budget_days SET total = 90`);
    const late = await notify(u, { kind: "PAYMENT_FAILED", pushStatus: "SKIPPED", emailStatus: "PENDING", url: "/settings/membership" });
    const { telemetry } = await drain([u]);
    const l = await row(late.id);
    assert.equal(l.emailStatus, "PENDING");
    assert.equal(l.lastError, "email_budget_transactional");
    assert.ok(Math.abs(l.runAtMs - (Date.now() + HOUR)) < 5 * 60_000, "retried in about 1 h");
    assert.equal(telemetry.exceptions.length, 1, "a transactional email over budget is reported");
  });

  it("email transport: a 5xx retries in 60 s and gives the reservation back; a 4xx fails", async () => {
    const u = await member();
    await env.owner.query(`DELETE FROM ${env.schema}.email_budget_days`);
    const transport = new DryRunTransport();
    transport.failNext = { count: 1, retryable: true };
    const n = await notify(u, { kind: "ACCOUNT", pushStatus: "SKIPPED", emailStatus: "PENDING", data: { template: "email_changed" } });
    await drain([u], { transport });
    const r = await row(n.id);
    assert.equal(r.emailStatus, "PENDING");
    assert.ok(r.runAtMs > Date.now() + 30_000 && r.runAtMs < Date.now() + 120_000);
    assert.equal((await q<{ total: number }>(`SELECT total FROM ${env.schema}.email_budget_days`))[0]!.total, 0, "the reservation was given back");
    transport.failNext = { count: 1, retryable: false };
    const m = await notify(u, { kind: "ACCOUNT", pushStatus: "SKIPPED", emailStatus: "PENDING", data: { template: "email_changed" } });
    await drain([u], { transport });
    assert.equal((await row(m.id)).emailStatus, "FAILED");
  });

  it("claim: two drains at once never take the same row (SKIP LOCKED)", async () => {
    const us = [await member(), await member(), await member()];
    const devices = await Promise.all(us.map((u) => device(u)));
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push((await notify(us[i % 3]!, { kind: "MISTAKES_DUE" })).id);
    await Promise.all([drain(us), drain(us)]);
    const got = devices.flatMap((d) => sink.received(d.token)).map((m) => (m.payload as { id: string }).id);
    assert.equal(got.length, 30, "every row sent once");
    assert.equal(new Set(got).size, 30, "no row sent twice");
    const statuses = await q<{ s: string; n: number }>(`SELECT "pushStatus"::text AS s, count(*)::int AS n FROM notifications WHERE id = ANY($1::bigint[]) GROUP BY 1`, [ids]);
    assert.deepEqual(statuses, [{ s: "SENT", n: 30 }]);
  });

  it("claim: a future-dated row (a deferred runAt) is not taken before its time, and is once it is due", async () => {
    const u = await member();
    const d = await device(u);
    const later = await notify(u, { kind: "MISTAKES_DUE", runAt: new Date(Date.now() + 3_600_000) });
    const now = await notify(u, { kind: "MISTAKES_DUE" });
    await drain([u]);
    assert.deepEqual(sink.received(d.token).map((m) => (m.payload as { id: string }).id), [now.ref]);
    const waiting = await row(later.id);
    assert.deepEqual([waiting.pushStatus, waiting.attempts], ["PENDING", 0], "untouched: no lease, no attempt");
    await env.owner.query(`UPDATE notifications SET "runAt" = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE id = $1`, [later.id]);
    await drain([u]);
    assert.deepEqual(sink.received(d.token).map((m) => (m.payload as { id: string }).id), [now.ref, later.ref]);
    assert.equal((await row(later.id)).pushStatus, "SENT");
  });

  it("budget reservations: 20 concurrent bulk at total 68 → exactly 2 admitted; transactional up to 90 (a logged table)", async () => {
    await env.owner.query(`DELETE FROM ${env.schema}.email_budget_days`);
    await env.owner.query(`INSERT INTO ${env.schema}.email_budget_days (day, total, bulk) VALUES ((now() AT TIME ZONE 'UTC')::date, 68, 68)`);
    const results = await Promise.all(Array.from({ length: 20 }, () => env.db.query(reserveEmailStatement(true))));
    assert.equal(results.filter((r) => r.length > 0).length, 2);
    const tx = await Promise.all(Array.from({ length: 25 }, () => env.db.query(reserveEmailStatement(false))));
    assert.equal(tx.filter((r) => r.length > 0).length, 20, "70 → 90");
    const [day] = await q<{ total: number; bulk: number; logged: boolean }>(
      `SELECT d.total, d.bulk, c.relpersistence = 'p' AS logged FROM ${env.schema}.email_budget_days d, pg_class c
        WHERE c.oid = 'public.email_budget_days'::regclass`,
    );
    assert.deepEqual(day, { total: 90, bulk: 70, logged: true });
  });
});
