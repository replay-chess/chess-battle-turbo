// /dev/throw/app (owner WP-D; reached from /dev/throw?where=page): an (app) page that throws while rendering, so the
// (app) group's error boundary renders inside the shell with HTTP 500. Dev and test app envs only (404 elsewhere).
import { notFound } from "next/navigation";
import { DevThrowError } from "@/lib/errors/dev-throw";
import { devRoutesEnabled } from "@/lib/env";

export const dynamic = "force-dynamic";

export default function DevThrowAppPage(): never {
  if (!devRoutesEnabled()) notFound();
  throw new DevThrowError("page");
}
