"use client";

// The admin forms' unsaved-changes guard (phase-12 plan §4.11 "Dirty form + navigation → 'Discard your changes?'
// confirm"; verify-1 UI finding 3). While `dirty`:
//   - a reload, a tab close or a typed URL asks the browser's own question (`beforeunload`);
//   - an in-app link (the admin nav, a breadcrumb, any same-origin <a href>) is held before Next's <Link> sees the
//     click (a document capture listener runs before React's root listener) and the kit's ConfirmDialog asks
//     "Discard your changes?"; Discard then navigates with the router.
// Links that open elsewhere (another tab, a download, another origin, a modified click) and links to the current URL
// pass untouched. The caller renders the returned element.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "./components/ConfirmDialog";

/** The same-origin path a click would navigate to, or null when the guard must let it pass (exported for tests). */
export function heldHref(
  e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">,
  anchor: { href: string; target: string; hasDownload: boolean } | null,
  here: { origin: string; path: string },
): string | null {
  if (!anchor || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  if (anchor.hasDownload || (anchor.target && anchor.target !== "_self")) return null;
  let url: URL;
  try {
    url = new URL(anchor.href, here.origin);
  } catch {
    return null;
  }
  if (url.origin !== here.origin) return null;
  const path = `${url.pathname}${url.search}`;
  if (path === here.path) return null;
  return `${path}${url.hash}`;
}

export function useLeaveGuard(dirty: boolean, description: string): React.ReactElement {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (!dirty) return;
    const onBefore = (e: BeforeUnloadEvent) => e.preventDefault();
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      const href = heldHref(
        e,
        a ? { href: a.href, target: a.target, hasDownload: a.hasAttribute("download") } : null,
        { origin: window.location.origin, path: `${window.location.pathname}${window.location.search}` },
      );
      if (href === null) return;
      e.preventDefault();
      e.stopPropagation();
      setPending(href);
    };
    window.addEventListener("beforeunload", onBefore);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBefore);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);

  return (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => (open ? undefined : setPending(null))}
      title="Discard your changes?"
      description={description}
      confirmLabel="Discard"
      onConfirm={async () => {
        const next = pending;
        setPending(null);
        if (next) router.push(next);
      }}
    />
  );
}
