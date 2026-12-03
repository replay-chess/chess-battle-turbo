// The world of the P10 membership integration tests (phase-10 plan §12.2 billing-*, subscription-pause,
// webhook-dodo): a real Postgres after every migration, real route handlers through route(), and the provider reached
// through the REAL provider seam (lib/billing/dodo-api.ts, the dodopayments SDK) pointed at the in-process upstream mock
// (e2e/mocks/upstream-server.ts) — the only fake is the outside party itself. Users get their billing rows from the
// product's own writer (`applySubscriptionSnapshot`, the compare-and-set the webhook uses) on a subscription the mock
// holds too. The viewer of a route call is read from the database with the viewer statement (VIEWER_BY_ID_SQL), so the
// membership view is derived from real columns. Recording fakes only for the socket emit, the worker kick, Clerk's
// claims (route deps' `syncClaims`) and PostHog. Never imported by app code. Local Postgres only.
import type { AddressInfo } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { createUpstreamServer, type UpstreamState } from "@/e2e/mocks/upstream-server";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { billingWorld, primeEnv, ROUTE_ENV, TEST_URL } from "./billing-world";
import { installTestDeps, noParams, request, type Recorded } from "./route-harness";

export { TEST_URL };

export type MemberRow = { id: bigint; ref: string; googleId: string; email: string; customerId: string; subscriptionId: string };

export async function membershipWorld() {
  primeEnv();
  const { server, state } = createUpstreamServer({ web: "http://127.0.0.1:1" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  state.dodo.webhook = false; // the tests deliver signed webhooks to the route themselves
  Object.assign(process.env, {
    DODO_PAYMENTS_API_KEY: `test_${randomBytes(8).toString("hex")}`,
    DODO_API_BASE_URL: `http://127.0.0.1:${port}/dodo`,
    DODO_PAYMENTS_ENVIRONMENT: "test_mode",
    NEXT_PUBLIC_SITE_URL: "http://localhost:4000",
    PAUSE_MODE: "defer",
    // BIL-15 reads the flag through lib/flags (the test-hook override); the P10 route gates use the profile seam below.
    FLAGS_OVERRIDE: `${process.env.FLAGS_OVERRIDE ?? ""},account-v3:on`.replace(/^,/, ""),
  });
  const world = billingWorld();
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

  const products = { monthly: "pdt_int_monthly", yearly: "pdt_int_yearly" } as const;

  /**
   * A member whose subscription lives in the mock and whose users row was written by the compare-and-set from that
   * same subscription (the provider's object time as the event time).
   */
  async function member(over: {
    plan?: "monthly" | "yearly";
    status?: string;
    periodEndDays?: number;
    trialDays?: number;
    cancel?: boolean;
    createdDaysAgo?: number;
  } = {}): Promise<MemberRow> {
    const u = await world.makeUser();
    const customerId = `cus_int_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const subscriptionId = `sub_int_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const now = Date.now();
    const plan = over.plan ?? "monthly";
    const sub = {
      subscription_id: subscriptionId,
      product_id: products[plan],
      status: over.status ?? "active",
      next_billing_date: new Date(now + (over.periodEndDays ?? 20) * 86_400_000).toISOString(),
      previous_billing_date: new Date(now - 10 * 86_400_000).toISOString(),
      cancel_at_next_billing_date: over.cancel ?? false,
      created_at: new Date(now - (over.createdDaysAgo ?? 40) * 86_400_000).toISOString(),
      updated_at: new Date(now - 60_000).toISOString(),
      payment_frequency_interval: plan === "yearly" ? "Year" : "Month",
      trial_period_days: over.trialDays ?? 0,
      recurring_pre_tax_amount: plan === "yearly" ? 5000 : 499,
      currency: "USD",
      scheduled_change: null,
      customer: { customer_id: customerId, email: u.email },
      metadata: { clerkUserId: u.googleId },
    };
    state.subscriptions.set(subscriptionId, sub);
    state.customers.set(u.email.toLowerCase(), customerId);
    state.payments.push({
      payment_id: `pay_int_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      customer_id: customerId,
      subscription_id: subscriptionId,
      total_amount: over.trialDays ? 0 : plan === "yearly" ? 5000 : 499,
      currency: "USD",
      status: "succeeded",
      created_at: new Date(now - 10 * 86_400_000).toISOString(),
    });
    const { applySubscriptionSnapshot } = await import("@/lib/billing/entitlement");
    const { providerTimeOf } = await import("@/lib/billing/entitlement-rules");
    const out = await applySubscriptionSnapshot(sub as never, { source: "api", userId: u.id, eventTime: providerTimeOf(sub as never) }, { afterApplied: () => undefined } as never);
    if (out.status !== "applied") throw new Error(`member(): the snapshot was not applied (${out.status})`);
    return { id: u.id, ref: u.ref, googleId: u.googleId, email: u.email, customerId, subscriptionId };
  }

  /** The route viewer, read from the database with the viewer statement (the real billing columns). */
  async function viewerOf(id: bigint, now = new Date()): Promise<Viewer> {
    const [{ readViewerRecordById, toViewer }, { getProductCatalog }] = await Promise.all([import("@/lib/auth/viewer"), import("@/lib/billing/products")]);
    const record = await readViewerRecordById(world.db as never, id);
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

  /** Provider requests since `mark` (the spy: which calls a route made). */
  function requestsSince(mark: number): UpstreamState["requests"] {
    return state.requests.slice(mark);
  }

  async function teardown(): Promise<void> {
    for (const r of restores.reverse()) r();
    await world.teardown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return {
    ...world,
    state,
    emits,
    kicks,
    events,
    products,
    member,
    viewerOf,
    call,
    requestsSince,
    setFlag: (on: boolean) => void (flag = on),
    teardown,
  };
}

export type MembershipWorld = Awaited<ReturnType<typeof membershipWorld>>;

export function uuid(): string {
  return randomUUID();
}
