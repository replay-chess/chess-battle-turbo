"use client";
// The creator's share page `/play/friend/[code]` (phase-09 plan §4.4, §5.3, §5.4; board V3ChallengeShare). States:
//   waiting    open and unexpired: the link, Copy, QR, Share…, "Waiting for your friend · m:ss", Cancel Challenge
//   copied     2 s after a copy (the button reads "Copied", a polite status line)
//   joined     `challenge:accepted` (socket) or a refetch finding it accepted: "Your friend joined" → the game in 1 s
//   expired    `expiresAt` passed (client clock) or the server says so: Create a New Link
//   cancelled  Cancel Challenge (no confirmation: cheap to recreate) or the server says so: New Link, Back to Play
//   error      Create a New Link / New Link failed: Try Again
// A decline shows a toast and keeps `waiting` (D3). The page never polls: refetch on focus and after reconnect gaps.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import type { ChallengeCreateInput, ChallengePublic } from "@repo/contracts/http/challenges";
import { challengeJoinPath } from "@repo/contracts/http/play-paths";
import { sharePageStateOf, type SharePageState } from "@repo/domain/play/challengeState";
import { ShellBackOverride } from "@/components/shell/back-override";
import { TopBarTitle } from "@/components/shell/TopBarTitle";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { notify } from "@/components/ui/toast";
import { challengeQuery, conflictGameRef, useCancelChallenge, useCreateChallenge } from "@/features/play/api/challenges";
import { failureKindOf } from "@/lib/api/errors";
import { declinedToast } from "@/lib/realtime/handlers/challenge";
import { useConnection } from "@/lib/realtime/useConnection";
import { ChallengeAside, ChallengeBar, ChallengeStage } from "./ChallengeStage";
import { cancelFailedText, clockLabel, creatorSideOf, elapsedLabel, ratingText, shareEyebrow, shareText, SHARE_COPY, sideWord, tcTitle } from "./challenge-copy";
import { COPIED_MS, CopyLinkField } from "./CopyLinkField";
import { QrCode } from "./QrCode";
import { ShareButton } from "./ShareButton";
import { trackChallenge } from "./telemetry";
import { useChallengeWatch } from "./useChallengeWatch";

export const JOINED_NAVIGATE_MS = 1_000;

export type ChallengeShareScreenProps = {
  initial: ChallengePublic;
  /** Absolute `/join/<code>` URL (appOrigin). */
  url: string;
  /** The same options for New Link / Create a New Link (the creator's own link). */
  options: ChallengeCreateInput;
  /** `?to=` (the hub's opponent hint), validated. */
  to: string | null;
  /** The server's clock at render (the waiting counter hydrates without a mismatch). */
  nowMs: number;
  /** /dev/ui/play/challenge: a fixed state, no socket, no requests. */
  demoState?: SharePageState;
};

export function ChallengeShareScreen({ initial, url, options, to, nowMs, demoState }: ChallengeShareScreenProps) {
  const router = useRouter();
  const demo = demoState !== undefined;
  const { data } = useQuery({ ...challengeQuery(initial.code), initialData: initial, initialDataUpdatedAt: nowMs, enabled: !demo });
  const dto = data ?? initial;
  const [now, setNow] = useState(nowMs);
  const [local, setLocal] = useState<"copied" | "error" | null>(null);
  // P10 (plan §4.11 "challenge share waiting: Tell me when they join"): offered only while the browser can still be
  // asked and P10's prompt host is mounted (account-v3 on); features/notifications/auto-prompt.ts.
  const [canNotify, setCanNotify] = useState(false);
  useEffect(() => {
    if (demo) return;
    let off: (() => void) | null = null;
    let live = true;
    void import("@/features/notifications/auto-prompt").then((m) => {
      if (!live) return;
      setCanNotify(m.canOfferNotifPrompt());
      // The app-wide host mounts after hydration: ask again when it does (verify-2 TQ7).
      off = m.onNotifPromptHostChange(() => setCanNotify(m.canOfferNotifPrompt()));
    });
    return () => {
      live = false;
      off?.();
    };
  }, [demo]);
  const socket = useConnection();
  const cancel = useCancelChallenge(dto.code);
  const create = useCreateChallenge({ navigate: false });

  const server = sharePageStateOf(dto.status);
  const expiredByClock = server === "waiting" && now >= Date.parse(dto.expiresAt);
  const state: SharePageState = demoState ?? (local === "error" ? "error" : expiredByClock ? "expired" : server === "waiting" && local === "copied" ? "copied" : server);

  useEffect(() => {
    if (demo) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [demo]);

  useChallengeWatch(
    dto.code,
    {
      accepted: () => undefined, // the cache patch flips `server` to joined
      declined: (ev) => notify.info(declinedToast(ev), { id: `chl:${ev.code}:declined` }),
    },
    !demo,
  );

  useEffect(() => {
    if (state !== "joined" || !dto.gameRef || demo) return;
    router.prefetch(`/game/${dto.gameRef}`);
    const t = setTimeout(() => router.replace(`/game/${dto.gameRef}`), JOINED_NAVIGATE_MS);
    return () => clearTimeout(t);
  }, [state, dto.gameRef, router, demo]);

  useEffect(() => {
    if (state === "expired" && !demo) trackChallenge("challenge_expired_seen", {});
  }, [state, demo]);

  // `copied` lasts as long as the field's confirmation (2 s), then the page reads `waiting` again.
  useEffect(() => {
    if (local !== "copied") return;
    const t = setTimeout(() => setLocal(null), COPIED_MS);
    return () => clearTimeout(t);
  }, [local]);

  const newLink = () => {
    if (demo) return;
    setLocal(null);
    create.mutate(options, {
      onSuccess: (created) => router.replace(`/play/friend/${created.code}${to ? `?to=${encodeURIComponent(to)}` : ""}`),
      onError: () => setLocal("error"),
    });
  };

  const side = creatorSideOf(dto);
  const orientation = side ?? "w";
  const clock = clockLabel(dto.tc.initialSeconds);
  const live = state === "waiting" || state === "copied";
  const top = <ChallengeBar initials="?" name={SHARE_COPY.friendName} sub={state === "joined" ? "Joined" : SHARE_COPY.notJoined} live={live} clock={clock} testId="challenge-bar-friend" />;
  const bottom = (
    <ChallengeBar
      initials={dto.creator.initials}
      avatarUrl={dto.creator.avatarUrl}
      name={dto.creator.displayName}
      rating={ratingText(dto.creator)}
      sub={`${sideWord(side)} · you`}
      clock={clock}
      testId="challenge-bar-you"
    />
  );
  const boardLabel = dto.position
    ? `${dto.position.name}${dto.position.afterLabel ? `, ${dto.position.afterLabel}` : ""}. Waiting for your friend to join.`
    : "Start position. Waiting for your friend to join.";

  const head = (
    <div className="ch-head">
      <span className="ch-lbl" data-testid="challenge-eyebrow">
        {shareEyebrow(dto, to)}
      </span>
      <h1 className="ch-h1">{SHARE_COPY.title}</h1>
      {to ? (
        <p className="m-0 ch-soft" data-testid="challenge-to">
          {SHARE_COPY.sendTo(to)}
        </p>
      ) : null}
    </div>
  );

  let body: React.ReactNode;
  let footer: React.ReactNode = null;
  if (state === "waiting" || state === "copied") {
    body = (
      <>
        {head}
        <CopyLinkField
          url={url}
          forceCopied={demoState === "copied"}
          onCopied={() => {
            setLocal("copied");
            trackChallenge("challenge_link_copied", {});
          }}
        />
        <div className="ch-qrrow">
          <span className="ch-qr">
            <QrCode value={url} label={`QR code for the challenge link ${url}`} />
          </span>
          <div className="flex min-w-0 flex-col gap-2">
            <span className="ch-qr">{SHARE_COPY.qrCaption}</span>
            <ShareButton url={url} text={shareText(dto.creator.displayName, dto.tc)} onShared={() => trackChallenge("challenge_shared", { method: "native" })} />
          </div>
        </div>
        <div role="status" className="ch-wait" data-testid="challenge-waiting">
          <Spinner size="sm" />
          <span className="ch-wait__t">
            <span className="font-medium">
              Waiting for your friend · <span className="ch-mono">{elapsedLabel(dto.createdAt, now)}</span>
            </span>
            <span className="ch-soft ch-short-hide" style={{ fontSize: "0.875rem" }}>
              {SHARE_COPY.waitingSub}
            </span>
          </span>
        </div>
        {canNotify ? (
          <div>
            <Button
              variant="secondary"
              data-testid="challenge-notify-me"
              onClick={() => {
                void import("@/features/notifications/auto-prompt").then((m) => {
                  if (!m.maybeOpenNotifPrompt("challenge")) setCanNotify(false);
                });
              }}
            >
              {SHARE_COPY.notifyMe}
            </Button>
          </div>
        ) : null}
        <div>
          <Button
            variant="text"
            loading={cancel.isPending}
            loadingLabel={SHARE_COPY.cancelling}
            disabled={cancel.isPending}
            data-testid="challenge-cancel"
            onClick={() => {
              if (demo) return;
              cancel.mutate();
              trackChallenge("challenge_cancelled", { elapsed_ms: Math.min(86_400_000, Math.max(0, now - Date.parse(dto.createdAt))) });
            }}
          >
            {SHARE_COPY.cancel}
          </Button>
          {cancel.isError && !conflictGameRef(cancel.error) ? (
            <p role="alert" className="m-0 mt-1 text-ui text-cb-bad" data-testid="challenge-cancel-error">
              {cancelFailedText(failureKindOf(cancel.error, typeof navigator === "undefined" || navigator.onLine !== false))}
            </p>
          ) : null}
        </div>
      </>
    );
  } else if (state === "joined") {
    body = (
      <>
        {head}
        <div role="status" className="ch-wait" data-testid="challenge-joined">
          <span className="ch-wait__t">
            <span className="font-medium">{SHARE_COPY.joined}</span>
          </span>
        </div>
      </>
    );
    footer = dto.gameRef ? (
      <Button asChild variant="primary" size="lg" block>
        <Link href={`/game/${dto.gameRef}`} data-testid="challenge-go">
          {SHARE_COPY.joined} · {SHARE_COPY.goToBoard}
        </Link>
      </Button>
    ) : null;
  } else if (state === "expired") {
    body = (
      <>
        {head}
        <div className="flex flex-col gap-2.5" data-testid="challenge-expired">
          <span className="ch-lbl" data-tone="warn">
            {SHARE_COPY.expiredEyebrow}
          </span>
          <p className="m-0">{SHARE_COPY.expiredBody}</p>
          <div>
            <Button variant="primary" loading={create.isPending} onClick={newLink} data-testid="challenge-new">
              {SHARE_COPY.newLinkLong}
            </Button>
          </div>
        </div>
      </>
    );
  } else if (state === "cancelled") {
    body = (
      <>
        {head}
        <div className="flex flex-col gap-2.5" data-testid="challenge-cancelled">
          <span className="ch-lbl">{SHARE_COPY.cancelledEyebrow}</span>
          <p className="m-0">{SHARE_COPY.cancelledBody}</p>
          <div className="ch-row">
            <Button variant="primary" loading={create.isPending} onClick={newLink} data-testid="challenge-new">
              {SHARE_COPY.newLink}
            </Button>
            <Button asChild variant="secondary">
              <Link href="/play?tab=friend">{SHARE_COPY.backToPlay}</Link>
            </Button>
          </div>
        </div>
      </>
    );
  } else {
    body = (
      <>
        {head}
        <div role="alert" className="flex flex-col gap-2.5" data-testid="challenge-error">
          <span className="ch-lbl" data-tone="bad">
            {SHARE_COPY.errorEyebrow}
          </span>
          <p className="m-0">{SHARE_COPY.errorBody}</p>
          <div>
            <Button variant="primary" loading={create.isPending} onClick={newLink}>
              {SHARE_COPY.tryAgain}
            </Button>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {/* Phones and iPad portrait (§4.4): the shell's top bar reads "‹ Play · Friend game · Blitz 5+3", as the queue's
          does (verify-1 UI #3: the share page showed the brand and SubNav without a way back). */}
      <ShellBackOverride target={SHARE_BACK} />
      <TopBarTitle>
        <span className="ch-lbl" style={{ color: "var(--cb-text)" }} data-testid="challenge-topbar-title">
          {`Friend game · ${tcTitle(dto.tc)}`}
        </span>
      </TopBarTitle>
      <ChallengeStage
        testId="challenge-share"
        state={state}
        socket={socket}
        fen={dto.position?.fen ?? START_FEN}
        boardLabel={boardLabel}
        orientation={orientation}
        dimmed={state !== "joined"}
        top={top}
        bottom={bottom}
        aside={
          <ChallengeAside label="Challenge link" footer={footer}>
            {body}
          </ChallengeAside>
        }
      />
    </>
  );
}

/** The phone Back of the share page: the hub's Friend tab (§4.4). */
const SHARE_BACK = { key: "play", href: "/play?tab=friend", label: "Play" } as const;

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** The link the page shows (exported for the demo route): the share page's own absolute URL. */
export function joinUrl(origin: string, code: string): string {
  return `${origin}${challengeJoinPath(code)}`;
}
