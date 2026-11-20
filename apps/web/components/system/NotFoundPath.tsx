"use client";

// The 404's mono line "404 · /legends/kasparov-topalov-1899" / "Game · /game/rc-8f21k" (phase-11 plan §4 S16), and the
// page's `error_404_viewed` event (§10.1). The path comes from the address bar after hydration (the root 404 is one
// static document for every URL, so the server cannot know it); before that only the prefix shows, on the same
// one-line box (no layout shift). Ellipsis + `title`.
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ERROR_404_VARIANTS } from "@repo/analytics";
import { track } from "@/lib/analytics/track";
import { NOT_FOUND_CHROME_ATTR, notFoundChromeFromCookies } from "@/lib/errors/not-found-hint";
import { notFoundTemplateOf } from "@/lib/analytics/route-template";
import { referrerHostOf } from "@/lib/errors/route-error";

export type NotFoundVariant = (typeof ERROR_404_VARIANTS)[number];

const noop = () => () => {};
const clientPath = () => window.location.pathname;
const serverPath = () => null;

export function NotFoundPath({
  prefix,
  variant,
  demo = false,
}: {
  prefix: string;
  /** "auto": the static root 404 (signed_in when the member's shell frame shows, else signed_out). */
  variant: NotFoundVariant | "auto";
  demo?: boolean;
}) {
  const path = useSyncExternalStore(noop, clientPath, serverPath);
  const line = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let v: NotFoundVariant;
    if (variant === "auto") {
      // A soft navigation into the static 404 never ran its inline script: set the chrome attribute here too.
      const root = document.documentElement;
      const chrome = root.getAttribute(NOT_FOUND_CHROME_ATTR) ?? notFoundChromeFromCookies(document.cookie);
      root.setAttribute(NOT_FOUND_CHROME_ATTR, chrome);
      v = chrome === "member" ? "signed_in" : "signed_out";
      // The static page draws its body in both chromes; only the shown one reports.
      if (!line.current || line.current.getClientRects().length === 0) return;
    } else v = variant;
    track(
      "error_404_viewed",
      { path_template: notFoundTemplateOf(window.location.pathname), variant: v, referrer_host: referrerHostOf(document.referrer, window.location.hostname) },
      { demo },
    );
  }, [variant, demo]);

  const text = path ? `${prefix} · ${path}` : prefix;
  return (
    <p ref={line} className="text-overline m-0 max-w-full truncate" title={path ?? undefined} data-testid="not-found-path">
      {text}
    </p>
  );
}
