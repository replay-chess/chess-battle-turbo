"use client";

// `/s/<code>`: a shared position (phase-09 plan §4.0, §4.7; DR/V3PositionShare). One viewport (BoardStage lock mode):
//   bars    top "? Opponent · Friend or engine · 5:00"; bottom the viewer "KO knightowl_88 1184 · White · 5:00"
//           (signed out: "You"); the viewer plays the side to move, which is also the board's orientation
//   board   the share's FEN, static (no input: the position is played in a game, not here)
//   aside   eyebrow "Shared position · from lucena_now" (anonymous: "from a Replay Chess player"; owner: "Shared by
//           you"), serif title, tags (side to move · "After 23…Qd6" · themes), the note as a quote and "Play it out…",
//           Report Position (not to the owner; signed out: a mail), the paywalled card, then the actions (ShareActions)
//   stack   phones and iPad portrait: bars 44, a full-width board, the card scrolls, the actions in the bottom bar,
//           no tab bar (share.css)
//   not_found  the start position dimmed and `aria-hidden` (a revoked share's FEN is never shown), "Not found", "This
//           Position Isn't Available" + Browse Legend Positions. The owner's Stop Sharing lands here at once.
// Chrome: members get the app shell from `(app)/layout.tsx`; everyone else gets this page's own marketing header.
import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import type { SharePublic } from "@repo/contracts/http/position-share";
import { initialsOf } from "@repo/game-core/rules/describe";
import { StaticBoard } from "@/components/board/StaticBoard";
import { BoardStage } from "@/components/layout/BoardStage";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { useRefreshWhenEntitled } from "@/features/play/shared/useRefreshWhenEntitled";
import { ShellBackOverride } from "@/components/shell/back-override";
import { useChrome } from "@/components/shell/chrome-context";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { BROWSE_POSITIONS_HREF, PAYWALL_COPY, SHARE_COPY } from "./copy";
import { ReportShare } from "./ReportShare";
import { ShareActions, ShareOwnerRow, ShareStatus, useShareActions, type ShareDemo } from "./ShareActions";
import { canReportShare, clockLabel, eyebrowOf, signInHref, signUpHref, tagsOf, viewStateOf, type ShareViewer } from "./share-state";
import { trackShare } from "./telemetry";
import "./share.css";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const PLAY_BACK = { key: "play", href: "/play", label: "Play" } as const;
const NOT_FOUND_LABEL = "The starting position, dimmed.";

function Chip({ initials, name, rating, sub, clock, testId }: { initials: string; name: string; rating: string | null; sub: string; clock: string; testId: string }) {
  return (
    <div className="sp-chip" data-testid={testId}>
      <span className="sp-chip__av" aria-hidden="true">
        {initials}
      </span>
      <span className="sp-chip__nm">
        <span>
          {name} {rating ? <span className="sp-mono">{rating}</span> : null}
        </span>
        <span className="sp-mono">{sub}</span>
      </span>
      <span className="sp-chip__clk" aria-label={`Clock ${clock}`}>
        {clock}
      </span>
    </div>
  );
}

/** The header of the marketing chrome (signed out, signed-in non-members): the V3 `.tn` row. Links only. */
export function ShareTopNav({ code, signedIn }: { code: string | null; signedIn: boolean }) {
  return (
    <header className="sp-tn" data-testid="marketing-header">
      <Link className="sp-tn__logo" href="/" aria-label="ReplayChess home">
        <Image src="/chess-logo-bnw.png" alt="" width={28} height={28} />
        <span className="sp-tn__word">ReplayChess</span>
      </Link>
      <nav className="sp-tn__links" aria-label="Main">
        <Link href="/#how">Coaching</Link>
        <Link href="/legends">Learn</Link>
        <Link href="/blog">Blog</Link>
        <Link href="/pricing">Pricing</Link>
      </nav>
      {/* Signed-in non-members get the paywalled card's own action (trial or renew), so the header offers none. */}
      {signedIn ? null : (
        <div className="sp-tn__r">
          <Button asChild variant="secondary" size="sm">
            <Link href={code ? signInHref(code) : "/sign-in"} prefetch={false}>
              {SHARE_COPY.signIn}
            </Link>
          </Button>
          <Button asChild size="sm">
            <Link href={code ? signUpHref(code) : "/pricing"} prefetch={false}>
              Start Free Trial
            </Link>
          </Button>
        </div>
      )}
    </header>
  );
}

/** In the shell the layout already gives the stage; otherwise this page brings its own, with the marketing header. */
export function Frame({ code, signedIn, children }: { code: string | null; signedIn: boolean; children: React.ReactNode }) {
  const chrome = useChrome();
  if (chrome === "shell") return <>{children}</>;
  return (
    <ViewportStage topbar={<ShareTopNav code={code} signedIn={signedIn} />} topbarAlways data-testid="share-marketing">
      {children}
    </ViewportStage>
  );
}

function NotFoundAside() {
  return (
    <div className="sp-side" data-testid="share-not-found">
      <div className="sp-scroll rc-scroll" tabIndex={0} role="region" aria-label="Shared position">
        <div role="alert" className="flex flex-col gap-2.5">
          <span className="sp-lbl" data-tone="bad">
            {SHARE_COPY.notFoundEyebrow}
          </span>
          <h1 className="sp-h1">{SHARE_COPY.notFoundTitle}</h1>
          <p className="sp-p">{SHARE_COPY.notFoundBody}</p>
          <Button asChild className="self-start">
            <Link href={BROWSE_POSITIONS_HREF} data-testid="share-browse">
              {SHARE_COPY.browse}
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

/** `not_found`: unknown, revoked or just stopped (the page's `not-found.tsx` and the owner's Stop Sharing). */
export function SharedPositionNotFound({ code, signedIn }: { code: string | null; signedIn: boolean }) {
  return (
    <Frame code={code} signedIn={signedIn}>
      <div data-rc-pshare="" style={{ display: "contents" }} data-testid="shared-position" data-state="not_found">
        <BoardStage
          label="Board"
          asideWidth="hub"
          top={<Chip initials="?" name={SHARE_COPY.opponent} rating={null} sub={SHARE_COPY.opponentSub} clock="–" testId="share-top-bar" />}
          bottom={<Chip initials="?" name={SHARE_COPY.you} rating={null} sub="White" clock="–" testId="share-bottom-bar" />}
          board={
            <div className="sp-board" data-dimmed="" aria-hidden="true">
              <StaticBoard fen={START_FEN} label={NOT_FOUND_LABEL} data-testid="share-board" />
            </div>
          }
          aside={<NotFoundAside />}
        />
      </div>
    </Frame>
  );
}

export type SharedPositionScreenProps = {
  share: SharePublic;
  viewer: ShareViewer;
  /** The absolute link (`appUrl('/s/<code>')`), for the owner's Copy Link. */
  link: string;
  /** /dev/ui demo: no network, no telemetry; a forced `creating` (pending) or error. */
  demo?: ShareDemo | null;
};

export function SharedPositionScreen({ share, viewer, link, demo = null }: SharedPositionScreenProps) {
  const [revoked, setRevoked] = useState(false);
  const controller = useShareActions({
    share,
    link,
    demo,
    onRevoked: () => setRevoked(true),
    onRevokeFailed: () => setRevoked(false),
  });
  const state = viewStateOf(viewer);
  // Paywalled: a trial or renewal in another tab shows here on return (or at once with a live socket).
  useRefreshWhenEntitled(viewer.access === "paywalled" && !demo);

  useEffect(() => {
    if (demo) return;
    trackShare("shared_position_viewed", {
      signed_in: viewer.access !== "signed_out",
      member: viewer.access === "member",
      is_owner: viewer.owner,
      state,
    });
    // One view per page load: the share and the viewer are fixed for the page's life, so these never change.
  }, [demo, state, viewer.access, viewer.owner]);

  if (revoked) return <SharedPositionNotFound code={share.code} signedIn={viewer.access !== "signed_out"} />;

  const clock = clockLabel(share.defaultTc);
  const side = share.sideToMove === "w" ? "White" : "Black";
  const title = share.title ?? SHARE_COPY.untitled;
  const paywall = viewer.access === "paywalled" && viewer.reason ? PAYWALL_COPY[viewer.reason] : null;

  return (
    <Frame code={share.code} signedIn={viewer.access !== "signed_out"}>
      {/* Phones: the shell's top bar shows Back to Play instead of the brand (§4.7 "Header (back)"). */}
      <ShellBackOverride target={PLAY_BACK} />
      <div
        data-rc-pshare=""
        style={{ display: "contents" }}
        data-testid="shared-position"
        data-state={controller.pending ? "creating" : viewer.access === "paywalled" ? "paywalled" : "default"}
        data-variant={viewer.owner ? "owner" : viewer.access === "signed_out" ? "guest" : share.sharer ? "member" : "anonymous"}
      >
        <BoardStage
          label="Board"
          asideWidth="hub"
          top={<Chip initials="?" name={SHARE_COPY.opponent} rating={null} sub={SHARE_COPY.opponentSub} clock={clock} testId="share-top-bar" />}
          bottom={
            <Chip
              initials={viewer.access === "signed_out" ? "?" : initialsOf(viewer.name).slice(0, 2) || "?"}
              name={viewer.name}
              rating={viewer.rating}
              sub={side}
              clock={clock}
              testId="share-bottom-bar"
            />
          }
          board={
            <div className="sp-board" data-fen={share.fen}>
              <StaticBoard fen={share.fen} orientation={share.sideToMove} label={SHARE_COPY.boardLabel(share.title, share.subtitle, share.sideToMove)} data-testid="share-board" />
            </div>
          }
          aside={
            <div className="sp-side" data-testid="share-panel">
              <div className="sp-scroll rc-scroll" tabIndex={0} role="region" aria-label="Shared position">
                <div className="flex flex-col gap-2">
                  <span className="sp-lbl" data-testid="share-eyebrow">
                    {eyebrowOf(share, viewer.owner)}
                  </span>
                  <h1 className="sp-h1" data-testid="share-title">
                    {title}
                  </h1>
                  <div className="sp-tags" data-testid="share-tags">
                    {tagsOf(share).map((t) => (
                      <Tag key={t}>{t}</Tag>
                    ))}
                  </div>
                  {share.note ? (
                    <blockquote className="sp-quote" data-testid="share-note">
                      “{share.note}”
                    </blockquote>
                  ) : null}
                  <p className={cn("sp-p", share.note ? "sp-short-hide" : "")}>
                    {viewer.access === "signed_out" ? SHARE_COPY.signedOutLine : SHARE_COPY.explain}
                  </p>
                  {canReportShare(share, viewer) ? (
                    <ReportShare code={share.code} link={link} signedIn={viewer.access !== "signed_out"} demo={demo !== null} />
                  ) : null}
                </div>
                {paywall ? (
                  <div className="sp-pay" data-testid="share-paywall" data-reason={viewer.reason ?? undefined}>
                    <span className="sp-lbl">{paywall.eyebrow}</span>
                    <span>{paywall.body}</span>
                  </div>
                ) : null}
                <ShareStatus controller={controller} />
                {viewer.owner ? <ShareOwnerRow controller={controller} stack /> : null}
              </div>
              <ShareActions share={share} viewer={viewer} controller={controller} layout="foot" />
            </div>
          }
          footer={<ShareActions share={share} viewer={viewer} controller={controller} layout="bar" />}
        />
      </div>
    </Frame>
  );
}
