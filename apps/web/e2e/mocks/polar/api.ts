// The fake's HTTP surface under its mount prefix (upstream-server.ts mounts it at `/polar`):
//
//   /v1/...                  Polar's REST API 2027-01, the endpoints lib/billing/providers/polar/index.ts calls (and the
//                            product reads): same paths, bodies, list envelope `{items, pagination}`, typed errors
//                            `{error, detail}` and 422 `{detail: [{loc, msg, type}]}`. `Authorization: Bearer <any>` is
//                            required (401 without; a configured wrong token → 401); `Polar-Version` must be 2027-01
//                            (anything else, or none, → 404: the fake serves only the pinned shapes).
//   GET /checkout/{id}       the hosted checkout (`url` of a created checkout; `?theme=` ignored). It pays at once and
//                            303s to `success_url` with `{CHECKOUT_ID}` replaced, then delivers the signed webhooks;
//                            or it declines (the buyer stays on this page; `checkout.updated` failed follows) or hangs.
//   GET /portal/{customer}   the customer portal a customer session points at (an HTML page naming the customer id).
//   GET /invoices/{order}    the invoice PDF an order's invoice url points at.
//
// Every /v1 call is logged (method, path, status, customer id; never a body or an email) for `GET /__mock/polar/state`.
import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { FAKE_API_VERSION, productById } from "./catalog";
import { deliverFlow, type DeliveryContext, type FlowEvent } from "./deliver";
import {
  changePlan,
  failCheckout,
  isLive,
  payCheckout,
  refundOrder,
  renew,
  resume,
  revoke,
  scheduleCancel,
  subEvent,
  uncancel,
} from "./flows";
import {
  catalogJson,
  checkoutJson,
  customerJson,
  iso,
  orderJson,
  refundJson,
  subscriptionJson,
  touch,
  type Checkout,
  type FakeControl,
  type Json,
  type PolarFakeState,
} from "./state";

export type FakeContext = DeliveryContext & {
  /** The mount prefix, e.g. `/polar` (hosted page, portal and invoice URLs are built under it). */
  prefix: string;
};

// ── http helpers ──────────────────────────────────────────────────────────────────────────────────────────────────
export function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function typed(res: ServerResponse, status: number, error: string, detail: string): void {
  sendJson(res, status, { error, detail });
}

function notFound(res: ServerResponse, what = "Not found"): void {
  typed(res, 404, "ResourceNotFound", what);
}

/** 422 in FastAPI's shape. */
function invalid(res: ServerResponse, loc: (string | number)[], msg: string, input?: unknown): void {
  sendJson(res, 422, { detail: [{ loc, msg, type: "value_error", ...(input !== undefined ? { input } : {}) }] });
}

function html(res: ServerResponse, status: number, title: string, body: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer", ...headers });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main>${body}</main></body></html>`);
}

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The browser-facing origin of the fake: `localhost` on the request's port (same-site with the app on localhost). */
function publicBase(req: IncomingMessage, prefix: string): string {
  const port = new URL(`http://${req.headers.host ?? "localhost"}`).port;
  return `http://localhost${port ? `:${port}` : ""}${prefix}`;
}

function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function parseJson(raw: string): Json | null {
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

function page<T>(url: URL, items: T[]): { items: T[]; pagination: { total_count: number; max_page: number } } | null {
  const limit = Number(url.searchParams.get("limit") ?? 10);
  const p = Number(url.searchParams.get("page") ?? 1);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(p) || p < 1) return null;
  return { items: items.slice((p - 1) * limit, p * limit), pagination: { total_count: items.length, max_page: Math.max(1, Math.ceil(items.length / limit)) } };
}

function metadataError(v: unknown): string | null {
  if (v === undefined) return null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return "metadata must be an object";
  const entries = Object.entries(v as Json);
  if (entries.length > 50) return "at most 50 metadata keys";
  for (const [k, val] of entries) {
    if (k.length > 40) return "metadata keys are at most 40 characters";
    if (typeof val === "string" && val.length > 500) return "metadata values are at most 500 characters";
    if (!["string", "number", "boolean"].includes(typeof val)) return "metadata values are strings, numbers or booleans";
  }
  return null;
}

function stringMetadata(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries((v as Json | undefined) ?? {})) out[k] = String(val);
  return out;
}

function validUrl(v: unknown): boolean {
  if (typeof v !== "string") return false;
  try {
    new URL(v.replaceAll("{CHECKOUT_ID}", "x"));
    return true;
  } catch {
    return false;
  }
}

/** The API flows' delay: short (the app's own call is waiting on nothing), never longer than the checkout's. */
function apiDelay(control: FakeControl): number {
  return Math.min(control.webhookDelayMs, 200);
}

function send(ctx: FakeContext, flowId: string, customerId: string | null, events: FlowEvent[], delayMs?: number): void {
  const email = ctx.state.emailOfCustomer(customerId);
  void deliverFlow(ctx, { id: flowId, customerId, email, events, delayMs: delayMs ?? apiDelay(ctx.state.controlFor(email)) });
}

// ── per-request customer (controls keyed by email) ────────────────────────────────────────────────────────────────
function customerOfRequest(state: PolarFakeState, p: string, url: URL, body: Json): string | null {
  const q = (k: string) => url.searchParams.get(k);
  let m: RegExpExecArray | null;
  if (p === "/v1/checkouts/" && typeof body.external_customer_id === "string") return state.customerByExternalId(body.external_customer_id)?.id ?? null;
  if ((m = /^\/v1\/checkouts\/([^/]+)$/.exec(p))) return state.checkouts.get(m[1]!)?.customer_id ?? null;
  if ((m = /^\/v1\/orders\/([^/]+)(\/invoice)?$/.exec(p))) return state.orders.get(m[1]!)?.customer_id ?? null;
  if ((m = /^\/v1\/customers\/external\/([^/]+)$/.exec(p))) return state.customerByExternalId(decodeURIComponent(m[1]!))?.id ?? null;
  if ((m = /^\/v1\/customers\/([^/]+)(\/payment-methods)?$/.exec(p))) return m[1]!;
  if ((m = /^\/v1\/subscriptions\/([^/]+)$/.exec(p))) return state.subscriptions.get(m[1]!)?.customer_id ?? null;
  if (p === "/v1/refunds/" && typeof body.order_id === "string") return state.orders.get(body.order_id)?.customer_id ?? null;
  if (p === "/v1/customer-sessions/") {
    if (typeof body.customer_id === "string") return body.customer_id;
    if (typeof body.external_customer_id === "string") return state.customerByExternalId(body.external_customer_id)?.id ?? null;
  }
  if (q("customer_id")) return q("customer_id");
  if (q("checkout_id")) return state.checkouts.get(q("checkout_id")!)?.customer_id ?? null;
  return null;
}

/** Takes one from a fault counter (global first, then the customer's own). */
function takeCounter(state: PolarFakeState, email: string | null, key: "rateLimit" | "serverError"): boolean {
  if (state.control[key] > 0) {
    state.control[key]--;
    return true;
  }
  const own = email ? state.controlByEmail.get(email.toLowerCase()) : undefined;
  if (own && (own[key] ?? 0) > 0) {
    own[key] = own[key]! - 1;
    return true;
  }
  return false;
}

// ── hosted pages ──────────────────────────────────────────────────────────────────────────────────────────────────
function successTarget(c: Checkout): string | null {
  if (!c.success_url) return null;
  return c.success_url.replaceAll("{CHECKOUT_ID}", c.id).replaceAll("%7BCHECKOUT_ID%7D", c.id);
}

function hostedCheckout(res: ServerResponse, id: string, ctx: FakeContext): void {
  const { state } = ctx;
  const c = state.checkouts.get(id);
  if (!c) return html(res, 404, "Checkout not found (fake)", `<h1>Checkout not found</h1>`);
  const back = c.return_url ? `<p><a data-testid="fake-checkout-back" href="${esc(c.return_url)}">Back</a></p>` : "";
  if (c.status === "open" && Date.now() > Date.parse(c.expires_at)) {
    c.status = "expired";
    touch(c);
  }
  if (c.status === "expired" || c.status === "failed") {
    return html(res, 410, "Checkout unavailable (fake)", `<h1 data-testid="fake-checkout-unavailable">This checkout is no longer available</h1>${back}`);
  }
  if (c.status === "succeeded") {
    // A reload after paying: Polar shows the confirmation and sends the buyer on.
    const target = successTarget(c);
    if (target) {
      res.writeHead(303, { location: target, "referrer-policy": "no-referrer" });
      res.end();
      return;
    }
    return html(res, 200, "Payment successful (fake)", `<h1 data-testid="fake-checkout-paid">Payment successful</h1>`);
  }
  const control = state.controlFor(c.customer_email);
  const product = productById(c.product_id)!;
  if (control.hang) {
    c.status = "confirmed";
    touch(c);
    return html(res, 200, "Processing (fake)", `<h1 data-testid="fake-checkout-processing">Processing your payment…</h1>`);
  }
  if (control.decline) {
    if (!state.declined.has(c.id)) {
      state.declined.add(c.id);
      // The card is refused on the page; the session fails after the flow delay (`checkout.updated`, status failed).
      setTimeout(
        () => void deliverFlow(ctx, { id: `checkout-failed:${c.id}`, customerId: c.customer_id, email: c.customer_email, events: failCheckout(state, c), delayMs: 0 }),
        control.webhookDelayMs,
      );
    }
    return html(
      res,
      200,
      "Card declined (fake)",
      `<h1>${esc(product.name)}</h1><p role="alert" data-testid="fake-checkout-declined">Your card was declined.</p>${back}`,
    );
  }
  // Polar allows one active subscription per customer (polar-api-notes §17): a second recurring purchase is refused.
  const existing = c.external_customer_id ? state.customerByExternalId(c.external_customer_id) : null;
  if (product.interval && existing && state.subscriptionsOf(existing.id).some(isLive)) {
    return html(res, 403, "Already subscribed (fake)", `<p role="alert" data-testid="fake-checkout-already-subscribed">You already have an active subscription.</p>${back}`);
  }
  const paid = payCheckout(state, c);
  const pending = control.pendingUntilWebhook && control.webhook;
  if (pending) for (const x of [c.id, ...paid.created]) state.hidden.add(x);
  void deliverFlow(ctx, {
    id: `checkout:${c.id}`,
    customerId: paid.customerId,
    email: c.customer_email,
    events: paid.events,
    delayMs: control.webhookDelayMs,
    onDeliveryStart: () => {
      for (const x of [c.id, ...paid.created]) state.hidden.delete(x);
    },
  });
  const target = successTarget(c);
  if (!target) return html(res, 200, "Payment successful (fake)", `<h1 data-testid="fake-checkout-paid">Payment successful</h1>`);
  res.writeHead(303, { location: target, "referrer-policy": "no-referrer" });
  res.end();
}

const INVOICE_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  "latin1",
);

// ── the REST API ──────────────────────────────────────────────────────────────────────────────────────────────────
const CANCEL_REASONS = new Set(["customer_service", "low_quality", "missing_features", "switched_service", "too_complex", "too_expensive", "unused", "other"]);
const REFUND_REASONS = new Set(["duplicate", "fraudulent", "customer_request", "service_disruption", "satisfaction_guarantee", "other"]);
const PRORATION = new Set(["invoice", "prorate", "next_period", "reset", "auto"]);

async function api(req: IncomingMessage, res: ServerResponse, p: string, url: URL, body: Json, ctx: FakeContext): Promise<void> {
  const { state } = ctx;
  const method = req.method ?? "GET";
  let m: RegExpExecArray | null;

  // products (read-only catalogue)
  if (p === "/v1/products/" && method === "GET") return sendJson(res, 200, page(url, catalogJson()));
  if ((m = /^\/v1\/products\/([^/]+)$/.exec(p)) && method === "GET") {
    const prod = catalogJson().find((x) => x.id === m![1]);
    return prod ? sendJson(res, 200, prod) : notFound(res);
  }

  // checkouts
  if (p === "/v1/checkouts/" && method === "POST") {
    const products = body.products;
    if (!Array.isArray(products) || products.length === 0 || !products.every(isUuid)) return invalid(res, ["body", "products"], "products must be a non-empty list of product ids", products);
    const known = products.map((id) => productById(id as string));
    if (known.some((x) => x === null)) return invalid(res, ["body", "products"], "Product does not exist.", products);
    if (body.customer_id != null && body.external_customer_id != null) {
      return invalid(res, ["body"], "customer_id and external_customer_id can't be combined");
    }
    if (body.customer_id != null && (!isUuid(body.customer_id) || !state.customers.has(body.customer_id))) return invalid(res, ["body", "customer_id"], "Customer does not exist.");
    if (body.external_customer_id != null && (typeof body.external_customer_id !== "string" || !body.external_customer_id)) return invalid(res, ["body", "external_customer_id"], "must be a string");
    if (body.success_url != null && !validUrl(body.success_url)) return invalid(res, ["body", "success_url"], "invalid URL");
    if (body.return_url != null && !validUrl(body.return_url)) return invalid(res, ["body", "return_url"], "invalid URL");
    if (body.allow_trial !== undefined && typeof body.allow_trial !== "boolean") return invalid(res, ["body", "allow_trial"], "must be a boolean");
    if (body.currency != null && body.currency !== "usd") return invalid(res, ["body", "currency"], "the fake sells in usd only", body.currency);
    if (body.customer_email != null && (typeof body.customer_email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(body.customer_email))) return invalid(res, ["body", "customer_email"], "invalid email");
    const metaErr = metadataError(body.metadata);
    if (metaErr) return invalid(res, ["body", "metadata"], metaErr);
    const product = known[0]!;
    const now = Date.now();
    const id = randomUUID();
    const external = typeof body.external_customer_id === "string" ? body.external_customer_id : null;
    const customerId = typeof body.customer_id === "string" ? body.customer_id : external ? (state.customerByExternalId(external)?.id ?? null) : null;
    const c: Checkout = {
      id,
      created_at: iso(now),
      modified_at: null,
      status: "open",
      client_secret: `polar_c_${randomBytes(18).toString("base64url")}`,
      url: `${publicBase(req, ctx.prefix)}/checkout/${id}`,
      expires_at: iso(now + 86_400_000),
      success_url: typeof body.success_url === "string" ? body.success_url : null,
      return_url: typeof body.return_url === "string" ? body.return_url : null,
      product_id: product.id,
      products: products as string[],
      allow_trial: body.allow_trial !== false,
      trial_days: product.trialDays,
      customer_id: customerId,
      external_customer_id: external,
      customer_email: typeof body.customer_email === "string" ? body.customer_email : (customerId ? (state.customers.get(customerId)?.email ?? null) : null),
      customer_name: typeof body.customer_name === "string" ? body.customer_name : null,
      metadata: stringMetadata(body.metadata),
      currency: "usd",
      paid_subscription_id: null,
      paid_order_id: null,
    };
    state.checkouts.set(id, c);
    return sendJson(res, 201, checkoutJson(state, c));
  }
  if ((m = /^\/v1\/checkouts\/([^/]+)$/.exec(p)) && method === "GET") {
    const c = state.checkouts.get(m[1]!);
    if (!c) return notFound(res, "Checkout not found");
    if (c.status === "open" && Date.now() > Date.parse(c.expires_at)) {
      c.status = "expired";
      touch(c);
    }
    return sendJson(res, 200, checkoutJson(state, c));
  }

  // orders
  if (p === "/v1/orders/" && method === "GET") {
    const q = (k: string) => url.searchParams.getAll(k);
    let items = [...state.orders.values()].filter((o) => !state.hidden.has(o.id));
    for (const [k, field] of [["customer_id", "customer_id"], ["checkout_id", "checkout_id"], ["subscription_id", "subscription_id"], ["product_id", "product_id"], ["status", "status"], ["billing_reason", "billing_reason"]] as const) {
      const wanted = q(k);
      if (wanted.length) items = items.filter((o) => wanted.includes(String(o[field])));
    }
    const sorting = url.searchParams.get("sorting") ?? "-created_at";
    items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (sorting.startsWith("-")) items.reverse();
    const pg = page(url, items.map((o) => orderJson(state, o)));
    return pg ? sendJson(res, 200, pg) : invalid(res, ["query", "limit"], "limit is 1..100");
  }
  if ((m = /^\/v1\/orders\/([^/]+)(\/invoice)?$/.exec(p))) {
    const o = state.orders.get(m[1]!);
    if (!o || state.hidden.has(o.id)) return notFound(res, "Order not found");
    if (!m[2] && method === "GET") return sendJson(res, 200, orderJson(state, o));
    if (m[2] && method === "GET") {
      if (!o.is_invoice_generated) return notFound(res, "Invoice not generated");
      return sendJson(res, 200, { url: `${publicBase(req, ctx.prefix)}/invoices/${o.id}.pdf` });
    }
    if (m[2] && method === "POST") {
      if (o.status === "pending" || o.status === "void") return typed(res, 422, "NotPaidOrder", "The order is not paid.");
      o.is_invoice_generated = true;
      touch(o);
      res.writeHead(202).end();
      return;
    }
  }

  // customers
  if ((m = /^\/v1\/customers\/external\/([^/]+)$/.exec(p)) && method === "GET") {
    const c = state.customerByExternalId(decodeURIComponent(m[1]!));
    return c ? sendJson(res, 200, customerJson(c)) : notFound(res, "Customer not found");
  }
  if ((m = /^\/v1\/customers\/([^/]+)\/payment-methods$/.exec(p)) && method === "GET") {
    const c = state.customers.get(m[1]!);
    if (!c) return notFound(res, "Customer not found");
    const items = [
      {
        id: `${c.id.slice(0, -4)}c${c.id.slice(-3)}`,
        created_at: c.created_at,
        modified_at: c.created_at,
        processor: "stripe",
        customer_id: c.id,
        type: "card",
        method_metadata: { brand: "visa", last4: "4242", exp_month: 8, exp_year: 2028 },
      },
    ];
    return sendJson(res, 200, page(url, items));
  }
  if ((m = /^\/v1\/customers\/([^/]+)$/.exec(p))) {
    const c = state.customers.get(m[1]!);
    if (!c) return notFound(res, "Customer not found");
    if (method === "GET") return sendJson(res, 200, customerJson(c));
    if (method === "PATCH") {
      if ("external_id" in body && c.external_id !== null && body.external_id !== c.external_id) return invalid(res, ["body", "external_id"], "external_id can't be changed once set");
      if ("email" in body && (typeof body.email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(body.email))) return invalid(res, ["body", "email"], "invalid email");
      const metaErr = metadataError(body.metadata);
      if (metaErr) return invalid(res, ["body", "metadata"], metaErr);
      if (typeof body.email === "string") {
        c.email = body.email;
        state.customerEmailUpdates.push(c.id);
      }
      if (typeof body.name === "string") c.name = body.name;
      if (typeof body.external_id === "string") c.external_id = body.external_id;
      if (body.metadata) c.metadata = stringMetadata(body.metadata);
      touch(c);
      send(ctx, `customer:${c.id}`, c.id, [{ type: "customer.updated", data: customerJson(c) }]);
      return sendJson(res, 200, customerJson(c));
    }
    if (method === "DELETE") {
      // As the sandbox (2026-12-24): live subscriptions end, the customer is gone (a repeat is 404) and its email and
      // external id are free again. `anonymize` only changes what Polar keeps on old orders, which the fake does not model.
      for (const s of state.subscriptionsOf(c.id)) if (s.status !== "canceled") send(ctx, `revoke:${s.id}`, s.customer_id, revoke(state, s));
      const gone = customerJson(c);
      state.customers.delete(c.id);
      send(ctx, `customer:${c.id}`, c.id, [{ type: "customer.deleted", data: gone }]);
      res.statusCode = 204;
      res.end();
      return;
    }
  }

  // subscriptions
  if (p === "/v1/subscriptions/" && method === "GET") {
    const customers = url.searchParams.getAll("customer_id");
    const statuses = url.searchParams.getAll("status");
    const active = url.searchParams.get("active");
    let items = [...state.subscriptions.values()].filter((s) => !state.hidden.has(s.id));
    if (customers.length) items = items.filter((s) => customers.includes(s.customer_id));
    if (statuses.length) items = items.filter((s) => statuses.includes(s.status));
    if (active === "true") items = items.filter((s) => s.status === "active" || s.status === "trialing");
    if (active === "false") items = items.filter((s) => s.status !== "active" && s.status !== "trialing");
    const sorting = url.searchParams.get("sorting") ?? "-started_at";
    items.sort((a, b) => a.started_at.localeCompare(b.started_at));
    if (sorting.startsWith("-")) items.reverse();
    const pg = page(url, items.map((s) => subscriptionJson(state, s)));
    return pg ? sendJson(res, 200, pg) : invalid(res, ["query", "limit"], "limit is 1..100");
  }
  if ((m = /^\/v1\/subscriptions\/([^/]+)$/.exec(p))) {
    const s = state.subscriptions.get(m[1]!);
    if (!s || state.hidden.has(s.id)) return notFound(res, "Subscription not found");
    if (method === "GET") return sendJson(res, 200, subscriptionJson(state, s));
    if (method === "DELETE") {
      if (s.status === "canceled") return typed(res, 403, "AlreadyCanceledSubscription", "This subscription is already canceled or will be at the end of the period.");
      send(ctx, `revoke:${s.id}`, s.customer_id, revoke(state, s));
      return sendJson(res, 200, subscriptionJson(state, s));
    }
    if (method === "PATCH") return patchSubscription(res, s.id, body, ctx);
  }

  // refunds
  if (p === "/v1/refunds/" && method === "POST") {
    if (!isUuid(body.order_id)) return invalid(res, ["body", "order_id"], "order_id is required");
    if (typeof body.reason !== "string" || !REFUND_REASONS.has(body.reason)) return invalid(res, ["body", "reason"], "invalid reason", body.reason);
    if (typeof body.amount !== "number" || !Number.isInteger(body.amount) || body.amount < 1) return invalid(res, ["body", "amount"], "amount must be an integer ≥ 1", body.amount);
    const o = state.orders.get(body.order_id);
    if (!o) return notFound(res, "Order not found");
    if (o.status === "refunded") return typed(res, 403, "RefundedAlready", "Order is already fully refunded.");
    if (o.status !== "paid" && o.status !== "partially_refunded") return typed(res, 422, "NotPaidOrder", "The order is not paid.");
    if (body.revoke_benefits === true && o.subscription_id) return invalid(res, ["body", "revoke_benefits"], "revoke_benefits is only allowed for one-time purchases");
    const refundable = o.total_amount - o.refunded_amount;
    if (body.amount > refundable) return invalid(res, ["body", "amount"], `amount exceeds the refundable amount (${refundable})`, body.amount);
    const { refund, events } = refundOrder(state, o, {
      amount: body.amount,
      reason: body.reason,
      comment: typeof body.comment === "string" ? body.comment : null,
      revokeBenefits: body.revoke_benefits === true,
    });
    send(ctx, `refund:${refund.id}`, o.customer_id, events);
    // The API answers the refund as created; it succeeds a moment later (refund.updated).
    return sendJson(res, 201, { ...refundJson(refund), status: "pending" });
  }

  // customer sessions (portal)
  if (p === "/v1/customer-sessions/" && method === "POST") {
    if (body.customer_id != null && body.external_customer_id != null) return invalid(res, ["body"], "customer_id and external_customer_id can't be combined");
    const c =
      typeof body.customer_id === "string"
        ? state.customers.get(body.customer_id)
        : typeof body.external_customer_id === "string"
          ? state.customerByExternalId(body.external_customer_id)
          : undefined;
    if (body.customer_id == null && body.external_customer_id == null) return invalid(res, ["body", "customer_id"], "customer_id or external_customer_id is required");
    if (!c) return notFound(res, "Customer not found");
    if (body.return_url != null && !validUrl(body.return_url)) return invalid(res, ["body", "return_url"], "invalid URL");
    const now = Date.now();
    const token = `polar_cst_${randomBytes(18).toString("base64url")}`;
    state.portalSessions.set(token, { customerId: c.id, returnUrl: typeof body.return_url === "string" ? body.return_url : null });
    return sendJson(res, 201, {
      id: randomUUID(),
      created_at: iso(now),
      modified_at: iso(now),
      token,
      expires_at: iso(now + 3_600_000),
      return_url: typeof body.return_url === "string" ? body.return_url : null,
      customer_portal_url: `${publicBase(req, ctx.prefix)}/portal/${c.id}?customer_session_token=${token}`,
      customer_id: c.id,
      customer: customerJson(c),
    });
  }

  return sendJson(res, 404, { detail: "Not Found" });
}

/** One PATCH body does one kind of change (polar-api-notes §4 "PATCH body"). */
function patchSubscription(res: ServerResponse, id: string, body: Json, ctx: FakeContext): void {
  const { state } = ctx;
  const s = state.subscriptions.get(id)!;
  const kinds = ["cancel_at_period_end", "revoke", "product_id", "current_billing_period_end", "pause_at_period_end", "resume", "pending_update", "trial_end"].filter((k) => k in body);
  const allowed: Record<string, string[]> = {
    cancel_at_period_end: ["customer_cancellation_reason", "customer_cancellation_comment"],
    revoke: ["customer_cancellation_reason", "customer_cancellation_comment"],
    product_id: ["proration_behavior", "discount_id", "metadata"],
    current_billing_period_end: [],
    pause_at_period_end: ["resumes_at"],
    resume: [],
    pending_update: ["scope"],
    trial_end: ["metadata"],
  };
  const kind = kinds[0];
  if (kinds.length !== 1 || !kind) return invalid(res, ["body"], "one PATCH body does one kind of change", Object.keys(body));
  const extra = Object.keys(body).filter((k) => k !== kind && !allowed[kind]!.includes(k));
  if (extra.length) return invalid(res, ["body", extra[0]!], "extra field not permitted for this kind of update");
  const ended = s.status === "canceled" || s.status === "incomplete_expired" || s.status === "unpaid";
  const alreadyCanceled = () => typed(res, 403, "AlreadyCanceledSubscription", "This subscription is already canceled or will be at the end of the period.");
  const ok = (flow: string, events: FlowEvent[]) => {
    if (events.length) send(ctx, `${flow}:${s.id}`, s.customer_id, events);
    sendJson(res, 200, subscriptionJson(state, s));
  };

  switch (kind) {
    case "cancel_at_period_end": {
      if (typeof body.cancel_at_period_end !== "boolean") return invalid(res, ["body", "cancel_at_period_end"], "must be a boolean");
      const reason = body.customer_cancellation_reason ?? null;
      if (reason !== null && (typeof reason !== "string" || !CANCEL_REASONS.has(reason))) return invalid(res, ["body", "customer_cancellation_reason"], "invalid reason", reason);
      const comment = body.customer_cancellation_comment ?? null;
      if (comment !== null && typeof comment !== "string") return invalid(res, ["body", "customer_cancellation_comment"], "must be a string");
      if (ended) return alreadyCanceled();
      if (body.cancel_at_period_end) {
        if (s.cancel_at_period_end) return alreadyCanceled();
        return ok("cancel", scheduleCancel(state, s, reason as string | null, comment as string | null));
      }
      if (!s.cancel_at_period_end) return typed(res, 409, "SubscriptionNotScheduledToCancel", "This subscription is not scheduled to cancel.");
      return ok("uncancel", uncancel(state, s));
    }
    case "revoke": {
      if (body.revoke !== true) return invalid(res, ["body", "revoke"], "must be true");
      if (ended) return alreadyCanceled();
      return ok("revoke", revoke(state, s));
    }
    case "product_id": {
      const product = isUuid(body.product_id) ? productById(body.product_id) : null;
      if (!product) return invalid(res, ["body", "product_id"], "Product does not exist.", body.product_id);
      if (!product.interval) return invalid(res, ["body", "product_id"], "The product is not recurring.", body.product_id);
      const behavior = body.proration_behavior ?? "prorate";
      if (typeof behavior !== "string" || !PRORATION.has(behavior)) return invalid(res, ["body", "proration_behavior"], "invalid proration behavior", behavior);
      if (ended || s.cancel_at_period_end) return alreadyCanceled();
      if (s.status === "trial_ended") return typed(res, 403, "InactiveSubscription", "The subscription is not active.");
      if (product.id === s.product_id && !s.pending_update) return ok("noop", []);
      const later = behavior === "next_period" || (behavior === "auto" && product.interval === "month" && s.recurring_interval === "year");
      if (!later && s.status !== "trialing") {
        const control = state.controlFor(state.emailOfCustomer(s.customer_id));
        if (control.changeDecline) return typed(res, 402, "PaymentFailed", "The payment failed: your card was declined.");
        if (control.actionRequiredOnUpgrade) return typed(res, 402, "PaymentActionRequired", "The payment requires an action from the customer.");
      }
      return ok("change", changePlan(state, s, product, later ? "next_period" : "invoice"));
    }
    case "current_billing_period_end": {
      const at = typeof body.current_billing_period_end === "string" ? Date.parse(body.current_billing_period_end) : NaN;
      if (Number.isNaN(at)) return invalid(res, ["body", "current_billing_period_end"], "invalid date-time");
      if (at <= Date.now()) return invalid(res, ["body", "current_billing_period_end"], "must be in the future");
      if (s.status !== "active" && s.status !== "trialing") return typed(res, 403, "InactiveSubscription", "The subscription is not active.");
      s.current_period_end = iso(at);
      if (s.status === "trialing" && s.trial_end) s.trial_end = iso(at);
      if (s.cancel_at_period_end) s.ends_at = iso(at);
      return ok("reschedule", [subEvent(state, "subscription.updated", s)]);
    }
    case "pause_at_period_end": {
      if (typeof body.pause_at_period_end !== "boolean") return invalid(res, ["body", "pause_at_period_end"], "must be a boolean");
      if (body.resumes_at != null) {
        const r = typeof body.resumes_at === "string" ? Date.parse(body.resumes_at) : NaN;
        if (Number.isNaN(r) || r <= Date.parse(s.current_period_end)) return invalid(res, ["body", "resumes_at"], "must be after the current period end");
        s.resumes_at = iso(r);
      }
      if (ended) return alreadyCanceled();
      s.pause_at_period_end = body.pause_at_period_end;
      if (!body.pause_at_period_end) s.resumes_at = null;
      return ok("pause", [subEvent(state, "subscription.updated", s)]);
    }
    case "resume": {
      if (body.resume !== true) return invalid(res, ["body", "resume"], "must be true");
      if (s.status === "paused") return ok("resume", resume(state, s));
      if (s.pause_at_period_end) {
        s.pause_at_period_end = false;
        s.resumes_at = null;
        return ok("resume", [subEvent(state, "subscription.updated", s)]);
      }
      return ok("noop", []);
    }
    case "pending_update": {
      if (body.pending_update !== null) return invalid(res, ["body", "pending_update"], "must be null");
      if (body.scope != null && !["all", "migration", "changes"].includes(String(body.scope))) return invalid(res, ["body", "scope"], "invalid scope");
      if (!s.pending_update) return ok("noop", []);
      s.pending_update = null;
      return ok("clear", [subEvent(state, "subscription.updated", s)]);
    }
    case "trial_end": {
      if (s.status !== "trialing") return typed(res, 403, "InactiveSubscription", "The subscription is not trialing.");
      if (body.trial_end === "now") return ok("trial-end", renew(state, s));
      const at = typeof body.trial_end === "string" ? Date.parse(body.trial_end) : NaN;
      if (Number.isNaN(at) || at <= Date.now()) return invalid(res, ["body", "trial_end"], "must be \"now\" or a future date-time");
      s.trial_end = iso(at);
      s.current_period_end = iso(at);
      return ok("trial-extend", [subEvent(state, "subscription.updated", s)]);
    }
  }
}

/** Entry point for everything under the mount prefix (`rest` = the path after it). */
export async function handlePolar(req: IncomingMessage, res: ServerResponse, rest: string, url: URL, ctx: FakeContext): Promise<void> {
  const { state } = ctx;
  const method = req.method ?? "GET";
  let m: RegExpExecArray | null;
  if ((m = /^\/checkout\/([^/]+)$/.exec(rest)) && method === "GET") return hostedCheckout(res, decodeURIComponent(m[1]!), ctx);
  if ((m = /^\/portal\/([^/]+)$/.exec(rest)) && method === "GET") {
    const c = state.customers.get(m[1]!);
    const session = state.portalSessions.get(url.searchParams.get("customer_session_token") ?? "");
    if (!c || !session || session.customerId !== c.id) return html(res, 404, "Portal (fake)", "<h1>Not found</h1>");
    const back = session.returnUrl ? `<p><a data-testid="fake-portal-back" href="${esc(session.returnUrl)}">Back</a></p>` : "";
    return html(res, 200, "Customer portal (fake)", `<h1 data-testid="fake-portal">Customer portal (fake)</h1><p data-testid="fake-portal-customer" data-customer="${esc(c.id)}">Manage your subscription</p>${back}`);
  }
  if ((m = /^\/invoices\/([^/]+)\.pdf$/.exec(rest)) && method === "GET") {
    if (!state.orders.get(m[1]!)?.is_invoice_generated) return notFound(res);
    res.writeHead(200, { "content-type": "application/pdf", "content-length": String(INVOICE_PDF.length) });
    res.end(INVOICE_PDF);
    return;
  }
  if (!rest.startsWith("/v1/")) return sendJson(res, 404, { detail: "Not Found" });

  const record = { method, path: rest, status: 0, at: Date.now(), customerId: null as string | null };
  state.api.push(record);
  if (state.api.length > 5_000) state.api.splice(0, state.api.length - 5_000);
  const finish = (status: number) => {
    record.status = status;
  };
  res.on("finish", () => finish(res.statusCode));

  if (req.headers["polar-version"] !== FAKE_API_VERSION) return sendJson(res, 404, { detail: "Not Found" });
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (!token || state.wrongToken === "*" || state.wrongToken === token) return typed(res, 401, "Unauthorized", "Invalid or missing access token.");

  let body: Json = {};
  if (method === "POST" || method === "PATCH" || method === "DELETE") {
    const parsed = parseJson(await readBody(req));
    if (parsed === null) return invalid(res, ["body"], "JSON decode error");
    body = parsed;
  }
  const customerId = customerOfRequest(state, rest, url, body);
  record.customerId = customerId;
  const email = state.emailOfCustomer(customerId) ?? (typeof body.customer_email === "string" ? body.customer_email : null);
  if (takeCounter(state, email, "rateLimit")) return sendJson(res, 429, { error: "TooManyRequests", detail: "Rate limit exceeded." }, { "retry-after": "1" });
  if (takeCounter(state, email, "serverError")) return sendJson(res, 503, { detail: "Service Unavailable" });
  const slow = state.controlFor(email).slowMs;
  if (slow > 0) await new Promise((r) => setTimeout(r, Math.min(slow, 30_000)));
  return api(req, res, rest, url, body, ctx);
}
