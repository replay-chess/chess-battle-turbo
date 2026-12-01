"use client";

// The public Learn pages (Phase 8) use TanStack Query in two islands (the openings search, lesson progress). Before
// Phase 11 the root layout provided the client; with NEXT_PUBLIC_PUBLIC_V3 on the root no longer does (plan D2: the
// marketing shell has no Clerk and no TanStack Query). This provider fills the gap for the (learn) group only: when a
// client is already in context (the switch off, or a parent that mounts AppProviders) it renders its children as they
// are; otherwise it provides the browser's shared client. No Clerk either way.
import { useContext } from "react";
import { QueryClientContext, QueryClientProvider } from "@tanstack/react-query";
import { getQueryClient } from "@/lib/api/query-client";

export function LearnQueryProvider({ children }: { children: React.ReactNode }) {
  const existing = useContext(QueryClientContext);
  if (existing) return children;
  return <QueryClientProvider client={getQueryClient()}>{children}</QueryClientProvider>;
}
