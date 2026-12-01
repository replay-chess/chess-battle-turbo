// /checkout/* (phase-11 plan D2, §13.2 WP0 "app/checkout/layout.tsx"). The activation screen polls BIL-2 with TanStack
// Query and listens on the socket for `entitlement:changed`, signed in: it needs Clerk and the query client. Once
// NEXT_PUBLIC_PUBLIC_V3 moves them out of the root layout, <AppProviders> holds them here; off, it renders its
// children only (today's tree).
import { AppProviders } from "@/components/providers/AppProviders";

export default function CheckoutLayout({ children }: { children: React.ReactNode }) {
  return <AppProviders>{children}</AppProviders>;
}
