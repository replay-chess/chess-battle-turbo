// A mapped Clerk error as field text (phase-11 plan §8.4): the message, then its link ("No account uses this email.
// <Sign up instead>?"), carrying the typed email and the return path. Never Clerk's own text.
import Link from "next/link";
import type { MappedClerkError } from "@/lib/auth/clerk-errors";

/** `/path?k=v…` with empty values left out (a query already on `path` is kept). */
export function authHref(path: string, params: Record<string, string | null | undefined>): string {
  const [base, existing = ""] = path.split("?", 2);
  const q = new URLSearchParams(existing);
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${base}?${s}` : (base ?? path);
}

const LINK_PATH = { "sign-up": "/sign-up", "sign-in": "/sign-in", reset: "/reset-password" } as const;

export function ErrorText({ error, email, returnPath }: { error: MappedClerkError; email: string; returnPath: string | null }) {
  if (!error.link) return <>{error.message}</>;
  const href = authHref(LINK_PATH[error.link.to], { email: email.trim() || null, redirect_url: returnPath });
  return (
    <>
      {error.message}{" "}
      <Link href={href} prefetch={false} className="tap-target text-cb-text underline underline-offset-2" data-testid="auth-error-link">
        {error.link.label}
      </Link>
      {error.link.suffix}
    </>
  );
}
