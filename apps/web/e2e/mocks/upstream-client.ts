// The specs' handle on the upstream mock (./upstream-server.ts; phase-04 plan §12.4). The mock runs on 4010
// (+ E2E_PORT_OFFSET); playwright.config.ts starts it and points the web (`/chesscom`, `/lichess`, the billing fake) and
// the worker (`/chesscom-worker`, `/lichess-worker`) at it. Controls that would leak between parallel specs are keyed:
// faults by a path regex (a spec's own handle), the billing fake by the customer's email, Lichess by the username typed
// on the consent page.
//
// Billing (the payment provider fake, ./polar/): `upstream.billingFor(email, control)` sets one member's behaviour
// (decline, hang, pendingUntilWebhook, webhook, webhookDelayMs, shuffle, duplicate, replay, outOfOrder, rateLimit,
// serverError, slowMs, wrongVersion, changeDecline, actionRequiredOnUpgrade); `upstream.billing.action(…)` moves that
// member's subscription or order through its life (renew, failRenewal, recover, exhaustDunning, cancelAtPeriodEnd,
// endPeriod, refund, dispute, revoke, redeliver); `seed` puts a member the web's rows already name into the fake;
// `deliveries(email)` is the log of what was sent to /api/webhook/billing; `member(email)` the member's ids there.
import { FAKE_CONTROL_PREFIX, FAKE_PREFIX, fakeBillingEnv, fakeProductIds, type ActionInput, type FakeControl, type SeedInput } from "./polar";

export const UPSTREAM_PORT = 4010 + (Number(process.env.E2E_PORT_OFFSET ?? 0) || 0);
export const UPSTREAM_URL = `http://127.0.0.1:${UPSTREAM_PORT}`;

/** The billing fake's hosted checkout page (`/…/checkout/<uuid>`; never the app's /checkout/activating). */
export const HOSTED_CHECKOUT_URL = /\/checkout\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\?|$)/;

/** The provider product ids of the catalogue in every e2e run (the fake sells exactly these). */
export const BILLING_PRODUCTS: Record<"monthly" | "yearly" | "lifetime", string> = fakeProductIds();

/** The env the web, socket and worker servers get (playwright.config.ts). */
export function upstreamEnv(target: "web" | "worker"): Record<string, string> {
  const suffix = target === "worker" ? "-worker" : "";
  return {
    CHESSCOM_API_BASE: `${UPSTREAM_URL}/chesscom${suffix}`,
    // The web's Lichess base is also where the browser goes for the consent page: `localhost` keeps that redirect chain
    // same-site with the app (http://localhost:<web>), as the real https deployment is for Clerk's cookies; the mock
    // listens on 127.0.0.1 and ::1, so the server-side calls resolve either way.
    LICHESS_BASE_URL: target === "worker" ? `${UPSTREAM_URL}/lichess-worker` : `http://localhost:${UPSTREAM_PORT}/lichess`,
    // The web's payment provider is the fake (honoured only by an APP_ENV=test build).
    ...(target === "web" ? fakeBillingEnv(UPSTREAM_URL, BILLING_PRODUCTS) : {}),
  };
}

/** `billing` is the payment provider fake (its requests are logged by the mock under that provider name). */
export type UpstreamProvider = "chesscom" | "lichess" | "billing";
type ServerProvider = "chesscom" | "lichess" | "polar";
const serverName = (p: UpstreamProvider): ServerProvider => (p === "billing" ? (FAKE_PREFIX.slice(1) as ServerProvider) : p);
const clientName = (p: string): UpstreamProvider => (p === FAKE_PREFIX.slice(1) ? "billing" : (p as UpstreamProvider));

export type UpstreamRequest = { provider: UpstreamProvider; caller: "web" | "worker"; method: string; path: string; at: number };

export type UpstreamState = {
  requests: UpstreamRequest[];
  revoked: string[];
  revokedUsers: string[];
  maxConcurrency: Record<string, number>;
  authOnExport: number;
};

/** One webhook delivery attempt of the billing fake (ids and statuses; `body` only when asked for). */
export type BillingDelivery = {
  seq: number;
  webhookId: string;
  eventId: string;
  type: string;
  objectId: string | null;
  customerId: string | null;
  flowId: string;
  attempt: number;
  /** The app's answer; 0 = unreachable; null = in flight (or no secret configured). */
  status: number | null;
  at: number;
  apiVersion: string;
  body?: string;
};

/** A member as the billing fake knows them (by email). */
export type BillingMember = {
  customers: {
    id: string;
    externalId: string | null;
    subscriptions: { id: string; status: string; productId: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string }[];
    orders: { id: string; status: string; productId: string; billingReason: string; totalCents: number; refundedCents: number; subscriptionId: string | null }[];
    checkouts: { id: string; status: string; productId: string }[];
  }[];
  openCheckouts: { id: string; status: string; productId: string }[];
};

/** The fake's objects (ids, statuses, dates; no emails) and its API log. */
export type BillingState = {
  subscriptions: {
    id: string;
    customerId: string;
    productId: string;
    status: string;
    currentPeriodEnd: string;
    trialEnd: string | null;
    cancelAtPeriodEnd: boolean;
    cancellationReason: string | null;
    pendingProductId: string | null;
    pauseAtPeriodEnd: boolean;
    modifiedAt: string | null;
  }[];
  orders: { id: string; customerId: string; subscriptionId: string | null; productId: string; billingReason: string; status: string; totalCents: number; refundedCents: number }[];
  refunds: { id: string; orderId: string; amountCents: number; reason: string; status: string }[];
  checkouts: { id: string; status: string; productId: string; customerId: string | null; allowTrial: boolean }[];
  customerEmailUpdates: string[];
  api: { method: string; path: string; status: number; at: number; customerId: string | null }[];
};

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${UPSTREAM_URL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`upstream mock ${path} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

const billingControl = <T>(sub: string, body?: unknown) => call<T>(`${FAKE_CONTROL_PREFIX}${sub}`, body);

/** The fake's REST API as the app sees it (a spec reading what the app wrote at the provider). */
async function billingApi<T>(path: string): Promise<T> {
  const res = await fetch(`${UPSTREAM_URL}${FAKE_PREFIX}${path}`, {
    headers: { authorization: "Bearer e2e-spec", "polar-version": "2027-01" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`billing fake ${path} answered ${res.status}`);
  return (await res.json()) as T;
}

export const upstream = {
  state: async (): Promise<UpstreamState> => {
    const s = await call<UpstreamState>("/__mock/state");
    return { ...s, requests: s.requests.map((r) => ({ ...r, provider: clientName(r.provider) })) };
  },
  /** `status` for the next `times` requests to `provider` whose path matches `match` (a regex source). */
  fault: (provider: UpstreamProvider, status: number, opts: { times?: number; match?: string } = {}) =>
    call("/__mock/fault", { provider: serverName(provider), status, ...opts }),
  /** Requests to `provider` whose path matches `match` wait `ms` (≤ 30 s) before the mock answers. */
  delay: (provider: UpstreamProvider, ms: number, match: string) => call("/__mock/delay", { provider: serverName(provider), ms, match }),
  /** Removes the delays of `provider` (only the one registered with `match`, when given: parallel specs keep theirs). */
  clearDelays: (provider: UpstreamProvider, match?: string) => call("/__mock/delay", { provider: serverName(provider), clear: true, ...(match ? { match } : {}) }),
  clearFaults: (provider: UpstreamProvider) => call("/__mock/fault", { provider: serverName(provider), clear: true }),
  /** The billing fake's behaviour for one member (the checkout's email); `clear: true` drops every override. */
  billingFor: (email: string, control: Partial<FakeControl> & { clear?: boolean }) => billingControl<FakeControl>("", { email, ...control }),
  billing: {
    /** Global behaviour (every member without an override); `clear: true` back to the defaults. */
    control: (control: Partial<FakeControl> & { clear?: boolean; wrongToken?: string | null }) => billingControl<FakeControl>("", control),
    /** A lifecycle action on the member's subscription / newest charged order (`await: true` waits for the webhooks). */
    action: (action: ActionInput["action"], email: string, extra: Omit<ActionInput, "action" | "email"> = {}) =>
      billingControl<{ ok: true; flowId: string; events: string[] }>("", { action, email, ...extra }),
    /** A member the web's rows already name (customer + subscription + orders) → their fake ids. */
    seed: (input: SeedInput) => billingControl<{ customerId: string; subscriptionId: string | null; orderIds: string[] }>("/seed", input),
    /** The webhooks sent for this member (every attempt), oldest first. */
    deliveries: async (email?: string, opts: { type?: string; body?: boolean } = {}): Promise<BillingDelivery[]> => {
      const q = new URLSearchParams({ ...(email ? { email } : {}), ...(opts.type ? { type: opts.type } : {}), ...(opts.body ? { body: "1" } : {}) });
      return (await billingControl<{ deliveries: BillingDelivery[] }>(`/deliveries?${q}`)).deliveries;
    },
    /** Waits until `count` deliveries of `type` for this member got an answer (default: one 2xx). */
    async waitForDelivery(email: string, type: string, opts: { count?: number; timeoutMs?: number; ok?: boolean } = {}): Promise<BillingDelivery[]> {
      const end = Date.now() + (opts.timeoutMs ?? 30_000);
      for (;;) {
        const rows = (await this.deliveries(email, { type })).filter((d) => d.status !== null && (opts.ok === false || (d.status >= 200 && d.status < 300)));
        if (rows.length >= (opts.count ?? 1)) return rows;
        if (Date.now() > end) throw new Error(`no ${type} delivery for the member within ${opts.timeoutMs ?? 30_000} ms`);
        await new Promise((r) => setTimeout(r, 250));
      }
    },
    member: (email: string) => billingControl<BillingMember>(`/customer?${new URLSearchParams({ email })}`),
    state: () => billingControl<BillingState>("/state"),
    reset: () => billingControl<{ ok: true }>("/reset", {}),
    /** Forgets the member at the provider (customers, objects, queued and logged deliveries, controls): a fresh lease. */
    forget: (email: string) => billingControl<{ customers: number }>("/forget", { email }),
    /** A subscription as the provider's API returns it (Polar 2027-01 shape). */
    subscription: (id: string) => billingApi<Record<string, unknown> & { id: string; status: string; cancel_at_period_end: boolean; product_id: string }>(`/v1/subscriptions/${encodeURIComponent(id)}`),
    order: (id: string) => billingApi<Record<string, unknown> & { id: string; status: string; total_amount: number; refunded_amount: number }>(`/v1/orders/${encodeURIComponent(id)}`),
    checkout: (id: string) => billingApi<Record<string, unknown> & { id: string; status: string; customer_id: string | null; external_customer_id: string | null }>(`/v1/checkouts/${encodeURIComponent(id)}`),
    /**
     * The member's current subscription (newest live one, else newest) as the provider's API returns it: the exact
     * `data` of a `subscription.*` webhook, for specs that post one themselves (fixtures/billing-webhook.ts).
     */
    async subscriptionOf(email: string) {
      const subs = (await this.member(email)).customers.flatMap((c) => c.subscriptions);
      const live = subs.find((x) => ["trialing", "active", "past_due"].includes(x.status)) ?? subs[0];
      if (!live) throw new Error("the billing fake has no subscription for this member");
      return this.subscription(live.id);
    },
  },
  /** Requests to `provider` whose path contains `fragment` (e.g. a spec's own handle). */
  async requestsFor(provider: UpstreamRequest["provider"], fragment: string, caller?: UpstreamRequest["caller"]): Promise<UpstreamRequest[]> {
    const s = await upstream.state();
    return s.requests.filter((r) => r.provider === provider && r.path.toLowerCase().includes(fragment.toLowerCase()) && (!caller || r.caller === caller));
  },
  /** How many times the token of Lichess user `username` was revoked. */
  async revokesFor(username: string): Promise<number> {
    const s = await call<UpstreamState>("/__mock/state");
    return s.revokedUsers.filter((u) => u === username.toLowerCase()).length;
  },
  async healthy(): Promise<boolean> {
    try {
      return (await fetch(`${UPSTREAM_URL}/__health`, { signal: AbortSignal.timeout(2_000) })).ok;
    } catch {
      return false;
    }
  },
};
