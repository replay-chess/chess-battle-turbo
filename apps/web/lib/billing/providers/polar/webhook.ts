// Polar webhooks: Standard Webhooks verification and the event → BillingEvent mapping (polar-api-notes §11).
//
// Signing key (polar-api-notes §11 "Signing key"): endpoints created on or after 2026-09-08 sign with the Standard
// Webhooks key (the base64-decoded part after `whsec_`); older or CLI-forwarded deliveries sign with the UTF-8 bytes of
// the whole secret string. Polar's own SDK tries both, and so do we (both keys derive from the one secret we hold).
// Up to two secrets are accepted (POLAR_WEBHOOK_SECRET and POLAR_WEBHOOK_SECRET_PREVIOUS) during a rotation.
//
// A delivery whose `webhook-api-version` header or envelope `api_version` names a version outside
// ACCEPTED_WEBHOOK_VERSIONS, whose two versions disagree, or that carries neither, is refused (`wrong_version`): the
// payload shape would not be the one mapped here; the route answers 400 so Polar retries once the endpoint is set to
// the pinned version (the dashboard pin is a runbook item).
import {
  DEFAULT_TOLERANCE_SEC,
  MAX_WEBHOOK_BODY_BYTES,
  readStandardHeaders,
  verifyStandardWebhook,
  whsecKey,
} from "../standard-webhooks";
import { WebhookVerificationError, type BillingEvent, type VerifiedDelivery } from "../types";
import { POLAR_API_VERSION } from "./info";
import { date, mapCheckout, mapDispute, mapOrder, mapRefund, mapSubscription, obj, str } from "./map";

/**
 * Payload versions the mapper reads correctly: the pinned one and the previous one (2026-10). Every field map.ts reads
 * has the same name and meaning in both (polar-api-notes §1 "2027-01 breaking changes": the removed fields are ones we
 * never read). The CLI forwarder (`polar webhook listen`) delivers in the organization's current version (2026-10 until
 * 2027-01-11), the dashboard endpoint in its pinned one.
 */
export const ACCEPTED_WEBHOOK_VERSIONS: ReadonlySet<string> = new Set([POLAR_API_VERSION, "2026-10"]);

/** The HMAC keys a secret may sign with (Standard Webhooks form first, then the legacy raw-bytes form). */
export function keysOfSecret(secret: string): Buffer[] {
  const keys: Buffer[] = [];
  if (secret.startsWith("whsec_")) {
    try {
      keys.push(whsecKey(secret));
    } catch {
      // not base64: only the raw form below can match
    }
  }
  keys.push(Buffer.from(secret, "utf8"));
  return keys;
}

export function verifyPolarWebhook(rawBody: string, headers: Headers, secrets: readonly string[], now: Date = new Date()): VerifiedDelivery {
  if (secrets.length === 0) throw new WebhookVerificationError("not_configured");
  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES) throw new WebhookVerificationError("too_large");
  const std = readStandardHeaders(headers);
  const failure = verifyStandardWebhook(rawBody, std, secrets.flatMap(keysOfSecret), Math.floor(now.getTime() / 1000), DEFAULT_TOLERANCE_SEC);
  if (failure) throw new WebhookVerificationError(failure);
  const version = headers.get("webhook-api-version")?.trim() || null;
  if (version && !ACCEPTED_WEBHOOK_VERSIONS.has(version)) throw new WebhookVerificationError("wrong_version");
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw new WebhookVerificationError("bad_json");
  }
  const envelope = obj(body);
  const type = str(envelope?.type);
  // Any well-formed dotted type passes (an unknown one maps to `ignored` with a 200: never a failure that could get the
  // endpoint disabled); only a missing or malformed type is refused.
  if (!envelope || !type || !/^[a-z0-9_]{1,40}(\.[a-z0-9_]{1,40}){1,3}$/.test(type)) throw new WebhookVerificationError("bad_json");
  return { deliveryId: std!.id, type, occurredAt: date(envelope.timestamp), body, apiVersion: deliveryVersion(version, envelope.api_version) };
}

/**
 * Security review L3: the payload version is checked even without the header (Polar sends both: the header and the
 * envelope's `api_version`, polar-api-notes §1). The header or the envelope's version must be present and accepted;
 * when both are present they must agree; neither → `wrong_version`. (An unaccepted header was refused before parsing.)
 */
function deliveryVersion(header: string | null, raw: unknown): string {
  const present = raw !== undefined && raw !== null;
  const fromBody = typeof raw === "string" ? raw.trim() : null;
  if (present && (!fromBody || !ACCEPTED_WEBHOOK_VERSIONS.has(fromBody))) throw new WebhookVerificationError("wrong_version");
  if (header && fromBody && header !== fromBody) throw new WebhookVerificationError("wrong_version");
  const version = header ?? fromBody;
  if (!version) throw new WebhookVerificationError("wrong_version");
  return version;
}

/** Pure: what a verified Polar event means for us. Unknown or irrelevant types are `ignored` (never an error). */
export function mapPolarEvent(delivery: VerifiedDelivery): BillingEvent {
  const data = obj(obj(delivery.body)?.data);
  const type = delivery.type;
  if (!data) return { kind: "ignored", reason: "no_data" };
  if (type.startsWith("subscription.")) {
    if (type === "subscription.migrated") return { kind: "ignored", reason: "migration_event" };
    const snapshot = mapSubscription(data);
    if (!snapshot) return { kind: "ignored", reason: "payload_missing_fields" };
    return { kind: "subscription", snapshot, paymentFailed: type === "subscription.past_due" };
  }
  if (type === "order.created" || type === "order.updated" || type === "order.paid" || type === "order.refunded") {
    const order = mapOrder(data);
    return order ? { kind: "order", order } : { kind: "ignored", reason: "payload_missing_fields" };
  }
  if (type === "refund.created" || type === "refund.updated") {
    const refund = mapRefund(data);
    return refund ? { kind: "refund", refund } : { kind: "ignored", reason: "payload_missing_fields" };
  }
  if (type === "dispute.created" || type === "dispute.updated") {
    const dispute = mapDispute(data);
    return dispute ? { kind: "dispute", dispute } : { kind: "ignored", reason: "payload_missing_fields" };
  }
  if (type === "checkout.updated" || type === "checkout.expired") {
    const checkout = mapCheckout(data);
    return checkout ? { kind: "checkout", checkout } : { kind: "ignored", reason: "payload_missing_fields" };
  }
  return { kind: "ignored", reason: "unhandled_type" };
}

/**
 * The payload kept in webhook_events (180 days): ids, statuses, times, product and amounts only — no names, emails,
 * addresses, tax ids or card details (Polar objects carry all of those).
 */
export function trimPolarPayload(delivery: VerifiedDelivery): Record<string, unknown> {
  const envelope = obj(delivery.body) ?? {};
  const data = obj(envelope.data) ?? {};
  const keep = [
    "id", "status", "created_at", "modified_at", "customer_id", "product_id", "subscription_id", "order_id", "checkout_id",
    "billing_reason", "current_period_start", "current_period_end", "trial_start", "trial_end", "cancel_at_period_end",
    "canceled_at", "ended_at", "ends_at", "past_due_at", "paused_at", "resumes_at", "recurring_interval", "paid",
    "total_amount", "net_amount", "tax_amount", "refunded_amount", "currency", "amount", "reason",
  ];
  const out: Record<string, unknown> = {};
  for (const k of keep) if (data[k] !== undefined) out[k] = data[k];
  const customer = obj(data.customer);
  if (customer?.external_id !== undefined) out.customer_external_id = customer.external_id;
  const pending = obj(data.pending_update);
  if (pending) out.pending_update = { product_id: pending.product_id ?? null, applies_at: pending.applies_at ?? null };
  return { type: delivery.type, timestamp: envelope.timestamp ?? null, api_version: delivery.apiVersion, data: out };
}
