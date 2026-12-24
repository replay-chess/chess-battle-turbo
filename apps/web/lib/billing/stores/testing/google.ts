// Google Play in memory: the Play Developer API, Google's token endpoint and its public keys, behind the store fetch
// seam; and signed Pub/Sub pushes. Payload shapes follow the androidpublisher v3 reference. Never imported by app code.
import { randomUUID } from "node:crypto";
import { signJwt } from "../jwt";
import { testRsa } from "./x509";

export const TEST_PACKAGE = "tech.playchess.app";
export const PLAY_PRODUCTS = { monthly: "coaching:monthly", yearly: "coaching:yearly", lifetime: "coaching_lifetime" } as const;
export const PUSH_AUDIENCE = "https://test.invalid/api/webhook/google-play";
export const PUSH_ACCOUNT = "rtdn-push@test-project.iam.gserviceaccount.com";
export const API_ACCOUNT = "play-api@test-project.iam.gserviceaccount.com";

export function playSubscription(over: Record<string, unknown> = {}, item: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "androidpublisher#subscriptionPurchaseV2",
    startTime: "2026-12-20T10:00:00.123Z",
    regionCode: "IN",
    subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
    latestOrderId: "GPA.3300-0000-0000-00001",
    testPurchase: {},
    acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
    lineItems: [
      {
        productId: "coaching",
        expiryTime: "2027-01-20T10:00:00.123Z",
        latestSuccessfulOrderId: "GPA.3300-0000-0000-00001",
        autoRenewingPlan: { autoRenewEnabled: true, recurringPrice: { currencyCode: "INR", units: "499" } },
        offerDetails: { basePlanId: "monthly" },
        offerPhase: { basePrice: {} },
        ...item,
      },
    ],
    ...over,
  };
}

export function playProduct(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "androidpublisher#productPurchase",
    purchaseTimeMillis: String(Date.parse("2026-12-20T10:00:00Z")),
    purchaseState: 0,
    consumptionState: 0,
    orderId: "GPA.3300-0000-0000-00009",
    purchaseType: 0,
    acknowledgementState: 0,
    regionCode: "IN",
    ...over,
  };
}

export type FakeGoogle = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** By purchase token: what the API answers. A number is an HTTP status. */
  purchases: Map<string, Record<string, unknown> | number>;
  acknowledged: string[];
  calls: string[];
  serviceAccountJson: string;
  push(notification: Record<string, unknown>, o?: { messageId?: string; claims?: Record<string, unknown>; kid?: string; packageName?: string; eventTime?: Date }): { body: string; authorization: string; messageId: string };
};

export function fakeGoogle(clock: () => Date): FakeGoogle {
  const api = testRsa();
  const signer = testRsa();
  const purchases: FakeGoogle["purchases"] = new Map();
  const acknowledged: string[] = [];
  const calls: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  return {
    purchases,
    acknowledged,
    calls,
    serviceAccountJson: JSON.stringify({ type: "service_account", client_email: API_ACCOUNT, private_key: api.privatePem }),
    async fetch(url, init) {
      const u = new URL(url);
      calls.push(`${init.method ?? "GET"} ${u.host}${u.pathname.replace(/tokens\/[^:]+/, "tokens/…")}`);
      if (u.href === "https://www.googleapis.com/oauth2/v3/certs") return json({ keys: [{ ...signer.jwk, kid: "k1", alg: "RS256", use: "sig" }] });
      if (u.href === "https://oauth2.googleapis.com/token") return json({ access_token: "access-1", expires_in: 3599, token_type: "Bearer" });
      const m = /^\/androidpublisher\/v3\/applications\/([^/]+)\/purchases\/(subscriptionsv2|subscriptions\/[^/]+|products\/[^/]+)\/tokens\/([^/:]+)(:acknowledge)?$/.exec(u.pathname);
      if (u.host !== "androidpublisher.googleapis.com" || !m || m[1] !== TEST_PACKAGE) return json({ error: { status: "NOT_FOUND" } }, 404);
      if (new Headers(init.headers).get("authorization") !== "Bearer access-1") return json({ error: { status: "UNAUTHENTICATED" } }, 401);
      const token = decodeURIComponent(m[3]!);
      const hit = purchases.get(token);
      if (hit === undefined) return json({ error: { code: 404, status: "NOT_FOUND", errors: [{ reason: "purchaseTokenNotFound" }] } }, 404);
      if (typeof hit === "number") return json({ error: { status: "ERROR" } }, hit);
      if (!m[4]) return json(hit);
      acknowledged.push(token);
      purchases.set(token, { ...hit, acknowledgementState: "subscriptionState" in hit ? "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" : 1 });
      return new Response("", { status: 200 });
    },
    push(notification, o = {}) {
      const now = clock();
      const iat = Math.floor(now.getTime() / 1000);
      const messageId = o.messageId ?? randomUUID();
      const data = { version: "1.0", packageName: o.packageName ?? TEST_PACKAGE, eventTimeMillis: String((o.eventTime ?? now).getTime()), ...notification };
      const claims = { iss: "https://accounts.google.com", aud: PUSH_AUDIENCE, azp: "1", sub: "1", email: PUSH_ACCOUNT, email_verified: true, iat, exp: iat + 3600, ...o.claims };
      return {
        messageId,
        body: JSON.stringify({ message: { attributes: {}, data: Buffer.from(JSON.stringify(data)).toString("base64"), messageId, message_id: messageId, publishTime: now.toISOString() }, subscription: "projects/test-project/subscriptions/rtdn" }),
        authorization: `Bearer ${signJwt("RS256", signer.privatePem, claims, { kid: o.kid ?? "k1" })}`,
      };
    },
  };
}
