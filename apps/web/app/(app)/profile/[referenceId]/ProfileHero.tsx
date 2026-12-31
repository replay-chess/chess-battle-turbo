"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import Image from "next/image";
import { getInitials } from "@/lib/utils";
import { Link as LinkIcon, Check, ExternalLink } from "lucide-react";
import type { LegacyReplayRatings } from "@/lib/profile/legacy-ratings";

interface ProfileUser {
  referenceId: string;
  code: string;
  name: string;
  profilePictureUrl: string | null;
  createdAt: string;
}

interface ProfileChessComProfile {
  chessComHandle: string;
  rapidRating: number | null;
  rapidBestRating: number | null;
  blitzRating: number | null;
  blitzBestRating: number | null;
  bulletRating: number | null;
  bulletBestRating: number | null;
  dailyRating: number | null;
  dailyBestRating: number | null;
  lastSyncedAt: string;
}

interface ProfileHeroProps {
  user: ProfileUser;
  chessComProfile: ProfileChessComProfile | null;
  /** fix-r6: the ReplayChess ratings (the sidebar's numbers); absent from an older API answer. */
  replayRatings?: LegacyReplayRatings | null;
}

const REPLAY_POOLS = [
  { key: "rapid", label: "Rapid", icon: "♜" },
  { key: "blitz", label: "Blitz", icon: "♞" },
  { key: "bullet", label: "Bullet", icon: "♟" },
] as const;

const RATING_CATEGORIES = [
  { key: "rapid", label: "Rapid", icon: "♜" },
  { key: "blitz", label: "Blitz", icon: "♞" },
  { key: "bullet", label: "Bullet", icon: "♟" },
  { key: "daily", label: "Daily", icon: "♝" },
] as const;

function formatMemberSince(dateString: string): string {
  return new Date(dateString).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
}

export function ProfileHero({ user, chessComProfile, replayRatings = null }: ProfileHeroProps) {
  const hasReplay = !!replayRatings && REPLAY_POOLS.some(({ key }) => replayRatings[key] !== null);
  const [copied, setCopied] = useState(false);

  const handleShare = async () => {
    const profileUrl = `${window.location.origin}/profile/${user.referenceId}`;

    try {
      await navigator.clipboard.writeText(profileUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for older browsers
      const textArea = document.createElement("textarea");
      textArea.value = profileUrl;
      textArea.style.position = "fixed";
      textArea.style.opacity = "0";
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand("copy");
      document.body.removeChild(textArea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
      className="border border-cb-border relative"
    >
      {/* Top section: identity */}
      <div className="p-6 sm:p-8">
        {/* Share button — top right */}
        <button
          onClick={handleShare}
          className="absolute top-5 right-5 sm:top-7 sm:right-7 group flex items-center gap-2 transition-all duration-300"
          aria-label="Copy profile link"
        >
          <AnimatePresence mode="wait">
            {copied ? (
              <motion.div
                key="copied"
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={{ duration: 0.15 }}
                className="flex items-center gap-1.5"
              >
                <Check className="w-3.5 h-3.5 text-cb-text-secondary" strokeWidth={2} />
                <span
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-cb-text-secondary text-[10px] tracking-[0.15em] uppercase"
                >
                  Copied
                </span>
              </motion.div>
            ) : (
              <motion.div
                key="share"
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={{ duration: 0.15 }}
                className="flex items-center gap-1.5"
              >
                <LinkIcon
                  className="w-3.5 h-3.5 text-cb-text-faint group-hover:text-cb-text-secondary transition-colors duration-200"
                  strokeWidth={1.5}
                />
                <span
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-cb-text-faint group-hover:text-cb-text-secondary text-[10px] tracking-[0.15em] uppercase transition-colors duration-200"
                >
                  Share
                </span>
              </motion.div>
            )}
          </AnimatePresence>
        </button>

        <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6">
          {/* Avatar */}
          <div className="relative w-20 h-20 sm:w-24 sm:h-24 border border-cb-border-strong bg-cb-hover flex-shrink-0 overflow-hidden">
            {user.profilePictureUrl ? (
              <Image
                src={user.profilePictureUrl}
                unoptimized
                alt={user.name}
                fill
                className="object-cover"
                sizes="96px"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <span
                  style={{ fontFamily: "'Instrument Serif', serif" }}
                  className="text-cb-text-secondary text-2xl sm:text-3xl"
                >
                  {getInitials(user.name)}
                </span>
              </div>
            )}
          </div>

          {/* Info */}
          <div className="flex flex-col items-center sm:items-start gap-2">
            <h1
              style={{ fontFamily: "'Instrument Serif', serif" }}
              className="text-cb-text text-2xl sm:text-3xl tracking-tight"
            >
              {user.name}
            </h1>

            <div className="flex items-center gap-3">
              <span
                style={{ fontFamily: "'Geist Mono', monospace" }}
                className="text-cb-text-muted text-sm tracking-wider"
              >
                #{user.code}
              </span>
              <div className="w-px h-3 bg-cb-text-faint" />
              <span
                style={{ fontFamily: "'Geist', sans-serif" }}
                className="text-cb-text-muted text-xs tracking-wide"
              >
                Member since {formatMemberSince(user.createdAt)}
              </span>
            </div>

            {/* Chess.com handle inline */}
            {chessComProfile && (
              <a
                href={`https://www.chess.com/member/${chessComProfile.chessComHandle}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-cb-text-faint hover:text-cb-text-muted transition-colors duration-200 mt-1"
              >
                <span
                  style={{ fontFamily: "'Geist Mono', monospace" }}
                  className="text-xs"
                >
                  chess.com/{chessComProfile.chessComHandle}
                </span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        </div>
      </div>

      {/* fix-r6: the ReplayChess ratings first, the numbers the sidebar and the games show. */}
      {hasReplay && replayRatings ? (
        <div className="border-t border-cb-border" data-testid="profile-replay-ratings">
          <p
            style={{ fontFamily: "'Geist', sans-serif" }}
            className="px-3 pt-3 sm:px-5 text-cb-text-faint text-[10px] tracking-[0.15em] uppercase"
          >
            ReplayChess rating
          </p>
          <div className="grid grid-cols-3 gap-px bg-cb-hover">
            {REPLAY_POOLS.map(({ key, label, icon }) => {
              const r = replayRatings[key];
              return (
                <div key={key} className="bg-cb-bg px-3 py-3.5 sm:px-5 sm:py-4 text-center sm:text-left" data-testid={`profile-replay-${key}`}>
                  <div className="flex items-center justify-center sm:justify-start gap-1.5 mb-1.5">
                    <span className="text-cb-text-faint text-xs hidden sm:inline">{icon}</span>
                    <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-cb-text-faint text-[9px] sm:text-[10px] tracking-[0.15em] uppercase">
                      {label}
                    </p>
                  </div>
                  <p style={{ fontFamily: "'Geist Mono', monospace" }} className="text-cb-text text-lg sm:text-xl font-medium leading-none">
                    {r ? `${r.rating}${r.provisional ? "?" : ""}` : "—"}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Chess.com ratings strip, named by its source (fix-r6: it read as this site's rating). */}
      {chessComProfile && (
        <div className="border-t border-cb-border" data-testid="profile-chesscom-ratings">
          <p
            style={{ fontFamily: "'Geist', sans-serif" }}
            className="px-3 pt-3 sm:px-5 text-cb-text-faint text-[10px] tracking-[0.15em] uppercase"
          >
            Chess.com rating
          </p>
          <div className="grid grid-cols-4 gap-px bg-cb-hover">
            {RATING_CATEGORIES.map(({ key, label, icon }) => {
              const rating = chessComProfile[
                `${key}Rating` as keyof ProfileChessComProfile
              ] as number | null;
              const bestRating = chessComProfile[
                `${key}BestRating` as keyof ProfileChessComProfile
              ] as number | null;

              return (
                <div
                  key={key}
                  className="bg-cb-bg px-3 py-3.5 sm:px-5 sm:py-4 text-center sm:text-left"
                >
                  <div className="flex items-center justify-center sm:justify-start gap-1.5 mb-1.5">
                    <span className="text-cb-text-faint text-xs hidden sm:inline">
                      {icon}
                    </span>
                    <p
                      style={{ fontFamily: "'Geist', sans-serif" }}
                      className="text-cb-text-faint text-[9px] sm:text-[10px] tracking-[0.15em] uppercase"
                    >
                      {label}
                    </p>
                  </div>
                  <p
                    style={{ fontFamily: "'Geist Mono', monospace" }}
                    className="text-cb-text text-lg sm:text-xl font-medium leading-none"
                  >
                    {rating ?? "—"}
                  </p>
                  {bestRating && (
                    <p
                      style={{ fontFamily: "'Geist', sans-serif" }}
                      className="text-cb-text-faint text-[10px] mt-1 hidden sm:block"
                    >
                      Best {bestRating}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </motion.div>
  );
}
