"use client";
// "Your Link" + Copy Link (phase-09 plan §4.4 `copied`): the read-only full URL and a button that copies it with the
// Clipboard API. Copied → the button reads "Copied" and an inline polite status says "Link copied. Send it in any chat."
// for 2 s. Without clipboard access (an insecure origin, a refused permission) the field's text is selected and the
// line says "Press ⌘C to copy" (Ctrl+C off Apple platforms). `C` copies too (single-letter rule: not while typing).
import { useEffect, useId, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { SHARE_COPY } from "./challenge-copy";

export const COPIED_MS = 2_000;

function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

export function CopyLinkField({ url, onCopied, forceCopied = false }: { url: string; onCopied?: () => void; forceCopied?: boolean }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<"ok" | "manual" | null>(forceCopied ? "ok" : null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("ok");
      onCopied?.();
    } catch {
      input.current?.select();
      setCopied("manual");
    }
  };

  useEffect(() => {
    if (!copied || forceCopied) return;
    const t = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied, forceCopied]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "c" && e.key !== "C") return;
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      e.preventDefault();
      void copy();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  return (
    <div className="flex flex-col gap-2">
      <label className="ch-lbl" htmlFor={id}>
        {SHARE_COPY.linkLabel}
      </label>
      <div className="flex gap-1.5">
        <Input
          ref={input}
          id={id}
          readOnly
          value={url}
          className="ch-mono min-w-0 flex-1"
          data-testid="challenge-link"
          onFocus={(e) => e.currentTarget.select()}
        />
        <Button variant="primary" className="min-w-[108px]" onClick={() => void copy()} pressed={copied === "ok"} data-testid="challenge-copy">
          {copied === "ok" ? SHARE_COPY.copied : SHARE_COPY.copy}
        </Button>
      </div>
      <span role="status" aria-live="polite" className="ch-copied" data-testid="challenge-copied">
        {copied === "ok" ? (
          <>
            <Check aria-hidden="true" className="size-3.5" /> {SHARE_COPY.copiedLine}
          </>
        ) : copied === "manual" ? (
          <span className="ch-soft">{mac ? SHARE_COPY.copyFallback : "Press Ctrl+C to copy"}</span>
        ) : null}
      </span>
    </div>
  );
}
