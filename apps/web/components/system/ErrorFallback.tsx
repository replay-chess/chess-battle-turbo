"use client";
// The error boundaries' first frame (fix-r3, staging 2026-12-04 N3: a `/play/online` load ended as the shell with an
// EMPTY main area). The 500 body is a lazy chunk (components/system/ErrorBody.tsx, kept out of every route's first
// load), and a page that failed on the server arrives as Next's bare error document, so the boundary is drawn in the
// browser: until that chunk arrives — never, when its request is lost — `next/dynamic` drew nothing. This is the
// boundary's `loading` frame instead: the same heading and a working Reload, in the first-load bytes (a few hundred).
// Server-safe markup, no imports beyond the layout.
import { ERROR_ACTIONS, ERROR_H1, ERROR_P, ErrorLayout } from "./ErrorLayout";

export function ErrorFallback(): React.JSX.Element {
  return (
    <ErrorLayout width="narrow" data-testid="error-fallback">
      <h1 className={ERROR_H1}>Something Went Wrong</h1>
      <p className={ERROR_P}>This page didn&apos;t finish loading. Reloading usually fixes it.</p>
      <div className={ERROR_ACTIONS}>
        <button
          type="button"
          className="inline-flex min-h-11 items-center justify-center rounded-full bg-cb-text px-5 text-[0.9375rem] font-medium text-cb-bg"
          onClick={() => window.location.reload()}
          data-testid="error-fallback-reload"
        >
          Reload
        </button>
      </div>
    </ErrorLayout>
  );
}
