"use client";

// The legacy friend-invite join screen (P0–P2: `/join/<gameReferenceId>`), moved here unchanged in behaviour by
// phase-09 WP-F when `/join/[code]` replaced the segment (plan §7.6; deleted with the other legacy Play pages in the
// §7.10 deletion PR). `app/(app)/join/[code]/page.tsx` renders it for a legacy cuid while `play-hub-v3` is off; the
// sign-in redirect the middleware used to do for this member route now happens in that segment's layout.

import React, { useEffect, useState, useRef } from "react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { toastAlreadyInGame } from "./already-in-game";
import { cn, getInitials } from "@/lib/utils";
import { logger } from "@/lib/logger";
import { useRequireSubscription } from "@/lib/hooks/useRequireSubscription";
import { currentAppPath, isSubscriptionRequiredResponse, paywallUrl } from "@/lib/billing/client";
import { motion } from "motion/react";
import { Navbar } from "@/app/components/Navbar";
import { chromeClass, useChrome } from "@/components/shell/chrome-context";
import { Swords, Clock } from "lucide-react";
import { Chess } from "chess.js";
import ChessBoard from "@/app/components/ChessBoard";

interface PositionInfo {
  whitePlayerName: string | null;
  blackPlayerName: string | null;
  tournamentName?: string | null;
  openingName?: string | null;
  openingEco?: string | null;
}

interface GameDetails {
  referenceId: string;
  status: string;
  initialTimeSeconds: number;
  incrementSeconds: number;
  startingFen?: string;
  gameData?: {
    positionInfo?: PositionInfo;
    gameMode?: string;
    [key: string]: unknown;
  };
  creator: {
    userReferenceId: string;
    name: string;
    profilePictureUrl: string | null;
    code: string;
  };
  opponent?: {
    userReferenceId: string;
    name: string;
    profilePictureUrl: string | null;
    code: string;
  };
}

export function LegacyJoinPage({ gameReferenceId }: { gameReferenceId: string }) {
  const { isReady, userObject } = useRequireSubscription();
  const chrome = useChrome();
  const userReferenceId = userObject?.user?.referenceId;
  const router = useRouter();
  const searchParams = useSearchParams();
  const [gameDetails, setGameDetails] = useState<GameDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const autoJoinAttempted = useRef(false);

  useEffect(() => {
    async function fetchGameDetails() {
      try {
        const response = await fetch(
          `/api/chess/game-by-ref/${gameReferenceId}`
        );
        const data = await response.json();

        if (!data.success) {
          setError(data.error || "Failed to fetch game details");
          return;
        }

        setGameDetails(data.data);
      } catch (err) {
        logger.error("Error fetching game:", err);
        setError("Failed to load game details");
      } finally {
        setLoading(false);
      }
    }

    fetchGameDetails();
  }, [gameReferenceId]);

  const handleJoinGame = async () => {
    if (!gameDetails) return;

    setJoining(true);

    try {
      const response = await fetch("/api/chess/join", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          gameReferenceId: gameDetails.referenceId,
          opponentReferenceId: userReferenceId,
        }),
      });

      if (await isSubscriptionRequiredResponse(response)) {
        router.push(paywallUrl(currentAppPath()));
        return;
      }

      const data = await response.json();

      if (toastAlreadyInGame(data, (href) => router.push(href))) {
        setJoining(false);
        autoJoinAttempted.current = true;
        return;
      }
      if (!data.success) {
        throw new Error(data.error || "Failed to join game");
      }

      router.push(`/game/${gameDetails.referenceId}`);
    } catch (err) {
      logger.error("Error joining game:", err);
      toast.error(
        err instanceof Error
          ? err.message
          : "Failed to join game. Please try again."
      );
      setJoining(false);
      autoJoinAttempted.current = true;
    }
  };

  // Auto-join when ?autojoin=true
  useEffect(() => {
    if (
      !autoJoinAttempted.current &&
      searchParams.get("autojoin") === "true" &&
      isReady &&
      userReferenceId &&
      gameDetails &&
      gameDetails.status === "WAITING_FOR_OPPONENT" &&
      !joining
    ) {
      autoJoinAttempted.current = true;
      handleJoinGame();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReady, userReferenceId, gameDetails, joining, searchParams]);

  if (loading || !isReady) {
    return (
      <>
        {chrome === "marketing" && <Navbar />}
        <div className={`min-h-screen bg-cb-bg flex items-center justify-center ${chromeClass(chrome, { marketing: "pt-16 md:pt-24", shell: "pt-6" })}`}>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex flex-col items-center gap-4"
          >
            <div className="w-12 h-12 border-2 border-cb-border-strong border-t-cb-text rounded-full animate-spin" />
            <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-cb-text-muted text-sm tracking-wide">
              {searchParams.get("autojoin") === "true" ? "Joining game..." : "Loading..."}
            </p>
          </motion.div>
        </div>
      </>
    );
  }

  if (error || !gameDetails) {
    return (
      <>
        {chrome === "marketing" && <Navbar />}
        <div className={`min-h-screen bg-cb-bg flex items-center justify-center ${chromeClass(chrome, { marketing: "pt-16 md:pt-24", shell: "pt-6" })} p-4 relative`}>
          {/* Grid background */}
          <div
            className="absolute inset-0 opacity-[0.015]"
            style={{
              backgroundImage: `linear-gradient(90deg, var(--cb-grid-line) 1px, transparent 1px), linear-gradient(var(--cb-grid-line) 1px, transparent 1px)`,
              backgroundSize: '60px 60px',
            }}
          />

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="relative z-10 border border-cb-border p-8 max-w-md text-center"
          >
            <div className="w-16 h-16 border border-cb-border-strong flex items-center justify-center mx-auto mb-6">
              <span className="text-2xl text-cb-text-muted">×</span>
            </div>
            <h2
              style={{ fontFamily: "'Instrument Serif', serif" }}
              className="text-2xl text-cb-text mb-3"
            >
              Game Not Found
            </h2>
            <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-cb-text-muted mb-8">
              {error || "This game doesn't exist or is no longer available."}
            </p>
            <button
              onClick={() => router.push("/play")}
              className={cn(
                "group relative w-full flex items-center justify-center gap-2 px-8 py-4",
                "bg-cb-accent text-cb-accent-fg",
                "transition-all duration-300 overflow-hidden"
              )}
              style={{ fontFamily: "'Geist', sans-serif" }}
            >
              <span className="absolute inset-0 bg-cb-bg origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
              <span className="relative z-10 font-medium group-hover:text-cb-text transition-colors duration-300">
                Create New Game
              </span>
            </button>
          </motion.div>
        </div>
      </>
    );
  }

  const alreadyStarted = gameDetails.status !== "WAITING_FOR_OPPONENT";
  const positionInfo = gameDetails.gameData?.positionInfo;
  const startingFen = gameDetails.startingFen;

  // If auto-joining, show a joining state
  if (joining) {
    return (
      <>
        {chrome === "marketing" && <Navbar />}
        <div className={`min-h-screen bg-cb-bg flex items-center justify-center ${chromeClass(chrome, { marketing: "pt-16 md:pt-24", shell: "pt-6" })}`}>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex flex-col items-center gap-4"
          >
            <div className="w-12 h-12 border-2 border-cb-border-strong border-t-cb-text rounded-full animate-spin" />
            <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-cb-text-muted text-sm tracking-wide">
              Joining game...
            </p>
          </motion.div>
        </div>
      </>
    );
  }

  return (
    <>
      {chrome === "marketing" && <Navbar />}
      <div className={`min-h-screen bg-cb-bg flex items-center justify-center ${chromeClass(chrome, { marketing: "pt-16 md:pt-24 sm:pt-20", shell: "pt-6" })} p-4 relative`}>
        {/* Grid background */}
        <div
          className="absolute inset-0 opacity-[0.015]"
          style={{
            backgroundImage: `linear-gradient(90deg, var(--cb-grid-line) 1px, transparent 1px), linear-gradient(var(--cb-grid-line) 1px, transparent 1px)`,
            backgroundSize: '60px 60px',
          }}
        />

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="relative z-10 border border-cb-border p-6 sm:p-10 max-w-xl w-full"
        >
          {/* Header with Swords icon */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="text-center mb-8"
          >
            <div className="w-16 h-16 bg-cb-accent flex items-center justify-center mx-auto mb-6">
              <Swords className="w-8 h-8 text-cb-accent-fg" strokeWidth={1.5} />
            </div>
            <h1
              style={{ fontFamily: "'Instrument Serif', serif" }}
              className="text-3xl sm:text-4xl text-cb-text"
            >
              Chess Challenge
            </h1>
          </motion.div>

          {/* Creator Info */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            className="border border-cb-border p-5 mb-6"
          >
            <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-xs text-cb-text-muted uppercase tracking-widest mb-4">
              Challenge from
            </p>
            <div className="flex items-center gap-4">
              {gameDetails.creator.profilePictureUrl ? (
                <Image
                  src={gameDetails.creator.profilePictureUrl}
                  unoptimized
                  alt={gameDetails.creator.name}
                  width={56}
                  height={56}
                  className="w-14 h-14 object-cover grayscale"
                />
              ) : (
                <div className="w-14 h-14 bg-cb-accent flex items-center justify-center">
                  <span
                    style={{ fontFamily: "'Geist', sans-serif" }}
                    className="text-sm font-bold text-cb-accent-fg"
                  >
                    {getInitials(gameDetails.creator.name)}
                  </span>
                </div>
              )}
              <div>
                <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-lg font-medium text-cb-text">
                  {gameDetails.creator.name}
                </p>
                <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-sm text-cb-text-muted">
                  @{gameDetails.creator.code}
                </p>
              </div>
            </div>
          </motion.div>

          {/* Position Preview */}
          {startingFen && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.25 }}
              className="mb-6"
            >
              <div className="border border-cb-border p-4">
                <div className="max-w-[280px] mx-auto mb-3">
                  <ChessBoard
                    board={new Chess(startingFen).board()}
                    isInteractive={false}
                    showCoordinates={false}
                    squareSize="responsive-md"
                  />
                </div>
                {positionInfo && (
                  <div className="text-center">
                    {positionInfo.openingName ? (
                      <div className="flex items-center justify-center gap-2">
                        {positionInfo.openingEco && (
                          <span
                            style={{ fontFamily: "'Geist', sans-serif" }}
                            className="text-[10px] tracking-wider text-cb-text-secondary bg-cb-surface-elevated px-1.5 py-0.5 uppercase"
                          >
                            {positionInfo.openingEco}
                          </span>
                        )}
                        <p
                          style={{ fontFamily: "'Instrument Serif', serif" }}
                          className="text-cb-text-secondary text-sm italic"
                        >
                          {positionInfo.openingName}
                        </p>
                      </div>
                    ) : positionInfo.whitePlayerName && positionInfo.blackPlayerName ? (
                      <p
                        style={{ fontFamily: "'Instrument Serif', serif" }}
                        className="text-cb-text-secondary text-sm"
                      >
                        {positionInfo.whitePlayerName}
                        <span className="text-cb-text-faint mx-1.5">vs</span>
                        {positionInfo.blackPlayerName}
                      </p>
                    ) : null}
                    {positionInfo.tournamentName && (
                      <p
                        style={{ fontFamily: "'Geist', sans-serif" }}
                        className="text-cb-text-muted text-xs mt-1"
                      >
                        {positionInfo.tournamentName}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </motion.div>
          )}

          {/* Game Details */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.3 }}
            className="mb-6"
          >
            <div className="border border-cb-border p-4">
              <div className="flex items-center gap-2 mb-2">
                <Clock className="w-4 h-4 text-cb-text-muted" strokeWidth={1.5} />
                <span style={{ fontFamily: "'Geist', sans-serif" }} className="text-xs text-cb-text-muted uppercase tracking-wide">
                  Time Control
                </span>
              </div>
              <p style={{ fontFamily: "'Instrument Serif', serif" }} className="text-2xl text-cb-text">
                {gameDetails.initialTimeSeconds / 60}+{gameDetails.incrementSeconds}
              </p>
            </div>
          </motion.div>

          {/* Warning for already started games */}
          {alreadyStarted && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.4 }}
              className="border border-cb-border-strong p-4 mb-6"
            >
              <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-cb-text-secondary text-center text-sm">
                This game has already started or is no longer available.
              </p>
            </motion.div>
          )}

          {/* Action Buttons */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.5 }}
            className="space-y-3"
          >
            <button
              data-testid="accept-challenge-button"
              onClick={handleJoinGame}
              disabled={joining || alreadyStarted}
              className={cn(
                "group relative w-full flex items-center justify-center gap-2 px-6 py-4",
                "transition-all duration-300 overflow-hidden",
                alreadyStarted
                  ? "bg-cb-surface-elevated text-cb-text-muted cursor-not-allowed"
                  : "bg-cb-accent text-cb-accent-fg",
                "disabled:opacity-50 disabled:cursor-not-allowed"
              )}
              style={{ fontFamily: "'Geist', sans-serif" }}
            >
              {!alreadyStarted && (
                <span className="absolute inset-0 bg-cb-bg origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
              )}
              <span className={cn(
                "relative z-10 font-medium transition-colors duration-300",
                !alreadyStarted && "group-hover:text-cb-text"
              )}>
                {joining
                  ? "Joining..."
                  : alreadyStarted
                    ? "Unavailable"
                    : "Accept Challenge"}
              </span>
            </button>

            <button
              onClick={() => router.push("/")}
              disabled={joining}
              className="w-full text-center py-2 text-cb-text-muted hover:text-cb-text-secondary transition-colors text-sm"
              style={{ fontFamily: "'Geist', sans-serif" }}
            >
              Cancel
            </button>
          </motion.div>
        </motion.div>
      </div>
    </>
  );
}
