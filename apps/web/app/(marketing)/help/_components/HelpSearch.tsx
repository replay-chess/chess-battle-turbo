"use client";

// The Help center's interactive part (phase-11 plan S8; board V3Help states `default`, `no_results`): the search
// field, the topic list, the answers panel, "Still stuck?" and "Popular articles". The data comes from the server
// page (content/help.ts) as plain props; search and deep links are lib/help/search.ts (pure).
//
// - Typing filters across every topic (normalised substring, tokens AND-ed, 120 ms debounce); a topic button clears
//   the query; the result count is announced in a polite live region.
// - `/` focuses the search (fine pointer, outside inputs; SPEC D20); Esc in the field clears it.
// - Deep links: `#<topic>` selects a topic; `#<answer>` (`#fair-use`, the answer's own element id, so the fragment
//   matches it) and the older `#a-<answer>` open the answer and scroll it into the panel. Opening an answer by hand records `help_answer_opened`.
// - Popular "Link Chess.com" goes to Settings for a signed-in visitor (cookie hint), else to Getting started.
// Telemetry (consent-gated, no query text): help_viewed, help_topic_selected, help_searched (1 s debounce, length and
// count), help_no_results, help_answer_opened, help_contact_clicked.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAuthHint } from "@/components/marketing/AuthHint";
import { MKT_BTN_SECONDARY, MKT_LABEL } from "@/components/marketing/styles";
import { track } from "@/lib/analytics/track";
import { resolveHelpHash, searchHelp } from "@/lib/help/search";
import { cn } from "@/lib/utils";

export type HelpSearchTopic = { id: string; name: string; description: string; count: number };
export type HelpSearchAnswer = { id: string; topic: string; q: string; a: string; links?: readonly { label: string; href: string }[] };
export type HelpPopular = { id: string; label: string; title: string; body: string; href: string; signedInHref?: string };

const SEARCH_DEBOUNCE_MS = 120;
const TRACK_DEBOUNCE_MS = 1000;

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

export function HelpSearch({
  topics,
  answers,
  popular,
  initialQuery = "",
  demo = false,
}: {
  topics: readonly HelpSearchTopic[];
  answers: readonly HelpSearchAnswer[];
  popular: readonly HelpPopular[];
  /** Dev demo: start with this query (the `no_results` state). */
  initialQuery?: string;
  demo?: boolean;
}) {
  const [topic, setTopic] = useState(topics[0]!.id);
  const [input, setInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const hint = useAuthHint();

  const results = query.trim() ? searchHelp(answers, query) : answers.filter((a) => a.topic === topic);
  const searching = query.trim().length > 0;
  const noResults = searching && results.length === 0;

  // help_viewed once.
  useEffect(() => {
    track("help_viewed", {}, { demo });
  }, [demo]);

  // Debounce the filter (120 ms) and the search telemetry (1 s, length and count only).
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(input), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [input]);
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    const t = window.setTimeout(() => {
      const n = searchHelp(answers, q).length;
      track("help_searched", { q_len: Math.min(q.length, 200), results: Math.min(n, 200) }, { demo });
      if (n === 0) track("help_no_results", { q_len: Math.min(q.length, 200) }, { demo });
    }, TRACK_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query, answers, demo]);

  // `/` focuses the search on a fine pointer, outside fields.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      if (!window.matchMedia("(pointer: fine)").matches) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Deep links: on load and on every hash change.
  useEffect(() => {
    const apply = () => {
      const hit = resolveHelpHash(window.location.hash, topics.map((t) => t.id), answers);
      if (!hit) return;
      setInput("");
      setQuery("");
      setTopic(hit.topic);
      if (hit.answer) {
        const id = hit.answer;
        setOpen(new Set([id]));
        requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "nearest" }));
      }
    };
    apply();
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, [topics, answers]);

  const pickTopic = (id: string) => {
    setTopic(id);
    setInput("");
    setQuery("");
    setOpen(new Set());
    panelRef.current?.scrollTo?.({ top: 0 });
    track("help_topic_selected", { topic: id }, { demo });
  };

  const toggle = (id: string, isOpen: boolean) => {
    setOpen((prev) => {
      if (prev.has(id) === isOpen) return prev;
      const next = new Set(prev);
      if (isOpen) next.add(id);
      else next.delete(id);
      return next;
    });
    if (isOpen) track("help_answer_opened", { answer_id: id }, { demo });
  };

  const liveText = searching ? (noResults ? "No answers" : `${results.length} ${results.length === 1 ? "answer" : "answers"}`) : "";

  return (
    <>
      {/* Row 1, right: search */}
      <div className="relative min-[900px]:col-start-2 min-[900px]:row-start-1">
        <label htmlFor="help-search" className="sr-only">
          Search help
        </label>
        <span className="pointer-events-none absolute top-[15px] left-3.5 text-cb-text-soft">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </span>
        <input
          ref={searchRef}
          id="help-search"
          type="search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setInput("");
              setQuery("");
            }
          }}
          placeholder="Search, e.g. “import games”"
          autoComplete="off"
          data-testid="help-search"
          className="h-12 w-full border border-cb-border-strong bg-cb-surface pr-12 pl-11 text-[0.9375rem] text-cb-text outline-offset-[-1px] placeholder:text-cb-text-soft focus:outline-2 focus:outline-cb-text [&::-webkit-search-cancel-button]:appearance-none"
        />
        {/* The kit's clear control in place of the browser's (WebKit drew a system-blue one: FIX-1, verify-1 UI m10). */}
        {input ? (
          <button
            type="button"
            aria-label="Clear search"
            data-testid="help-search-clear"
            onClick={() => {
              setInput("");
              setQuery("");
              searchRef.current?.focus();
            }}
            className="absolute top-0.5 right-0.5 flex size-11 cursor-pointer items-center justify-center border-0 bg-transparent text-cb-text-soft hover:text-cb-text focus-visible:outline-2 focus-visible:outline-cb-text"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        ) : null}
        <span className="sr-only" aria-live="polite" data-testid="help-live">
          {liveText}
        </span>
      </div>

      {/* Row 2, left: topics (a chip row on narrow screens) */}
      <div
        role="group"
        aria-label="Topics"
        data-testid="help-topics"
        className="flex min-h-0 gap-2 overflow-x-auto max-[899px]:-mx-1 max-[899px]:px-1 max-[899px]:pb-1 min-[900px]:col-start-1 min-[900px]:row-start-2 min-[900px]:grid min-[900px]:auto-rows-[minmax(56px,auto)] min-[900px]:vh640:auto-rows-[minmax(44px,auto)] min-[900px]:gap-0 min-[900px]:overflow-hidden min-[900px]:border min-[900px]:border-cb-border min-[900px]:bg-cb-surface"
      >
        {topics.map((t) => {
          const pressed = !searching && t.id === topic;
          return (
            <button
              key={t.id}
              id={t.id}
              type="button"
              aria-pressed={pressed}
              onClick={() => pickTopic(t.id)}
              className={cn(
                "flex cursor-pointer items-center justify-between gap-2.5 text-left text-sm text-cb-text-soft",
                "max-[899px]:min-h-11 max-[899px]:flex-none max-[899px]:border max-[899px]:border-cb-border-strong max-[899px]:bg-cb-surface max-[899px]:px-3.5 max-[899px]:aria-pressed:border-cb-accent max-[899px]:aria-pressed:bg-cb-accent max-[899px]:aria-pressed:text-cb-accent-fg",
                "min-[900px]:border-0 min-[900px]:border-b min-[900px]:border-l-2 min-[900px]:border-b-cb-border min-[900px]:border-l-transparent min-[900px]:bg-transparent min-[900px]:px-3.5 min-[900px]:py-2 min-[900px]:last:border-b-0 min-[900px]:hover:bg-cb-bg min-[900px]:aria-pressed:border-l-cb-accent min-[900px]:aria-pressed:bg-cb-fill min-[900px]:aria-pressed:text-cb-text",
              )}
            >
              <span className="flex flex-col gap-0.5 leading-[1.3]">
                <span className={cn("font-medium", pressed ? "max-[899px]:text-cb-accent-fg" : "text-cb-text")}>{t.name}</span>
                <span className="text-xs text-cb-text-soft max-[899px]:hidden vh640:hidden">{t.description}</span>
              </span>
              <span className="font-mono text-xs max-[899px]:hidden">{t.count}</span>
            </button>
          );
        })}
      </div>

      {/* Row 2, right: answers */}
      <section aria-label="Answers" className="flex min-h-0 flex-col min-[900px]:col-start-2 min-[900px]:row-start-2" data-testid="help-answers">
        {noResults ? (
          <div className="flex flex-col items-start gap-2 py-8" data-testid="help-no-results">
            <h2 className="m-0 font-serif text-[1.75rem] leading-tight font-normal">No answers for “{query.trim()}”.</h2>
            <p className="m-0 text-cb-text-secondary">Try fewer words, or ask us directly.</p>
            <Link
              href="/contact?topic=other"
              className={MKT_BTN_SECONDARY}
              onClick={() => track("help_contact_clicked", { from: "no_results" }, { demo })}
            >
              Contact Support
            </Link>
          </div>
        ) : (
          <div
            ref={panelRef}
            className="grid min-h-0 flex-auto auto-rows-[minmax(45px,auto)] border border-cb-border bg-cb-surface px-[18px] min-[900px]:overflow-y-auto"
            data-testid="help-answer-list"
          >
            {results.map((a) => (
              <details
                key={a.id}
                id={a.id}
                open={open.has(a.id)}
                onToggle={(e) => toggle(a.id, (e.currentTarget as HTMLDetailsElement).open)}
                className="group min-w-0 scroll-mt-2 border-b border-cb-border last:border-b-0 [&:not([open])>summary]:h-full"
                data-answer={a.id}
              >
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-2 font-medium [&::-webkit-details-marker]:hidden">
                  {a.q}
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none transition-transform group-open:rotate-180">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <p className="m-0 mb-3.5 text-cb-text-secondary">{a.a}</p>
                {a.links?.length ? (
                  <p className="m-0 mb-3.5 flex flex-wrap gap-x-4">
                    {a.links.map((l) => (
                      <Link key={l.href} href={l.href} prefetch={false} className="inline-flex min-h-11 min-w-11 items-center text-ui text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current">
                        {l.label}
                      </Link>
                    ))}
                  </p>
                ) : null}
              </details>
            ))}
          </div>
        )}
      </section>

      {/* Row 3, left: still stuck (last on narrow screens) */}
      <div className="flex min-h-0 flex-col gap-2.5 max-[899px]:order-last min-[900px]:col-start-1 min-[900px]:row-start-3">
        <h2 className={cn(MKT_LABEL, "m-0")}>Still stuck?</h2>
        <div className="flex flex-auto flex-col justify-between gap-2.5 border border-cb-border bg-cb-surface p-3.5">
          <span className="text-ui text-cb-text-secondary">We answer within one working day.</span>
          <Link href="/contact" className={MKT_BTN_SECONDARY} onClick={() => track("help_contact_clicked", { from: "still_stuck" }, { demo })}>
            Contact Support
          </Link>
        </div>
      </div>

      {/* Row 3, right: popular articles */}
      <div className="flex min-h-0 flex-col gap-2.5 min-[900px]:col-start-2 min-[900px]:row-start-3">
        <h2 className={cn(MKT_LABEL, "m-0")}>Popular articles</h2>
        <div className="grid flex-auto grid-cols-3 gap-2.5 max-sm:grid-cols-1" data-testid="help-popular">
          {popular.map((p) => (
            <Link
              key={p.id}
              href={hint.signedIn && p.signedInHref ? p.signedInHref : p.href}
              prefetch={false}
              className="flex flex-col gap-1 border border-cb-border bg-cb-surface px-3.5 py-3 leading-[1.35] text-cb-text no-underline hover:bg-cb-fill hover:text-cb-text"
            >
              <span className={MKT_LABEL}>{p.label}</span>
              <span className="font-medium">{p.title}</span>
              <span className="text-ui text-cb-text-secondary">{p.body}</span>
            </Link>
          ))}
        </div>
      </div>
    </>
  );
}
