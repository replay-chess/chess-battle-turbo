"use client";
// The invitee's page `/join/[code]` (phase-09 plan §4.5, §4.6, §5.6, §11.4; boards V3ChallengeAccept and
// V3ChallengeAcceptGuest). The server decides the state (default, unavailable, already_started, own_link, paywalled,
// logged_out); this component renders it and owns the two client transitions:
//   default → joining (Accept pressed) → 200: the game replaces this page · 409 already_in_game: a banner with Return
//   to Game · 409 / 410 / 402: router.refresh() (the server re-decides: already_started, unavailable, paywalled) ·
//   anything else: "Couldn't accept. Try again."
//   Decline → POST …/decline → /play with the toast "Challenge declined."
// The page never accepts by itself (the link may have been taken while the guest signed up; they confirm). Focus moves
// to Accept only when the page was opened from a link (the referrer is another site).
import { useRefreshWhenEntitled } from "@/features/play/shared/useRefreshWhenEntitled";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Play } from "lucide-react";
import type { ChallengePublic } from "@repo/contracts/http/challenges";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import type { ServerAcceptState } from "@repo/domain/play/challengeState";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { useAcceptChallenge, useDeclineChallenge, conflictGameRef } from "@/features/play/api/challenges";
import { ApiError } from "@/lib/api/errors";
import { paywallUrlFor } from "@/lib/auth/membership";
import { RenewAction, type RenewPrice } from "@/lib/play/renew";
import { ChallengeAside, ChallengeBar, ChallengeStage } from "./ChallengeStage";
import {
  ACCEPT_COPY,
  acceptBody,
  acceptEyebrow,
  PAIR_CAP_NOTE,
  challengesYou,
  clockLabel,
  creatorSideOf,
  inviteeColourLine,
  inviteeSide,
  paywallLine,
  ratingText,
  sideWord,
} from "./challenge-copy";
import { arrivedFromLink } from "./arrival";
import { codeHash, trackChallenge } from "./telemetry";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export type AcceptViewerCard = { name: string; initials: string; avatarUrl: string | null; rating: string };

export type ChallengeAcceptScreenProps = {
  code: string;
  /** Null for an unknown code (or a legacy link that can no longer be joined). */
  dto: ChallengePublic | null;
  state: ServerAcceptState;
  /** Signed-in viewer's own bar; null for a guest. */
  viewer: AcceptViewerCard | null;
  /** `paywalled` only. */
  paywall?: { reason: SubscriptionReason; price: RenewPrice | null; onboarded: boolean } | null;
  /** A legacy `/join/<cuid>` link: the unavailable copy explains the old format. */
  legacy?: boolean;
  /** fix-r3: a rated link the pair cap makes casual for this viewer (the server's 24 h count). */
  pairCapped?: boolean;
  /** /dev/ui/play/accept: a fixed state (incl. loading / joining), no requests. */
  demoState?: "joining";
};

type Failure = { kind: "in_game"; gameRef: string | null } | { kind: "failed" } | null;

export function ChallengeAcceptScreen({ code, dto, state, viewer, paywall, legacy, demoState, pairCapped = false }: ChallengeAcceptScreenProps) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const accept = useAcceptChallenge(code, () => setRetrying(true));
  const decline = useDeclineChallenge(code);
  const [failure, setFailure] = useState<Failure>(null);
  const [hash, setHash] = useState<string | null>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const demo = demoState !== undefined;
  const joining = demoState === "joining" || accept.isPending || accept.isSuccess;
  const shown = joining && state === "default" ? "joining" : state;
  // Paywalled: a trial or renewal in another tab shows here on return (or at once with a live socket).
  useRefreshWhenEntitled(shown === "paywalled" && !demo);
  const returnTo = `/join/${code}`;

  useEffect(() => {
    // No code: the segment's 404 card for a malformed link (nothing to hash or report).
    if (!code) return;
    let live = true;
    void codeHash(code).then((h) => {
      if (!live) return;
      setHash(h);
      if (!demo) trackChallenge("challenge_viewed", { signed_in: viewer !== null, member: state === "default" || state === "own_link", state, code_hash: h });
    });
    return () => {
      live = false;
    };
  }, [code, demo, state, viewer]);

  useEffect(() => {
    if (state !== "default" || demo) return;
    if (arrivedFromLink()) acceptRef.current?.focus();
  }, [state, demo]);

  const click = (name: "challenge_accept_clicked" | "challenge_declined" | "challenge_signin_clicked" | "challenge_trial_clicked" | "challenge_watch_clicked") => {
    if (hash && !demo) trackChallenge(name, { code_hash: hash });
  };

  const onAccept = () => {
    if (demo || decline.isPending || decline.isSuccess) return;
    click("challenge_accept_clicked");
    setFailure(null);
    setRetrying(false);
    accept.mutate(undefined, {
      onError: (err) => {
        setRetrying(false);
        if (err instanceof ApiError && err.code === "conflict" && err.details?.reason === "already_in_game") {
          setFailure({ kind: "in_game", gameRef: conflictGameRef(err) });
          return;
        }
        if (err instanceof ApiError && ["conflict", "gone", "not_found", "subscription_required"].includes(err.code)) {
          router.refresh();
          return;
        }
        setFailure({ kind: "failed" });
      },
    });
  };

  // ── The board column ────────────────────────────────────────────────────────────────────────────────────────────
  // `unavailable` never shows the dead link's details (§4.5 "the reason is never shown"; verify-1 UI #6: the bars named
  // the creator, colour and clock under "This Game Doesn't Exist"): neutral bars over the dimmed start position.
  const dead = shown === "unavailable";
  const live = dead ? null : dto;
  // `own_link`: the viewer IS the creator, so the creator's bar is the viewer's own (bottom) and the other seat is the
  // friend who has not joined yet (as on the share page). Before, the creator showed in both bars (staging m16).
  const own = shown === "own_link" && live !== null;
  const mySide = live ? (own ? creatorSideOf(live) : inviteeSide(live)) : null;
  const orientation = mySide ?? "w";
  const clock = live ? clockLabel(live.tc.initialSeconds) : "–";
  const waiting = shown === "default" || shown === "logged_out" || shown === "paywalled" || shown === "joining";
  const top = own ? (
    <ChallengeBar
      initials="?"
      name={ACCEPT_COPY.friendName}
      sub={ACCEPT_COPY.friendJoins}
      clock={clock}
      testId="challenge-bar-creator"
    />
  ) : live ? (
    <ChallengeBar
      initials={live.creator.initials}
      avatarUrl={live.creator.avatarUrl}
      name={live.creator.displayName}
      rating={ratingText(live.creator)}
      sub={waiting ? `${sideWord(creatorSideOf(live))} · ${ACCEPT_COPY.waitingForYou}` : sideWord(creatorSideOf(live))}
      live={waiting}
      clock={clock}
      testId="challenge-bar-creator"
    />
  ) : (
    <ChallengeBar initials="?" name={ACCEPT_COPY.opponent} sub="" clock={clock} testId="challenge-bar-creator" />
  );
  const bottom = (
    <ChallengeBar
      initials={viewer?.initials ?? "?"}
      avatarUrl={viewer?.avatarUrl ?? null}
      name={viewer?.name ?? ACCEPT_COPY.you}
      rating={viewer?.rating ?? ""}
      sub={live ? sideWord(mySide) : ""}
      clock={clock}
      testId="challenge-bar-you"
    />
  );
  const boardLabel = live?.position
    ? `${live.position.name}${live.position.event ? `, ${live.position.event}` : ""}${live.position.year ? ` ${live.position.year}` : ""}${live.position.afterLabel ? `, ${live.position.afterLabel}` : ""}. ${live.position.sideToMove === "w" ? "White" : "Black"} to move.`
    : "Start position.";

  // ── The aside ───────────────────────────────────────────────────────────────────────────────────────────────────
  const name = dto?.creator.displayName ?? "Your friend";
  let body: React.ReactNode;
  let footer: React.ReactNode = null;
  if (dto && (shown === "default" || shown === "joining" || shown === "logged_out" || shown === "paywalled")) {
    body = (
      <>
        <div className="ch-head">
          <span className="ch-lbl" data-testid="challenge-eyebrow">
            {acceptEyebrow(dto, pairCapped)}
          </span>
          <h1 className="ch-h1">{challengesYou(dto)}</h1>
          <p className="m-0 ch-soft">{acceptBody(dto)}</p>
          {pairCapped ? (
            <p className="m-0 ch-soft" data-testid="challenge-pair-cap">
              {PAIR_CAP_NOTE}
            </p>
          ) : null}
        </div>
        <dl className="ch-dl">
          <dt className="ch-lbl">{ACCEPT_COPY.fromLabel}</dt>
          <dd>
            {dto.creator.displayName} <span className="ch-mono ch-soft">{ratingText(dto.creator)}</span>
          </dd>
          <dt className="ch-lbl">{ACCEPT_COPY.timeLabel}</dt>
          <dd>{dto.tc.long}</dd>
          <dt className="ch-lbl">{ACCEPT_COPY.colourLabel}</dt>
          <dd>{inviteeColourLine(dto)}</dd>
        </dl>
        {failure?.kind === "in_game" ? (
          <Banner
            tone="warn"
            data-testid="challenge-in-game"
            action={
              failure.gameRef ? (
                <Button asChild variant="secondary" size="sm">
                  <Link href={`/game/${failure.gameRef}`}>{ACCEPT_COPY.returnToGame}</Link>
                </Button>
              ) : undefined
            }
          >
            {/* No game to return to: it is the creator who is playing (fix-b, staging M7), not the viewer. */}
            {failure.gameRef ? ACCEPT_COPY.inGame : ACCEPT_COPY.creatorInGame(name)}
          </Banner>
        ) : failure?.kind === "failed" ? (
          <Banner tone="bad" live="assertive" data-testid="challenge-accept-failed">
            {ACCEPT_COPY.failed}
          </Banner>
        ) : null}
        {shown === "paywalled" && paywall ? (
          <p className="m-0" data-testid="challenge-paywall-line">
            {paywallLine(paywall.reason, name)}
          </p>
        ) : null}
      </>
    );
    if (shown === "default" || shown === "joining") {
      footer = (
        <>
          <Button
            ref={acceptRef}
            variant="primary"
            size="lg"
            block
            className="min-h-[52px]"
            loading={shown === "joining"}
            loadingLabel={retrying ? ACCEPT_COPY.stillJoining : ACCEPT_COPY.joining}
            // While Decline is in flight (and after it, until /play loads) Accept is off: never both (verify-2 UI #9).
            disabled={decline.isPending || decline.isSuccess}
            iconStart={shown === "joining" ? undefined : <Play aria-hidden="true" fill="currentColor" />}
            onClick={onAccept}
            data-testid="challenge-accept"
          >
            {shown === "joining" ? (retrying ? ACCEPT_COPY.stillJoining : ACCEPT_COPY.joining) : ACCEPT_COPY.accept}
          </Button>
          <Button
            variant="text"
            className="self-center"
            loading={decline.isPending}
            disabled={shown === "joining"}
            onClick={() => {
              if (demo) return;
              click("challenge_declined");
              decline.mutate();
            }}
            data-testid="challenge-decline"
          >
            {ACCEPT_COPY.decline}
          </Button>
        </>
      );
    } else if (shown === "logged_out") {
      const back = encodeURIComponent(returnTo);
      footer = (
        <>
          <Button asChild variant="primary" size="lg" block className="min-h-[52px]">
            <Link href={`/sign-in?redirect_url=${back}`} onClick={() => click("challenge_signin_clicked")} data-testid="challenge-signin">
              {ACCEPT_COPY.signInToAccept(name)}
            </Link>
          </Button>
          <Button asChild variant="secondary" block>
            <Link href={paywallUrlFor("trial_available", returnTo)} onClick={() => click("challenge_trial_clicked")} data-testid="challenge-trial">
              {ACCEPT_COPY.startTrial}
            </Link>
          </Button>
          <span className="ch-soft text-center" style={{ fontSize: "0.875rem" }}>
            {ACCEPT_COPY.comeBack}
          </span>
        </>
      );
    } else if (shown === "paywalled" && paywall) {
      footer = paywall.onboarded ? (
        <RenewAction
          reason={paywall.reason}
          redirectPath={returnTo}
          price={paywall.price}
          withPrice
          block
          className="min-h-[52px]"
          onSelect={() => click("challenge_trial_clicked")}
        />
      ) : (
        <Button asChild variant="primary" size="lg" block className="min-h-[52px]">
          <Link href={`/onboarding?redirect_url=${encodeURIComponent(returnTo)}`} prefetch={false} data-testid="renew-primary" onClick={() => click("challenge_trial_clicked")}>
            Start Free Trial
          </Link>
        </Button>
      );
    }
  } else if (shown === "already_started" && dto) {
    body = (
      <div role="alert" className="flex flex-col gap-2.5" data-testid="challenge-started">
        <span className="ch-lbl">{ACCEPT_COPY.startedEyebrow}</span>
        <h1 className="ch-h1">{ACCEPT_COPY.startedTitle}</h1>
        <p className="m-0 ch-soft">{ACCEPT_COPY.startedBody(name)}</p>
        <div className="ch-row">
          {viewer && dto.gameRef ? (
            <Button asChild variant="primary">
              <Link href={`/game/${dto.gameRef}`} onClick={() => click("challenge_watch_clicked")} data-testid="challenge-watch">
                {ACCEPT_COPY.watch}
              </Link>
            </Button>
          ) : (
            <Button asChild variant="primary">
              <Link href={`/sign-in?redirect_url=${encodeURIComponent(returnTo)}`} onClick={() => click("challenge_signin_clicked")}>
                {ACCEPT_COPY.signIn}
              </Link>
            </Button>
          )}
          <Button asChild variant="secondary">
            <Link href={viewer ? "/play?tab=online" : "/"}>{ACCEPT_COPY.playSomeoneElse}</Link>
          </Button>
        </div>
      </div>
    );
  } else if (shown === "own_link" && dto) {
    body = (
      <div className="flex flex-col gap-2.5" data-testid="challenge-own">
        <span className="ch-lbl">{ACCEPT_COPY.ownEyebrow}</span>
        <h1 className="ch-h1">{ACCEPT_COPY.ownTitle}</h1>
        <p className="m-0 ch-soft">{ACCEPT_COPY.ownBody}</p>
        <div>
          <Button asChild variant="primary">
            <Link href={`/play/friend/${code}`}>{ACCEPT_COPY.backToLink}</Link>
          </Button>
        </div>
      </div>
    );
  } else {
    // An expired link says so (staging pass 8-9-11: "This Game Doesn't Exist" for a link that simply ran out). The
    // state stays `unavailable` (§4.5); only an expired public status changes the copy. A lapsed creator's link
    // (`unavailable`) and a cancelled one keep the neutral copy: their reason is never shown.
    const expired = !legacy && dto?.status === "expired";
    body = (
      <div role="alert" className="flex flex-col gap-2.5" data-testid="challenge-unavailable" data-reason={expired ? "expired" : undefined}>
        <span className="ch-lbl" data-tone="bad">
          {expired ? ACCEPT_COPY.expiredEyebrow : ACCEPT_COPY.unavailableEyebrow}
        </span>
        <h1 className="ch-h1">{expired ? ACCEPT_COPY.expiredTitle : ACCEPT_COPY.unavailableTitle}</h1>
        <p className="m-0 ch-soft">{legacy ? ACCEPT_COPY.legacyBody : expired ? ACCEPT_COPY.expiredBody : ACCEPT_COPY.unavailableBody}</p>
        <div>
          <Button asChild variant="primary">
            <Link href={viewer ? "/play?tab=online" : "/"}>{ACCEPT_COPY.findAnother}</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <ChallengeStage
      testId="challenge-accept-page"
      state={shown}
      fen={live?.position?.fen ?? START_FEN}
      dimmed={dead}
      boardLabel={boardLabel}
      orientation={orientation}
      top={top}
      bottom={bottom}
      aside={
        <ChallengeAside label="Challenge" footer={footer}>
          {body}
        </ChallengeAside>
      }
    />
  );
}
