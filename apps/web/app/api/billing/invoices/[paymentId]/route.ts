// BIL-5 `GET /api/billing/invoices/{paymentId}` (phase-10 plan §7.1, §7.3): one invoice. `paymentId` is the provider's
// order id (the BIL-4 rows). `auth:"owner"`: the order's customer must be the viewer's own customer, else 404 (never
// "forbidden": a probe learns nothing). The answer is a 302 to the provider's short-lived invoice URL (the provider
// renders the PDF; nothing is streamed through us), `private, no-store`. Rate limit `invoice` 30 / 3600 s (durable).
// The provider generates invoices asynchronously: one it has not generated yet answers 503 `unavailable {reason:
// "invoice_pending"}` with Retry-After ("being prepared, try again shortly"), never a 502.
// 404 while `account-v3` is off for the viewer.
import type { InvoiceParams } from "@repo/contracts/http/billing";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { providerError, requireBillingApi } from "@/lib/billing/membership-actions.server";
import { BillingProviderError } from "@/lib/billing/providers/types";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** How long a member waits before asking again for an invoice the provider is still generating. */
const INVOICE_PENDING_RETRY_SEC = 10;

export const GET = route(
  {
    ...accountEndpoints.billingInvoice,
    gate: accountV3Gate,
    owner: async (ctx) => {
      const customerId = ctx.viewer?.billing.billingCustomerId;
      if (!customerId) return false;
      const api = await requireBillingApi();
      try {
        const order = await api.retrieveOrder((ctx.params as InvoiceParams).paymentId);
        return order.customerId === customerId;
      } catch (err) {
        if (err instanceof BillingProviderError && err.kind === "not_found") return false;
        throw providerError(err, "error");
      }
    },
  },
  async (ctx) => {
    const api = await requireBillingApi();
    let url: string;
    try {
      url = await api.invoiceUrl((ctx.params as InvoiceParams).paymentId);
    } catch (err) {
      // The owner check above read the order, so it exists: a "not found" (or an answer without a URL) after the
      // provider's generate call means the invoice is still being generated (asynchronous at the provider). Retryable.
      if (err instanceof BillingProviderError && (err.kind === "not_found" || err.kind === "bad_response")) {
        throw new ApiError("unavailable", {
          message: "Your invoice is being prepared. Try again shortly.",
          retryAfterSec: INVOICE_PENDING_RETRY_SEC,
          details: { reason: "invoice_pending" },
        });
      }
      throw providerError(err, "error");
    }
    return new Response(null, {
      status: 302,
      headers: { Location: url, "Cache-Control": "private, no-store" },
    });
  },
);
