"use client";

// The actions of `/s/<code>` (phase-09 plan §4.7 states, §5.3 row `/s/[code]`, §5.4, §5.6, §11.1, §11.4):
//   member      Challenge a Friend (primary) → POST /api/challenges {startFrom: "shared", sharedCode} → /play/friend/<code>
//               Play vs Bot (secondary)      → a practice share: the P8 seam's legend target; any other share:
//                                              POST /api/games {start: {kind: "shared", code}} → /game/<ref>
//               While one is pending it reads "Creating game…" and the other is disabled; an error is an inline
//               `Banner tone="bad"` (a 402 refreshes the page into `paywalled`, a 429 counts down).
//   paywalled   RenewAction (Start Free Trial · Renew · $4.99 / month); Play vs Bot hidden (no free play, C3)
//   signed out  Start 7-Day Free Trial (primary) + Sign In (secondary), both back to this page
//   owner       + Copy Link and Stop Sharing (optimistic → `not_found`, toast "Link stopped working.")
// `useShareActions` holds the one set of mutations; `ShareActions` renders it as the aside's footer (side mode) or the
// bottom bar (stack mode), and `ShareStatus` the error rows inside the card (both modes).
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SharePublic } from "@repo/contracts/http/position-share";
import type { TcPreset } from "@repo/contracts/http/preferences";
import { RetryCountdown } from "@/components/system/RetryCountdown";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { useCreateChallenge } from "@/features/play/api/challenges";
import { useRevokeShare } from "@/features/play/api/shares";
import { ApiError } from "@/lib/api/errors";
import { useCreateBotGame } from "@/lib/api/mutations/games";
import { legendPlayTarget } from "@/lib/play/legend-play";
import { RenewAction } from "@/lib/play/renew";
import { SHARE_COPY } from "./copy";
import { presetKeyOf, signInHref, signUpHref, type ShareViewer } from "./share-state";
import { trackShare } from "./telemetry";

export type ShareDemo = { pending?: "friend" | "bot"; error?: boolean };

export type ShareController = {
  pending: "friend" | "bot" | null;
  error: unknown;
  copied: boolean;
  playFriend(): void;
  playBot(): void;
  copyLink(): void;
  stopSharing(): void;
};

export function useShareActions(opts: {
  share: SharePublic;
  link: string;
  /** The owner stopped sharing (optimistic): the screen turns `not_found`. */
  onRevoked(): void;
  /** The revoke failed: the screen comes back (the hook's toast says so). */
  onRevokeFailed(): void;
  demo?: ShareDemo | null;
}): ShareController {
  const { share, link, onRevoked, onRevokeFailed, demo } = opts;
  const router = useRouter();
  const challenge = useCreateChallenge({ navigate: true, paywall: "inline" });
  const bot = useCreateBotGame({ navigate: true });
  const revoke = useRevokeShare(share.code);
  const [pending, setPending] = useState<"friend" | "bot" | null>(demo?.pending ?? null);
  const [copied, setCopied] = useState(false);

  const failed = (err: unknown) => {
    setPending(null);
    if (err instanceof ApiError && err.code === "subscription_required") router.refresh();
  };

  return {
    pending,
    error: demo?.error ? new Error("demo") : (challenge.error ?? bot.error),
    copied,
    playFriend() {
      if (demo || pending) return;
      trackShare("shared_position_play", { mode: "friend" });
      setPending("friend");
      bot.reset();
      challenge.mutate(
        { startFrom: "shared", sharedCode: share.code, tc: presetKeyOf(share.defaultTc) as TcPreset, color: "random", rated: false },
        { onError: failed },
      );
    },
    playBot() {
      if (demo || pending) return;
      trackShare("shared_position_play", { mode: "bot" });
      setPending("bot");
      challenge.reset();
      if (share.positionSlug) {
        // A practice position plays through the Phase 8 seam (today a bot game from the position; after P8 its route).
        const target = legendPlayTarget(share.positionSlug, { color: share.sideToMove, tc: share.defaultTc, from: "share" });
        if (target.kind === "navigate") router.push(target.href);
        else bot.mutate(target.body, { onError: failed });
        return;
      }
      bot.mutate({ mode: "BOT", start: { kind: "shared", code: share.code }, color: "auto", tc: share.defaultTc, reason: "new" }, { onError: failed });
    },
    copyLink() {
      if (demo) {
        setCopied(true);
        return;
      }
      navigator.clipboard.writeText(link).then(
        () => setCopied(true),
        () => setCopied(false),
      );
    },
    stopSharing() {
      onRevoked();
      if (demo) return;
      trackShare("shared_position_revoked", {});
      revoke.mutate(undefined, { onError: onRevokeFailed });
    },
  };
}

/** The error rows inside the card: the inline banner, or the 429 countdown. */
export function ShareStatus({ controller }: { controller: ShareController }) {
  const err = controller.error;
  if (!err) return null;
  if (err instanceof ApiError && err.code === "rate_limited") return <RetryCountdown error={err} data-testid="share-rate-limited" />;
  return (
    <Banner tone="bad" layout="note" data-testid="share-error">
      {SHARE_COPY.createFailed}
    </Banner>
  );
}

export type ShareActionsProps = {
  share: SharePublic;
  viewer: ShareViewer;
  controller: ShareController;
  layout: "foot" | "bar";
};

export function ShareActions({ share, viewer, controller, layout }: ShareActionsProps) {
  const bar = layout === "bar";
  const { pending } = controller;
  const busy = pending !== null;
  const primary = bar ? undefined : "sp-primary";
  const suffix = bar ? "-bar" : "";

  let main: React.ReactNode;
  if (viewer.access === "signed_out") {
    main = (
      <>
        <Button asChild size="lg" block className={primary}>
          <Link href={signUpHref(share.code)} prefetch={false} data-testid={`share-start-trial${suffix}`}>
            {SHARE_COPY.startTrial}
          </Link>
        </Button>
        <Button asChild variant="secondary" size={bar ? "lg" : "md"} block>
          <Link href={signInHref(share.code)} prefetch={false} data-testid={`share-sign-in${suffix}`}>
            {SHARE_COPY.signIn}
          </Link>
        </Button>
      </>
    );
  } else if (viewer.access === "paywalled") {
    main = (
      <RenewAction reason={viewer.reason ?? "trial_available"} redirectPath={`/s/${share.code}`} price={viewer.price} withPrice block className={primary} />
    );
  } else {
    main = (
      <>
        <Button
          size="lg"
          block
          className={primary}
          loading={pending === "friend"}
          loadingLabel={SHARE_COPY.creating}
          disabled={busy && pending !== "friend"}
          onClick={controller.playFriend}
          data-testid={`share-challenge${suffix}`}
        >
          {SHARE_COPY.challenge}
        </Button>
        <Button
          variant="secondary"
          size={bar ? "lg" : "md"}
          block
          loading={pending === "bot"}
          loadingLabel={SHARE_COPY.creating}
          disabled={busy && pending !== "bot"}
          onClick={controller.playBot}
          data-testid={`share-play-bot${suffix}`}
        >
          {SHARE_COPY.playBot}
        </Button>
      </>
    );
  }

  if (bar) {
    return (
      <div className="sp-bar" data-testid="share-bar">
        {main}
      </div>
    );
  }
  return (
    <div className="sp-foot" data-rc-side-only="" data-testid="share-actions">
      {main}
      {viewer.owner ? <ShareOwnerRow controller={controller} /> : null}
    </div>
  );
}

/**
 * The owner's Copy Link and Stop Sharing: in the footer in side mode; inside the card in stack mode (`stack`), where
 * the bottom bar keeps the two play actions.
 */
export function ShareOwnerRow({ controller, stack = false }: { controller: ShareController; stack?: boolean }) {
  const suffix = stack ? "-stack" : "";
  return (
    <div className={stack ? "sp-owner sp-stack-only" : "sp-owner"} data-testid={`share-owner${suffix}`}>
      <Button variant="secondary" block onClick={controller.copyLink} data-testid={`share-copy-link${suffix}`}>
        {controller.copied ? SHARE_COPY.linkCopied : SHARE_COPY.copyLink}
      </Button>
      <Button variant="text" onClick={controller.stopSharing} data-testid={`share-stop${suffix}`}>
        {SHARE_COPY.stopSharing}
      </Button>
      <p className="sr-only" role="status" aria-live="polite">
        {controller.copied ? SHARE_COPY.copiedStatus : ""}
      </p>
    </div>
  );
}
