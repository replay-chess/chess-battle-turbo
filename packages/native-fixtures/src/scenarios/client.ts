// Which endpoints the apps call. The rest of the registry is for the website, the workers and other servers
// (docs/native/analysis/00-index.md §2, "Endpoints the apps never call").
import type { EndpointId } from "@repo/contracts/http/registry";
import { ENDPOINTS } from "../writer";

/** Client endpoints the apps never call. member-default still answers most of them. */
export const WEB_ONLY: ReadonlySet<string> = new Set([
  "accounts.lichess.start", "accounts.lichess.callback", "me.push.create", "billing.checkout", "billing.portal", "subscription.paymentMethod", "email.unsubscribe", "feedback.create",
  "returnTarget.get", "customerPortal.get", "profile.alias", "subscription.get", "session.clear", "healthcheck.get", "catalog.legacy.pickers",
]);
const NOT_CLIENT = /^\/api\/(admin|internal|cron|dev|webhook|test)(\/|$)/;

export const CLIENT = ENDPOINTS.filter((e) => !NOT_CLIENT.test(e.path) && !["webhook", "cron", "internal", "admin"].includes(e.auth));
export const CLIENT_IDS: ReadonlySet<EndpointId> = new Set(CLIENT.map((e) => e.id as EndpointId));
