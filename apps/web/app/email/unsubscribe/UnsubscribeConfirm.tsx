"use client";
// The one button of the unsubscribe page (ME-17a → ME-17b): POSTs the token, then says it is done. No session, no
// query client: a plain fetch (the page renders for signed-out visitors coming from an email).
import { useState } from "react";
import { Button } from "@/components/ui/button";

type State = "ask" | "sending" | "done" | "expired" | "error";

export function UnsubscribeConfirm({ token, question }: { token: string; question: string }) {
  const [state, setState] = useState<State>("ask");

  async function unsubscribe() {
    setState("sending");
    try {
      const res = await fetch(`/api/email/unsubscribe?t=${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      });
      setState(res.ok ? "done" : res.status === 410 ? "expired" : "error");
    } catch {
      setState("error");
    }
  }

  if (state === "done" || state === "expired") {
    return (
      <div role="status">
        <h1 id="unsubscribe-title" className="mt-3 text-2xl font-semibold">
          {state === "done" ? "You won't get these emails any more." : "This link has expired."}
        </h1>
        <p className="mt-2 text-base text-cb-text-muted">You can change which emails you get in your notification settings.</p>
        <a className="mt-6 inline-flex min-h-11 items-center font-medium underline underline-offset-4" href="/settings/notifications">
          Notification settings
        </a>
      </div>
    );
  }
  return (
    <>
      <h1 id="unsubscribe-title" className="mt-3 text-2xl font-semibold">
        {question}
      </h1>
      <p className="mt-2 text-base text-cb-text-muted">
        You&apos;ll stop getting these emails. Account and billing emails still arrive. You can turn them back on in your notification settings.
      </p>
      {state === "error" ? (
        <p role="alert" className="mt-3 text-sm text-cb-danger">
          Something went wrong. Try again.
        </p>
      ) : null}
      <Button className="mt-6" size="lg" block loading={state === "sending"} loadingLabel="Unsubscribing…" onClick={unsubscribe}>
        Unsubscribe
      </Button>
    </>
  );
}
