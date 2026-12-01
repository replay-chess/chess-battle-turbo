"use client";

// The 500 page's "Event ID 7f3c2a91e04b" + Copy (phase-11 plan §4 S17; board V3Error500): the first 12 characters
// shown, all 32 copied (`navigator.clipboard.writeText`; without it the id is selected so the visitor can copy it), the
// button reads "Copied" for 1.6 s and a polite live region announces it.
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { MKT_BTN_TEXT } from "@/components/marketing/styles";
import { shortEventId } from "@/lib/errors/route-error";
import { cn } from "@/lib/utils";

export const COPIED_MS = 1_600;

export function EventId({ eventId }: { eventId: string }) {
  const [copied, setCopied] = useState(false);
  // Without clipboard access the whole id is shown and selected instead.
  const [full, setFull] = useState(false);
  const text = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(id);
  }, [copied]);

  const selectId = () => {
    const el = text.current;
    const sel = window.getSelection();
    if (!el || !sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(eventId);
      setCopied(true);
    } catch {
      setFull(true);
      requestAnimationFrame(selectId);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-center gap-2" data-testid="event-id">
      <span className="font-mono text-[0.8125rem] text-cb-text-secondary">
        Event ID{" "}
        <span ref={text} data-testid="event-id-value" data-full={eventId}>
          {full ? eventId : shortEventId(eventId)}
        </span>
      </span>
      <button type="button" onClick={copy} className={cn(MKT_BTN_TEXT, "min-h-9 gap-1.5 tap-target")} data-testid="event-id-copy">
        {copied ? <Check aria-hidden="true" size={14} /> : <Copy aria-hidden="true" size={14} />}
        {copied ? "Copied" : "Copy"}
        <span className="sr-only"> the full event ID</span>
      </button>
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </div>
  );
}
