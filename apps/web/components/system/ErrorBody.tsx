"use client";

// The 500 page (phase-11 plan §4 S17; boards V3Error500, V3iPhoneError500, V3iPadPError500): states `default`,
// `retrying`, `failed_again`, `report_form`, `reported`.
//
//   ErrorBodyView     presentational (the dev route renders every state with a fixed Event ID)
//   RouteErrorScreen  the error boundaries' body: Sentry capture with the page's Event ID, `error_500_viewed`, Try
//                     again (router.refresh + reset; the boundary coming back within 10 s = `failed_again`), Report
//                     (Sentry feedback, else POST /api/feedback), and the ChunkLoadError exception (one hard reload,
//                     not a 500: lib/errors/chunk-reload.ts). Focus moves to the h1 on mount.
import { startTransition, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import Link from "next/link";
import { MKT_BTN_PRIMARY, MKT_BTN_SECONDARY, MKT_BTN_TEXT } from "@/components/marketing/styles";
import { Spinner } from "@/components/ui/spinner";
import { track } from "@/lib/analytics/track";
import { recoverFromChunkError } from "@/lib/errors/chunk-reload";
import {
  FAILED_AGAIN_MS,
  captureRouteError,
  consumeRetry,
  markRetry,
  newEventId,
  retryOutcomeAfter,
  routeTemplateOf,
  sendErrorReport,
  sessionStore,
  shortEventId,
  type ErrorBoundaryName,
} from "@/lib/errors/route-error";
import { cn } from "@/lib/utils";
import { ERROR_ACTIONS, ERROR_H1, ERROR_P, ErrorLayout } from "./ErrorLayout";
import { ErrorReport } from "./ErrorReport";
import { EventId } from "./EventId";
import { FALLEN_KING_500_LABEL, FallenKing } from "./FallenKing";

export const ERROR_500_STATES = ["default", "retrying", "failed_again", "report_form", "reported"] as const;
export type Error500State = (typeof ERROR_500_STATES)[number];

export const ERROR_500_COPY = {
  eyebrow: "Error on our side",
  h1: "Something Went Wrong",
  body: "This page hit an error. Your games and Mistake Bank are safe. Trying again usually fixes it.",
  failedAgain: "Still not working. We’ve been notified and are looking at it.",
  reported: (shortId: string) => `Report sent with event ${shortId}. Thank you.`,
} as const;

export function ErrorBodyView({
  state,
  eventId,
  homeHref,
  onRetry,
  onReport,
  onCancelReport,
  onSend,
  reportFailed = false,
  sending = false,
  after,
  focusHeading = false,
}: {
  state: Error500State;
  /** Null until the client has made one (the server-rendered HTML has none). */
  eventId: string | null;
  homeHref: string;
  onRetry?: () => void;
  onReport?: () => void;
  onCancelReport?: () => void;
  onSend?: (message: string) => void;
  reportFailed?: boolean;
  sending?: boolean;
  /** The iPad portrait "Your saved work is safe" block. */
  after?: React.ReactNode;
  focusHeading?: boolean;
}) {
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading) h1.current?.focus({ preventScroll: true });
  }, [focusHeading]);

  const retrying = state === "retrying";
  return (
    <ErrorLayout width="narrow" data-testid="error-500">
      <FallenKing label={FALLEN_KING_500_LABEL} />
      <p className="text-overline m-0">{ERROR_500_COPY.eyebrow}</p>
      <h1 ref={h1} tabIndex={-1} className={ERROR_H1}>
        {ERROR_500_COPY.h1}
      </h1>
      <p className={cn(ERROR_P, "max-w-[440px]")}>{ERROR_500_COPY.body}</p>
      {eventId ? <EventId eventId={eventId} /> : <p className="m-0 min-h-9" aria-hidden="true" />}
      {state === "failed_again" ? (
        <p role="status" className="m-0 text-sm text-cb-warn" data-testid="error-failed-again">
          {ERROR_500_COPY.failedAgain}
        </p>
      ) : null}
      {state === "reported" && eventId ? (
        <p role="status" className="m-0 flex items-center gap-1.5 text-sm text-cb-good" data-testid="error-reported">
          <Check aria-hidden="true" size={14} />
          {ERROR_500_COPY.reported(shortEventId(eventId))}
        </p>
      ) : null}
      {state === "report_form" ? (
        <ErrorReport onSend={(m) => onSend?.(m)} onCancel={() => onCancelReport?.()} failed={reportFailed} sending={sending} />
      ) : null}
      <div className={ERROR_ACTIONS}>
        <button
          type="button"
          onClick={() => {
            if (!retrying) onRetry?.();
          }}
          aria-disabled={retrying || undefined}
          className={cn(MKT_BTN_PRIMARY, "cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:bg-cb-accent/35")}
          data-testid="error-retry"
        >
          {retrying ? <Spinner size="sm" /> : null}
          {retrying ? "Trying again…" : "Try again"}
        </button>
        <Link href={homeHref} prefetch={false} className={MKT_BTN_SECONDARY}>
          Go home
        </Link>
        {state !== "report_form" && state !== "reported" ? (
          <button type="button" onClick={() => onReport?.()} className={cn(MKT_BTN_TEXT, "cursor-pointer")} data-testid="error-report-open">
            Report
          </button>
        ) : null}
      </div>
      {after}
    </ErrorLayout>
  );
}

/** Retry outcomes are reported from module scope: a retry that works unmounts the boundary that started it. */
function reportRetryOutcome(attempt: number, stampedAt: number): void {
  window.setTimeout(() => {
    if (retryOutcomeAfter(sessionStore(), stampedAt) === "succeeded") track("error_500_retry", { attempt: Math.min(attempt, 20), succeeded: true });
  }, FAILED_AGAIN_MS);
}

export function RouteErrorScreen({
  error,
  reset,
  boundary,
  homeHref,
  after,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  boundary: ErrorBoundaryName;
  homeHref: string;
  after?: React.ReactNode;
}) {
  const router = useRouter();
  const [state, setState] = useState<Error500State>("default");
  const [eventId, setEventId] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [reportFailed, setReportFailed] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (recoverFromChunkError(error)) {
      setReloading(true);
      return;
    }
    const id = newEventId();
    setEventId(id);
    const route = routeTemplateOf(window.location.pathname);
    captureRouteError(error, { boundary, eventId: id, route });
    track("error_500_viewed", { boundary, route_template: route, digest_present: Boolean(error.digest) });
    const { failedAgain, attempt } = consumeRetry(sessionStore(), Date.now());
    if (failedAgain) {
      setState("failed_again");
      track("error_500_retry", { attempt: Math.min(attempt, 20), succeeded: false });
    }
  }, [error, boundary]);

  if (reloading) return <ErrorLayout width="narrow" data-testid="error-500-reloading" ><Spinner size="md" /></ErrorLayout>;

  const path = typeof window === "undefined" ? "/" : window.location.pathname;
  return (
    <ErrorBodyView
      state={state}
      eventId={eventId}
      homeHref={homeHref}
      focusHeading
      reportFailed={reportFailed}
      sending={sending}
      after={after}
      onRetry={() => {
        const now = Date.now();
        const attempt = markRetry(sessionStore(), now);
        reportRetryOutcome(attempt, now);
        setState("retrying");
        startTransition(() => {
          router.refresh();
          reset();
        });
      }}
      onReport={() => {
        setReportFailed(false);
        setState("report_form");
      }}
      onCancelReport={() => setState("default")}
      onSend={(message) => {
        if (!eventId) return;
        setSending(true);
        setReportFailed(false);
        sendErrorReport({ eventId, message, path })
          .then((via) => {
            track("error_500_report_sent", { has_message: message.length > 0, via });
            setState("reported");
          })
          .catch(() => setReportFailed(true))
          .finally(() => setSending(false));
      }}
    />
  );
}
