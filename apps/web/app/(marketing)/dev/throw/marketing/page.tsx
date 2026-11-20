// /dev/throw/marketing (owner WP-D; reached from /dev/throw?where=marketing): a (marketing) page that throws while
// rendering, so the marketing shell's error boundary renders with HTTP 500. Dev and test app envs only (404 elsewhere).
import { notFound } from "next/navigation";
import { DevThrowError } from "@/lib/errors/dev-throw";
import { devRoutesEnabled } from "@/lib/env";

export const dynamic = "force-dynamic";

export default function DevThrowMarketingPage(): never {
  if (!devRoutesEnabled()) notFound();
  throw new DevThrowError("marketing");
}
