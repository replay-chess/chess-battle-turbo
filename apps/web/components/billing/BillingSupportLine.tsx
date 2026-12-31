// The line shown where "Manage Billing" could only bounce (tester F1, 975dac41): a member without a billing provider
// customer (a membership set up by hand) has no portal to open, so the page says who handles their billing, with the
// support address as a mailto link. Server-renderable (no state, no handlers).
import { BILLING_BY_SUPPORT_LEAD, SUPPORT_EMAIL } from "@/lib/billing/copy";
import { cn } from "@/lib/utils";

export function BillingSupportLine({ lead, className, "data-testid": testId = "billing-support-line" }: { lead?: string; className?: string; "data-testid"?: string }) {
  return (
    <p className={cn("m-0 text-xs text-cb-text-soft", className)} data-testid={testId}>
      {lead ? `${lead} ` : null}
      {BILLING_BY_SUPPORT_LEAD}{" "}
      <a href={`mailto:${SUPPORT_EMAIL}`} className="text-cb-text underline underline-offset-3">
        {SUPPORT_EMAIL}
      </a>
    </p>
  );
}
