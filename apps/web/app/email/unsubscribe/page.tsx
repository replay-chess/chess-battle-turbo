// ME-17a `GET /email/unsubscribe?t=` (phase-10 plan §7.1, §7.3): the page behind every bulk email's unsubscribe link.
// It verifies the signed token (no database, no session: route class public_static) and only ASKS: mail scanners
// prefetch links, so nothing is written on GET. The button POSTs ME-17b (`/api/email/unsubscribe?t=`). A bad or
// expired token reads "This link has expired." with the way to Settings. noindex, no-store.
import type { Metadata } from "next";
import { checkUnsubscribeToken, UNSUBSCRIBE_LABEL } from "@/lib/notify/unsubscribe.server";
import { UnsubscribeConfirm } from "./UnsubscribeConfirm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Email preferences",
  robots: { index: false, follow: false },
};

export default async function UnsubscribePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).t;
  const token = typeof raw === "string" ? raw : null;
  const check = checkUnsubscribeToken(token, new Date());
  const question = !check.ok
    ? null
    : check.kind === "all"
      ? "Stop all ReplayChess emails?"
      : `Stop ${UNSUBSCRIBE_LABEL[check.kind]} emails?`;
  return (
    <main className="flex min-h-dvh items-center justify-center bg-cb-bg px-4 py-10 font-sans text-cb-text">
      <section className="w-full max-w-md rounded-xl border border-cb-border bg-cb-surface p-6 shadow-sm" aria-labelledby="unsubscribe-title">
        <p className="text-sm font-semibold tracking-wide">ReplayChess</p>
        {question && token ? (
          <UnsubscribeConfirm token={token} question={question} />
        ) : (
          <>
            <h1 id="unsubscribe-title" className="mt-3 text-2xl font-semibold">
              This link has expired.
            </h1>
            <p className="mt-2 text-base text-cb-text-muted">You can choose which emails you get in your notification settings.</p>
            <a className="mt-6 inline-flex min-h-11 items-center font-medium underline underline-offset-4" href="/settings/notifications">
              Notification settings
            </a>
          </>
        )}
      </section>
    </main>
  );
}
