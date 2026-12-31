"use client";

// "Copy" for the v3 press kit's boilerplate: the kit's secondary button (44 px), "Copied" for 1.5 s. When the clipboard
// is unavailable (permissions, an insecure context) nothing happens: the text is on screen to select by hand.
import { useState } from "react";
import { MKT_BTN_SECONDARY } from "@/components/marketing/styles";
import { cn } from "@/lib/utils";

export function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={cn(MKT_BTN_SECONDARY, "cursor-pointer")}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          // see above
        }
      }}
    >
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
