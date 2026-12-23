// The fake's webhook sender: Polar's delivery rules (polar-api-notes §11 "Delivery") reduced to what the e2e specs need.
//
//   - Each flow (a paid checkout, an API change, a lifecycle action) is a list of events built at once, each a snapshot of
//     its object at that instant. One envelope per event: {event_id, type, timestamp, organization_id,
//     external_organization_id, api_version, data}; a fresh `msg_…` webhook-id per event, the SAME id on a duplicate,
//     a replay or a redelivery (re-signed with that attempt's timestamp, as Polar does).
//   - Events of one customer go out one at a time, in order, after the flow's delay (Polar holds an event while an
//     earlier one to the endpoint is pending); other customers' flows run in parallel (parallel specs).
//   - A 5xx or an unreachable app is retried twice (1 s, then 2 s); a 2xx or 4xx is final (the app's 401/400 are
//     answers, not outages).
//   - Controls (per customer email, or global): shuffle, duplicate, outOfOrder, replay, wrongVersion, webhook: false.
//
// The secret is POLAR_WEBHOOK_SECRET of the fake's own environment, read per delivery (playwright.config.ts gives the
// fake and the web the same per-run value); without one nothing is sent and the record keeps status null.
import { randomUUID } from "node:crypto";
import { FAKE_API_VERSION, FAKE_ORGANIZATION_ID } from "./catalog";
import { newWebhookId, signedHeaders } from "./signer";
import type { DeliveryRecord, FakeControl, Json, PolarFakeState } from "./state";

export type FlowEvent = { type: string; data: Json };

export type DeliveryContext = {
  state: PolarFakeState;
  /** The app's origin (webhooks go to `${web}/api/webhook/billing`). */
  web: string;
  /** The endpoint secret; default: process.env.POLAR_WEBHOOK_SECRET at the time of each attempt. */
  secret?: () => string | undefined;
  fetchImpl?: typeof fetch;
  /** Waits between retries (tests shorten them). */
  retryDelaysMs?: readonly number[];
};

export const WEBHOOK_PATH = "/api/webhook/billing";
const DEFAULT_RETRY_DELAYS_MS = [1_000, 2_000] as const;
const OLD_API_VERSION = "2026-04"; // a version the app does not read (2026-10 is read too, as the CLI forwarder sends it)

export type Flow = {
  id: string;
  customerId: string | null;
  email: string | null;
  events: FlowEvent[];
  /** Wait before the first delivery. */
  delayMs: number;
  /** Runs right before the first event goes out (pendingUntilWebhook: the REST API shows the objects from then on). */
  onDeliveryStart?: () => void;
  /** Do not wait behind the customer's queued flows (a failure that replaces a held flow). */
  jump?: boolean;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function secretOf(ctx: DeliveryContext): string | undefined {
  return (ctx.secret ?? (() => process.env.POLAR_WEBHOOK_SECRET))()?.trim() || undefined;
}

/** Applies the order controls to a flow's planned records (pure apart from Math.random for `shuffle`). */
export function planOrder<T extends { data: Json }>(events: T[], control: Pick<FakeControl, "shuffle" | "outOfOrder" | "duplicate">): T[] {
  let out = [...events];
  if (control.outOfOrder && out.length >= 2) {
    // Two DIFFERENT versions of one object (another modified_at), a subscription first, when the flow has them (the
    // older must read as stale), else the first two events.
    let i = 0;
    let j = 1;
    const pairs: [number, number, boolean][] = [];
    for (let a = 0; a < out.length; a++) {
      for (let b = a + 1; b < out.length; b++) {
        const x = out[a]!.data;
        const y = out[b]!.data;
        if (x.id && x.id === y.id && x.modified_at !== y.modified_at) pairs.push([a, b, typeof x.status === "string" && "current_period_end" in x]);
      }
    }
    const pick = pairs.find((p) => p[2]) ?? pairs[0];
    if (pick) [i, j] = [pick[0], pick[1]];
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  if (control.shuffle) {
    for (let k = out.length - 1; k > 0; k--) {
      const r = Math.floor(Math.random() * (k + 1));
      [out[k], out[r]] = [out[r]!, out[k]!];
    }
  }
  if (control.duplicate) out = out.flatMap((e) => [e, e]);
  return out;
}

/** The envelope of one event (Polar 2027-01 webhook payload). */
export function envelope(type: string, data: Json, opts: { eventId?: string; at?: Date; apiVersion?: string } = {}): Json {
  return {
    event_id: opts.eventId ?? randomUUID(),
    type,
    timestamp: (opts.at ?? new Date()).toISOString(),
    organization_id: FAKE_ORGANIZATION_ID,
    external_organization_id: null,
    api_version: opts.apiVersion ?? FAKE_API_VERSION,
    data,
  };
}

/** One attempt of `record` (signed now); retried on 5xx / unreachable. Appends a log row per attempt. */
async function attempt(ctx: DeliveryContext, base: Omit<DeliveryRecord, "seq" | "status" | "at" | "attempt">): Promise<void> {
  const delays = ctx.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  for (let n = 0; n <= delays.length; n++) {
    const prior = ctx.state.deliveries.filter((d) => d.webhookId === base.webhookId).length;
    const row: DeliveryRecord = { ...base, seq: ++ctx.state.seq, attempt: prior + 1, status: null, at: Date.now() };
    ctx.state.deliveries.push(row);
    const secret = secretOf(ctx);
    if (!secret) return;
    try {
      const res = await (ctx.fetchImpl ?? fetch)(`${ctx.web}${WEBHOOK_PATH}`, {
        method: "POST",
        headers: signedHeaders(secret, base.body, { id: base.webhookId, apiVersion: base.apiVersion }),
        body: base.body,
        signal: AbortSignal.timeout(15_000),
      });
      row.status = res.status;
      await res.arrayBuffer().catch(() => undefined);
    } catch {
      row.status = 0;
    }
    if (row.status !== 0 && row.status < 500) return;
    if (n < delays.length) await sleep(delays[n]!);
  }
}

/** Queues a flow's deliveries behind the customer's earlier ones; resolves when they are done (tests await it). */
export function deliverFlow(ctx: DeliveryContext, flow: Flow): Promise<void> {
  const control = ctx.state.controlFor(flow.email);
  if (!control.webhook || flow.events.length === 0) {
    flow.onDeliveryStart?.();
    return Promise.resolve();
  }
  const apiVersion = control.wrongVersion ? OLD_API_VERSION : FAKE_API_VERSION;
  const at = new Date();
  const planned = flow.events.map((e) => ({
    data: e.data,
    type: e.type,
    webhookId: newWebhookId(),
    eventId: randomUUID(),
    body: JSON.stringify(envelope(e.type, e.data, { at, apiVersion })),
  }));
  const ordered = planOrder(planned, control);
  const key = flow.customerId ?? "-";
  const previous = flow.jump ? Promise.resolve() : (ctx.state.queues.get(key) ?? Promise.resolve());
  const run = previous.then(async () => {
    if (flow.delayMs > 0) await sleep(flow.delayMs);
    if (ctx.state.canceledFlows.has(flow.id)) return;
    // A forgotten customer (a pool user's next lease): its queued events never reach the app.
    if (flow.customerId && !ctx.state.customers.has(flow.customerId)) return;
    flow.onDeliveryStart?.();
    for (const e of ordered) {
      if (ctx.state.canceledFlows.has(flow.id)) return;
      await attempt(ctx, {
        webhookId: e.webhookId,
        eventId: e.eventId,
        type: e.type,
        objectId: typeof e.data.id === "string" ? e.data.id : null,
        customerId: flow.customerId,
        flowId: flow.id,
        email: flow.email?.toLowerCase() ?? null,
        apiVersion,
        body: e.body,
      });
    }
    if (control.replay !== false && ordered[0]) {
      const wait = typeof control.replay === "number" ? control.replay : 500;
      const first = ordered[0];
      // A later redelivery of an old event: same webhook-id, fresh timestamp (the app must answer `duplicate`).
      setTimeout(() => void redeliver(ctx, first.webhookId), wait);
    }
  });
  const settled = run.catch(() => undefined);
  if (!flow.jump) ctx.state.queues.set(key, settled);
  return settled;
}

/** Re-sends a logged delivery (same webhook-id and body, fresh timestamp and signature). False when unknown. */
export async function redeliver(ctx: DeliveryContext, webhookId: string): Promise<boolean> {
  const last = [...ctx.state.deliveries].reverse().find((d) => d.webhookId === webhookId);
  if (!last) return false;
  const base = { webhookId: last.webhookId, eventId: last.eventId, type: last.type, objectId: last.objectId, customerId: last.customerId, flowId: last.flowId, email: last.email, apiVersion: last.apiVersion, body: last.body };
  await attempt({ ...ctx, retryDelaysMs: [] }, base);
  return true;
}
