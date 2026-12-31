// /dev/throw (phase-11 plan §12.0 X12 test hook, §12.3 errors.spec, owner test script step 4; owner WP-D): a page that
// fails on purpose, so every error boundary can be reached for real (status 500, the boundary's chrome, Sentry, the
// report). Dev and test app envs only (the dev layout's devRoutesEnabled() → 404 elsewhere; prod-guard.spec probes it).
//
//   ?where=page        → /dev/throw/app        an (app) page throws: the (app) boundary inside the shell
//   ?where=marketing   → /dev/throw/marketing  a (marketing) page throws: the marketing shell's boundary
//   ?where=auth        → /dev/throw/auth       an (auth) page throws: the auth group's boundary (marketing chrome)
//   ?where=root        this page throws: no group boundary above it, so the root boundary (app/error.tsx)
//   ?where=layout      a client error the root boundary hands on: the global error page (lib/errors/dev-throw.ts)
import { DevThrowError, devThrowWhere } from "@/lib/errors/dev-throw";
import { devRoutesEnabled } from "@/lib/env";
import { notFound, redirect } from "next/navigation";
import { LayoutThrower } from "./LayoutThrower";

export const dynamic = "force-dynamic";

const IN_GROUP = { page: "/dev/throw/app", marketing: "/dev/throw/marketing", auth: "/dev/throw/auth" } as const;

export default async function DevThrowPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!devRoutesEnabled()) notFound();
  const where = devThrowWhere((await searchParams).where);
  if (where === "page" || where === "marketing" || where === "auth") redirect(IN_GROUP[where]);
  if (where === "layout") return <LayoutThrower />;
  throw new DevThrowError("root");
}
