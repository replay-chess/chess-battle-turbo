"use client";

// The contact page's "Manage billing" link (P11 ContactView), flag-aware since P10: Settings › Membership with
// `account-v3` on (a client-side Link), today's billing portal route in a new tab with it off.
import Link from "next/link";
import { useManageBilling } from "@/lib/billing/useManageBilling";

export function ManageBillingLink({ className, children }: { className?: string; children: React.ReactNode }) {
  const manage = useManageBilling();
  return manage.external ? (
    <a href={manage.href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  ) : (
    <Link href={manage.href} prefetch={false} className={className}>
      {children}
    </Link>
  );
}
