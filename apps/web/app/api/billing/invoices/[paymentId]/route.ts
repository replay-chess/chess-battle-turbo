// BIL-5 `GET /api/billing/invoices/{paymentId}` (phase-10 plan §7.1, §7.3): one invoice PDF, streamed from the payment
// provider (seam: `retrievePayment`, `invoicePdf`). `auth:"owner"`: the payment's customer must be the viewer's own
// customer, else 404 (never "forbidden": a probe learns nothing). `private, no-store` + `Content-Disposition:
// attachment`. Rate limit `invoice` 30 / 3600 s (durable). 404 while `account-v3` is off for the viewer.
import type { InvoiceParams } from "@repo/contracts/http/billing";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { providerError, requireBillingApi } from "@/lib/billing/membership-actions.server";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const GET = route(
  {
    ...accountEndpoints.billingInvoice,
    gate: accountV3Gate,
    owner: async (ctx) => {
      const customerId = ctx.viewer?.billing.dodoCustomerId;
      if (!customerId) return false;
      const api = await requireBillingApi();
      try {
        const payment = await api.retrievePayment((ctx.params as InvoiceParams).paymentId);
        return payment.customerId === customerId;
      } catch (err) {
        const status = (err as { status?: unknown } | null)?.status;
        if (status === 404) return false;
        throw providerError(err, "error");
      }
    },
  },
  async (ctx) => {
    const api = await requireBillingApi();
    let body: ReadableStream<Uint8Array>;
    try {
      body = await api.invoicePdf((ctx.params as InvoiceParams).paymentId);
    } catch (err) {
      if ((err as { status?: unknown } | null)?.status === 404) throw new ApiError("not_found", { message: "No such invoice." });
      throw providerError(err, "error");
    }
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="invoice-${(ctx.params as InvoiceParams).paymentId}.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  },
);
