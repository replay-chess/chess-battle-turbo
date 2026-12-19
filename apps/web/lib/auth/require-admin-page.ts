// The admin gate for server pages and layouts (phase-12 plan §4.9, §11.2; interface check §1.2, D-B). Layouts do not
// re-run on soft navigation, so the admin layout AND every admin page call it.
//
//   const access = await requireAdminPage({ returnTo: "/admin/positions" });
//   if (!access.admin) return <AdminForbidden username={access.username} />;
//
// - signed out → /sign-in?redirect_url=<returnTo> (middleware's signed-in class does this first; this is the backstop)
// - signed in without the DB role ADMIN → `{ admin: false }`: the page renders the forbidden view in place (200 with
//   `noindex`; `experimental.authInterrupts` is not enabled, so no `forbidden()`). The Clerk `role` claim is never
//   trusted: `viewer.role` comes from the users row (getViewer()).
//
// `admin-v3` (WEB/lib/flags/registry/p12.ts) decides which console a viewer sees: `adminV3For(viewer)` is the one reader
// (pages, the layout, and route()'s `gate` on the new admin APIs, which 404 while it is off). A test seam replaces it.
import "server-only";
import { redirect } from "next/navigation";
import { getFlags } from "@/lib/flags";
import { getViewer, type Viewer } from "./viewer";

export type AdminPageAccess =
  | { admin: true; viewer: Viewer; username: string | null }
  | { admin: false; viewer: Viewer; username: string | null };

type AdminV3Flag = (viewer: Viewer | null) => Promise<boolean>;

const defaultFlag: AdminV3Flag = async (viewer) => (await getFlags(viewer))["admin-v3"];
let flag: AdminV3Flag = defaultFlag;

/** `admin-v3` for this viewer (null: signed out). */
export function adminV3For(viewer: Viewer | null): Promise<boolean> {
  return flag(viewer);
}

/** Test seam: replaces the flag reader; returns the restore function. */
export function setAdminV3Flag(next: AdminV3Flag): () => void {
  const previous = flag;
  flag = next;
  return () => {
    flag = previous;
  };
}

/** route()'s `gate` for the v3 admin APIs: false → 404 (after the 401/403 checks, so it never helps a non-admin). */
export const adminV3Gate = (viewer: Viewer): Promise<boolean> => adminV3For(viewer);

/** The sign-in URL that returns to `returnTo` (a same-origin path). */
export function adminSignInUrl(returnTo: string): string {
  const safe = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/admin";
  return `/sign-in?redirect_url=${encodeURIComponent(safe)}`;
}

/** The viewer's public handle for the forbidden copy ("Signed in as knightowl_88"): the P10 username, else the name. */
export async function viewerHandle(viewer: Viewer): Promise<string | null> {
  try {
    const { prisma } = await import("@/lib/prisma");
    const row = await prisma.user.findUnique({ where: { id: viewer.id }, select: { username: true } });
    const handle = row?.username ?? viewer.user.name ?? null;
    return handle && !handle.includes("@") ? handle : null;
  } catch {
    return null;
  }
}

export async function requireAdminPage(options: { returnTo?: string } = {}): Promise<AdminPageAccess> {
  const viewer = await getViewer();
  if (!viewer) redirect(adminSignInUrl(options.returnTo ?? "/admin"));
  if (viewer.role === "admin") return { admin: true, viewer, username: null };
  return { admin: false, viewer, username: await viewerHandle(viewer) };
}
