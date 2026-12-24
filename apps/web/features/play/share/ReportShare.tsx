"use client";

// "Report Position" on `/s/<code>` (docs/native/BACKEND-COMPLIANCE.md C14; Apple 1.2, Google's user-generated content
// policy): on a position that shows what its sharer wrote (a note, their name), for everyone but the sharer. Signed in:
// the reason, an optional note and P5's `POST /api/reports` (`shared_position`). Signed out: a mail to support with the
// link in it, because a report endpoint without an account would be open to abuse. The dialog loads on the first click.
import { useState } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { SHARE_COPY } from "./copy";
import { reportMailHref } from "./share-state";

const ReportShareDialog = dynamic(() => import("./ReportShareDialog"), { ssr: false });

export type ReportShareProps = {
  code: string;
  /** The absolute link, for the mail. */
  link: string;
  signedIn: boolean;
  /** /dev/ui demo: no network. */
  demo?: boolean;
};

export function ReportShare({ code, link, signedIn, demo = false }: ReportShareProps) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  if (!signedIn) {
    return (
      <Button asChild variant="text" size="sm" className="self-start">
        <a href={reportMailHref(link)} data-testid="share-report">
          {SHARE_COPY.report}
        </a>
      </Button>
    );
  }
  return (
    <>
      <Button
        variant="text"
        size="sm"
        className="self-start"
        data-testid="share-report"
        onClick={() => {
          setLoaded(true);
          setOpen(true);
        }}
      >
        {SHARE_COPY.report}
      </Button>
      {loaded ? <ReportShareDialog open={open} onOpenChange={setOpen} code={code} demo={demo} /> : null}
    </>
  );
}
