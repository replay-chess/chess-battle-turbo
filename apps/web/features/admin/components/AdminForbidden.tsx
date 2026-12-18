"use client";
// The in-place forbidden view (phase-12 plan §4.9, §4.10 `forbidden`; board V4Admin): a signed-in member without the
// DB role ADMIN. The page answers 200 with `noindex` (the layout's metadata), since `experimental.authInterrupts` is
// not enabled (interface check §1.2). Copy per acct Q31: "Ask an owner to make you an admin." A client component
// only because the kit's `buttonVariants` lives in a client module.
import Link from "next/link";
import { Lock } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

export function AdminForbidden({ username }: { username: string | null }) {
  return (
    <section
      data-testid="admin-forbidden"
      className="mx-auto flex w-full max-w-[520px] flex-col items-center gap-3 border border-cb-border bg-cb-surface px-8 py-11 text-center"
    >
      <Lock aria-hidden className="size-7 text-cb-text-secondary" strokeWidth={1.5} />
      <h2 className="m-0 font-serif text-heading font-normal">You need admin access</h2>
      <p className="m-0 text-cb-text-secondary">
        {username ? `Signed in as ${username}. ` : ""}Ask an owner to make you an admin.
      </p>
      <Link href="/home" className={buttonVariants({ variant: "primary" })}>
        Back to the App
      </Link>
    </section>
  );
}
