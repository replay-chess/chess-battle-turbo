"use client";

/**
 * SearchField (P8 plan S5, S9): the catalogue search box, a `type="search"` input with a visually hidden label (the
 * boards' `<label class="vh">`) and a search icon, 48 px tall, max 360 px wide on desktop and full width on phones.
 *
 * Keys (S5): `/` anywhere on the page focuses it (not while another field has focus, not with a modifier); Esc in
 * the field clears a non-empty value (`onClear`), and with an empty value blurs it so the next Esc reaches the page
 * (the filter popover). `busy` shows the S9 `searching` spinner inside the field; previous results stay on screen
 * (the island keeps them). Controlled: the island owns the value.
 */
import { useEffect, useId, useRef } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export type SearchFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onClear?: () => void;
  placeholder?: string;
  busy?: boolean;
  /** Register the page-wide `/` shortcut (one SearchField per page). Default true. */
  shortcut?: boolean;
  className?: string;
  "data-testid"?: string;
};

function typingElsewhere(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

export function SearchField({
  label,
  value,
  onChange,
  onClear,
  placeholder,
  busy = false,
  shortcut = true,
  className,
  "data-testid": testId = "search-field",
}: SearchFieldProps) {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!shortcut) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || typingElsewhere(e.target)) return;
      e.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcut]);

  return (
    <div className={cn("relative w-full max-w-[360px] tabbar:max-w-none", className)} data-testid={testId}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Input
        ref={ref}
        id={id}
        type="search"
        size="lg"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        value={value}
        placeholder={placeholder ?? label}
        leadingIcon={<Search />}
        aria-busy={busy || undefined}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          if (value) {
            e.preventDefault();
            e.stopPropagation();
            (onClear ?? (() => onChange("")))();
          } else {
            e.currentTarget.blur();
          }
        }}
        className="pr-9"
      />
      {busy ? (
        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-cb-text-soft" data-testid={`${testId}-busy`}>
          <Spinner label="Searching" />
        </span>
      ) : null}
    </div>
  );
}
