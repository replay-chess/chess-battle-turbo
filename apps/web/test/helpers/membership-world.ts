// The world of the P10 membership integration tests (phase-10 plan §12.2 billing-*, subscription-pause, the billing
// webhook): a real Postgres after every migration, real route handlers through route(), and the provider reached through
// the real registry seam (lib/billing/providers `billingProvider()`) with the in-memory adapter installed
// (lib/billing/providers/memory via setBillingProviderForTests) — the only fake is the outside party itself, and it
// holds the provider's state, records every call (the spy) and signs webhook deliveries. Users get their billing rows
// from the product's own writer (`applySubscriptionSnapshot`, the compare-and-set the webhook uses) on a subscription
// the provider holds too. The viewer of a route call is read from the database with the viewer statement
// (VIEWER_BY_ID_SQL), so the membership view is derived from real columns. Recording fakes only for the socket emit, the
// worker kick, Clerk's claims (route deps' `syncClaims`) and PostHog. Never imported by app code. Local Postgres only.
import { randomUUID } from "node:crypto";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { createMemoryProvider } from "@/lib/billing/providers/memory";
import type { BillingEvent, BillingStatus, OrderSnapshot, SubscriptionSnapshot } from "@/lib/billing/providers/types";
import { billingWorld, primeEnv, PRODUCTS, ROUTE_ENV, signedDelivery, TEST_URL } from "./billing-world";
import { installTestDeps, noParams, request, type Recorded } from "./route-harness";

export { TEST_URL };

const DAY = 86_400_000;

export type MemberRow = { id: bigint; ref: string; googleId: string; email: string; customerId: string; subscriptionId: string; orderId: string };

export async function membershipWorld() {
  primeEnv();
  Object.assign(process.env, {
    NEXT_PUBLIC_SITE_URL: "http://localhost:4000",
    PAUSE_MODE: "defer",
    // BIL-15 reads the flag through lib/flags (the test-hook override); the P10 route gates use the profile seam below.
    FLAGS_OVERRIDE: `${process.env.FLAGS_OVERRIDE ?? ""},account-v3:on`.replace(/^,/, ""),
  });
  const provider = createMemoryProvider({ now: new Date() });
  const world = billingWorld();
  const { setBillingProviderForTests } = await import("@/lib/billing/providers");
  const { setEntitlementEmitTransport } = await import("@/lib/billing/emit");
  const { setKickTransport } = await import("@/lib/services/analysis/kick");
  const { setMembershipEventSink } = await import("@/lib/billing/membership-events.server");
  const { setBillingEventSink } = await import("@/lib/billing/server-events");
  const { setAccountV3Flag } = await import("@/lib/services/profile");
  const { setAccountV3Check } = await import("@/lib/notify/dispatch-policy.server");
  const emits: { event: string; targets: { userRef: string }[]; data: Record<string, unknown> }[] = [];
  const kicks: unknown[] = [];
  const events: { event: string; props: Record<string, unknown>; who: string }[] = [];
  let flag = true;
  const restores = [
    setBillingProviderForTests(provider),
    setEntitlementEmitTransport((async (_u: string | URL | Request, init?: RequestInit) => {
      emits.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ data: { delivered: 1 } }), { status: 200 });
    }) as typeof fetch),
    setKickTransport(async (_u, init) => {
      kicks.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 202 });
    }),
    setMembershipEventSink((event, props, who) => void events.push({ event, props, who })),
    setBillingEventSink(() => undefined),
    setAccountV3Flag(async () => flag),
    setAccountV3Check(async () => flag),
  ];

  const products = PRODUCTS;
  const id = (prefix: string) => `${prefix}_int_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

  /**
   * A member whose subscription (and its first order) lives at the provider and whose users row was written by the
   * compare-and-set from that same subscription (the provider's object time as the event time).
   */
  async function member(over: {
    plan?: "monthly" | "yearly";
    status?: BillingStatus;
    periodEndDays?: number;
    trialDays?: number;
    cancel?: boolean;
    createdDaysAgo?: number;
  } = {}): Promise<MemberRow> {
    const u = await world.makeUser();
    const customerId = id("cus");
    const subscriptionId = id("sub");
    const orderId = id("ord");
    const now = Date.now();
    const plan = over.plan ?? "monthly";
    const createdAt = new Date(now - (over.createdDaysAgo ?? 40) * DAY);
    const status = over.status ?? "active";
    const currentPeriodEnd = new Date(now + (over.periodEndDays ?? 20) * DAY);
    const sub: SubscriptionSnapshot = {
      subscriptionId,
      customerId,
      customerRef: u.ref,
      customerEmail: u.email,
      productId: products[plan],
      status,
      providerStatus: over.trialDays ? "trialing" : status,
      currentPeriodEnd,
      currentPeriodStart: new Date(now - 10 * DAY),
      cancelAtPeriodEnd: over.cancel ?? false,
      createdAt,
      endedAt: null,
      interval: plan === "yearly" ? "year" : "month",
      trial: over.trialDays ? { start: createdAt, end: new Date(createdAt.getTime() + over.trialDays * DAY) } : null,
      scheduledChange: null,
      pausedAt: null,
      providerTime: new Date(now - 60_000),
      metadata: { userRef: u.ref },
    };
    const total = over.trialDays ? 0 : plan === "yearly" ? 5000 : 500;
    const order: OrderSnapshot = {
      orderId,
      customerId,
      customerRef: u.ref,
      customerEmail: u.email,
      productId: products[plan],
      subscriptionId,
      kind: "subscription_create",
      status: "paid",
      totalCents: total,
      taxCents: 0,
      netCents: total,
      refundedCents: 0,
      refundableCents: total,
      currency: "usd",
      createdAt: new Date(now - 10 * DAY),
      providerTime: new Date(now - 10 * DAY),
      metadata: {},
    };
    provider.state.customers.set(customerId, { customerId, customerRef: u.ref, email: u.email });
    provider.state.subscriptions.set(subscriptionId, sub);
    provider.state.orders.set(orderId, order);
    const { applySubscriptionSnapshot } = await import("@/lib/billing/entitlement");
    const out = await applySubscriptionSnapshot(sub, { source: "api", userId: u.id }, { afterApplied: () => undefined });
    if (out.status !== "applied") throw new Error(`member(): the snapshot was not applied (${out.status})`);
    return { id: u.id, ref: u.ref, googleId: u.googleId, email: u.email, customerId, subscriptionId, orderId };
  }

  /** The route viewer, read from the database with the viewer statement (the real billing columns). */
  async function viewerOf(userId: bigint, now = new Date()): Promise<Viewer> {
    const [{ readViewerRecordById, toViewer }, { getProductCatalog }] = await Promise.all([import("@/lib/auth/viewer"), import("@/lib/billing/products")]);
    const record = await readViewerRecordById(world.db as never, userId);
    if (!record) throw new Error("no viewer row");
    return toViewer(record, { now, paywallEnabled: true, catalog: getProductCatalog() });
  }

  async function call(
    handler: RouteHandler,
    viewer: Viewer | null,
    init: { method?: string; path: string; headers?: Record<string, string>; body?: unknown; now?: number; params?: Record<string, string> },
  ): Promise<{ res: Response; json: Record<string, unknown>; recorded: Recorded }> {
    const t = installTestDeps({ env: { ...ROUTE_ENV, ...process.env, ROUTE_VALIDATE_RESPONSES: "1" }, userId: viewer?.clerkUserId ?? null, viewer, clock: init.now ?? Date.now() });
    try {
      const headers: Record<string, string> = { ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers };
      const req = request(init.path, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body) });
      const res = await handler(req, noParams(init.params ?? {}));
      const text = res.headers.get("content-type")?.includes("json") ? await res.clone().text() : "";
      let json: Record<string, unknown> = {};
      try {
        json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        json = {};
      }
      for (let i = 0; i < t.recorded.afterTasks.length; i++) await t.recorded.afterTasks[i]!();
      return { res, json, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  /** A webhook delivery signed by the installed provider (see billing-world `signedDelivery`). */
  function signed(type: string, event: BillingEvent, opts: { id?: string; at?: Date } = {}) {
    return signedDelivery(provider, type, event, opts);
  }

  /** Provider calls since `mark` (the spy: which calls a route made). */
  function requestsSince(mark: number): { method: string; args: unknown[] }[] {
    return provider.state.calls.slice(mark);
  }

  async function teardown(): Promise<void> {
    for (const r of restores.reverse()) r();
    await world.teardown();
  }

  return {
    ...world,
    provider,
    state: provider.state,
    emits,
    kicks,
    events,
    products,
    member,
    viewerOf,
    call,
    signed,
    requestsSince,
    setFlag: (on: boolean) => void (flag = on),
    teardown,
  };
}

export type MembershipWorld = Awaited<ReturnType<typeof membershipWorld>>;

export function uuid(): string {
  return randomUUID();
}
