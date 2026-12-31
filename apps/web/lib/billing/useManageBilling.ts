"use client";

// The Manage Billing target for the signed-in viewer (./manage-billing.ts): `account-v3` from the viewer payload
// (useFlag reads the query cache only; signed out or not loaded yet → the registry default, i.e. today's portal link).
import { useFlag } from "@/lib/flags/client";
import { manageBilling, type ManageBilling } from "./manage-billing";

export function useManageBilling(): ManageBilling {
  return manageBilling(useFlag("account-v3"));
}
