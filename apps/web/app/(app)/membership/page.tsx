// `/membership` (fix-r14b item 5): P10's static rule sent it to `/settings/membership` for everyone, a 404 while
// `account-v3` is off (the settings shell's gate). Per viewer now: the settings page with the flag, pricing without it;
// the query passes through (`?reason=payment_failed`).
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";
import { membershipTarget } from "@/lib/routing/legacy-targets";

export const dynamic = "force-dynamic";

export default async function MembershipPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) q.append(k, x);
  const search = q.toString() ? `?${q}` : "";
  const flags = await getFlags(await getViewer());
  redirect(membershipTarget(flags["account-v3"] === true, search));
}
