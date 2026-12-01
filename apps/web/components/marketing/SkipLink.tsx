// "Skip to Content" for the marketing and auth shells (FIX-1, verify-1 UI m9; the app shell, the 404 and /offline already
// had one): hidden until focused, the first stop of the Tab order, moves focus past the header to `#<target>`.
export function SkipLink({ target }: { target: string }) {
  return (
    <a
      href={`#${target}`}
      data-testid="skip-link"
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[70] focus:inline-flex focus:min-h-11 focus:items-center focus:bg-cb-accent focus:px-3.5 focus:text-sm focus:text-cb-accent-fg"
    >
      Skip to Content
    </a>
  );
}
