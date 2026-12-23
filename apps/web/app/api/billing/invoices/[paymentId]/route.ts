// BIL-5 `GET /api/billing/invoices/{paymentId}` (phase-10 plan §7.1, §7.3): one invoice. `paymentId` is the provider's
// order id (the BIL-4 rows). `auth:"owner"`: the order's customer must be the viewer's own customer, else 404 (never
// "forbidden": a probe learns nothing). The answer is a 302 to the provider's short-lived invoice URL (the provider
// renders the PDF; nothing is streamed through us), `private, no-store`. Rate limit `invoice` 30 / 3600 s (durable).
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
      if (err instanceof BillingProviderError && err.kind === "not_found") throw new ApiError("not_found", { message: "No such invoice." });
      throw providerError(err, "error");
    }
    return new Response(null, {
      status: 302,
      headers: { Location: url, "Cache-Control": "private, no-store" },
    });
  },
);
