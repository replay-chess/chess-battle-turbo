"use client";

// The ⋯ menu (plan §4.1 "Overlays"; V3ReviewSummary .menu): Flip Board; Share Analysis (flag review-share; disabled
// until DONE); Download PGN; Compare with {Legend} (legend games; hover or focus prefetches the comparison, which is
// safe because A9 queues nothing, P3-D23); How We Grade Moves; Back to the Game. Radix handles the roles, roving focus,
// typeahead, Esc and focus return. P7 adds Ask the Coach (A) after Share (§4.5, OQ9; a deviation from the board). Imported eagerly by ReviewFooter (it renders on the server; a next/dynamic copy
// streamed as a Suspense segment); `MenuButton` is its trigger.
// P9 (WP-G, phase-09 plan §4.8, §4.9): "Share Position" (flag `play-hub-v3`, review done) opens the Share Position
// dialog for the position on the board (`/s/<code>`, SP-1 from the viewer's own finished game at that ply); the dialog
// is loaded on first open.

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Crosshair, Download, GitCompareArrows, Info, MessageCircle, RefreshCcw, Share } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuLinkItem, MenuTrigger } from "@/components/ui/menu";
import { DIALOG_COPY } from "@/features/play/share/copy";
import { legendCompareQuery } from "@/lib/api/queries/review";
import { useFlag } from "@/lib/flags/client";
import { BUTTONS } from "../copy";
import { useReview, useView } from "../context";
import { other } from "../model";
import { gamePath, reviewSharePath } from "../paths";
import { MenuButton } from "./MenuButton";
import { COACH_COPY, useReviewCoachHref } from "./ReviewCoach";
import { useBoardPosition } from "./ReviewBoardColumn";

// One loader for the stub and the preload (a second import() of a module can land in another chunk file).
const loadShareDialog = () => import("@/features/play/share/SharePositionDialog");
const SharePositionDialog = dynamic(loadShareDialog, { ssr: false });

/** "Move 23 · White to move" for the dialog's preview (the share's own subtitle is written by the server). */
function moveLine(fen: string): string {
  const [, side, , , , move] = fen.split(" ");
  return `Move ${Number(move) || 1} · ${side === "b" ? "Black" : "White"} to move`;
}

export default function ReviewMenu({ testId = "review-menu" }: { testId?: string }) {
  const { dto, refId, actions, flags, demo } = useReview();
  const qc = useQueryClient();
  // Hover or focus on Compare prefetches A9 (a pure read: it never queues engine work, P3-D23).
  const prefetchLegend = () => {
    if (!demo) void qc.prefetchQuery(legendCompareQuery(refId));
  };
  // Local, not in the view store: the side footer and the phone action bar each render a menu (one is hidden by CSS).
  const [open, setOpen] = useState(false);
  const flip = useView((v) => v.flip);
  const router = useRouter();
  const legend = dto.game.legend;
  const done = dto.status === "done";
  const go = (href: string) => (demo ? undefined : router.push(href));
  // P7 (§4.5, OQ9): "Ask the coach" after Share, while the coach is on for the viewer and the analysis is done.
  const coachHref = useReviewCoachHref("summary");
  // Share Position (P9): the game position on the board (a walkthrough's tries are not on the game path).
  const sharePositions = useFlag("play-hub-v3") && !demo;
  const [shareOpen, setShareOpen] = useState(false);
  // Opening the dialog from a menu item (staging 2026-12-04, m10: the first tap on Share Position did nothing, the
  // second opened it): the menu hands focus back to ⋯ as it closes, and on a first open the lazy dialog mounted around
  // that moment, so the focus move could land outside the modal and dismiss it. The chunk is fetched when the menu
  // opens, and the menu does not take focus back when it closes to open the dialog (the dialog takes it).
  const toDialog = useRef(false);
  const board = useBoardPosition();
  const flipped = useView((v) => v.flipped);
  const { plies } = useReview();
  const shareFen = plies.fens[board.position] ?? plies.fens[plies.fens.length - 1]!;

  return (
    <>
      <Menu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next && sharePositions) void loadShareDialog().catch(() => undefined);
        }}
      >
        <MenuTrigger asChild>
          <MenuButton aria-haspopup="menu" data-testid={testId} />
        </MenuTrigger>
        <MenuContent
          aria-label="Review options"
          minWidth={240}
          onCloseAutoFocus={(e) => {
            if (!toDialog.current) return;
            toDialog.current = false;
            e.preventDefault();
          }}
        >
          <MenuItem icon={<RefreshCcw />} onSelect={flip} data-testid="menu-flip">
            {BUTTONS.flip}
          </MenuItem>
          {flags.share ? (
            <MenuItem icon={<Share />} disabled={!done} onSelect={() => go(reviewSharePath(refId))} data-testid="menu-share">
              {BUTTONS.share}
            </MenuItem>
          ) : null}
          {sharePositions ? (
            <MenuItem
              icon={<Crosshair />}
              disabled={!done}
              onSelect={() => {
                toDialog.current = true;
                setShareOpen(true);
              }}
              data-testid="menu-share-position"
            >
              {DIALOG_COPY.menuItem}
            </MenuItem>
          ) : null}
          {coachHref ? (
            <MenuItem icon={<MessageCircle />} onSelect={() => go(coachHref)} shortcut="A" data-testid="menu-ask-coach">
              {COACH_COPY.ask}
            </MenuItem>
          ) : null}
          <MenuItem icon={<Download />} onSelect={actions.downloadPgn} data-testid="menu-pgn">
            {BUTTONS.downloadPgn}
          </MenuItem>
          {legend ? (
            <MenuItem
              icon={<GitCompareArrows />}
              onSelect={() => go(legend.compareHref)}
              onPointerEnter={prefetchLegend}
              onFocus={prefetchLegend}
              data-testid="menu-compare"
            >
              {BUTTONS.compareWith(legend.name)}
            </MenuItem>
          ) : null}
          <MenuLinkItem icon={<Info />} href={demo ? "#how-we-grade" : "/how-we-grade"} data-testid="menu-how-we-grade">
            {BUTTONS.howWeGrade}
          </MenuLinkItem>
          <MenuLinkItem icon={<ChevronLeft />} href={demo ? "#game" : gamePath(refId)} data-testid="menu-back-to-game">
            {BUTTONS.backToGame}
          </MenuLinkItem>
        </MenuContent>
      </Menu>
      {sharePositions && shareOpen ? (
        <SharePositionDialog
          open={shareOpen}
          onOpenChange={(next) => {
            setShareOpen(next);
            // The dialog unmounts on close, so focus cannot go back to the menu item that opened it: the ⋯ button gets
            // it, so keyboard and screen-reader users keep their place (verify-2 UI #7).
            if (!next) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus());
          }}
          source={{ sourceGameRef: refId, sourcePly: board.position }}
          preview={{ fen: shareFen, orientation: flipped ? other(dto.you) : dto.you, title: "From your game", subtitle: moveLine(shareFen) }}
          from="review"
        />
      ) : null}
    </>
  );
}
