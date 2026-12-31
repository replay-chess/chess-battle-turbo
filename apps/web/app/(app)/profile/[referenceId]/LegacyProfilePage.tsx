"use client";

import { useState, useEffect, use } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { motion } from "motion/react";
import { useUserStore } from "@/lib/stores";
import { useFlag } from "@/lib/flags/client";
import { cn } from "@/lib/utils";
import { ArrowRight } from "lucide-react";
import { Navbar } from "@/app/components/Navbar";
import { chromeClass, useChrome } from "@/components/shell/chrome-context";
import { ThemeToggle } from "@/app/components/ThemeToggle";
import { ProfileHero } from "./ProfileHero";
import type { LegacyReplayRatings } from "@/lib/profile/legacy-ratings";
import { StatsOverview } from "./StatsOverview";
import { GameHistory } from "./GameHistory";
import { ChessComConnectModal } from "./ChessComConnectModal";
import { MembershipSection } from "./MembershipSection";

interface ProfileUser {
  referenceId: string;
  code: string;
  name: string;
  profilePictureUrl: string | null;
  createdAt: string;
}

interface ProfileStats {
  totalGamesPlayed: number;
  gamesWon: number;
  gamesLost: number;
  gamesDrawn: number;
  winRate: number;
  currentWinStreak: number;
  longestWinStreak: number;
  averageGameDuration: number | null;
  lastPlayedAt: string | null;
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

interface ProfileGame {
  referenceId: string;
  opponent: {
    name: string;
    profilePictureUrl: string | null;
    code: string | null;
  } | null;
  outcome: "win" | "loss" | "draw";
  result: string;
  timeControl: string;
  completedAt: string | null;
}

interface ProfileData {
  user: ProfileUser;
  stats: ProfileStats | null;
  chessComProfile: ProfileChessComProfile | null;
  /** fix-r6: the ReplayChess ratings (lib/profile/legacy-ratings.ts). */
  replayRatings?: LegacyReplayRatings | null;
  games: ProfileGame[];
}

const ProfilePage = ({
  params,
}: {
  params: Promise<{ referenceId: string }>;
}) => {
  const router = useRouter();
  const { referenceId } = use(params);
  const chrome = useChrome();
  // P4 (phase-04 plan §4.11): with `import-v3` on, "Connect" opens Settings › Connected accounts instead of the
  // legacy modal (which stays for flag-off viewers until the parity check deletes it, §12.6).
  const importV3 = useFlag("import-v3");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ProfileData | null>(null);
  const [showConnectModal, setShowConnectModal] = useState(false);
  // Bumped to re-fetch the profile (e.g. after connecting chess.com).
  const [reloadKey, setReloadKey] = useState(0);

  // Read current user's referenceId from store instead of fetching
  const currentUserRefId = useUserStore((s) => s.user?.referenceId ?? null);

  useEffect(() => {
    let cancelled = false;

    const fetchProfile = async () => {
      try {
        const response = await fetch(`/api/profile/${referenceId}`);
        const result = await response.json();
        if (cancelled) return;

        if (!result.success) {
          setError(result.error || "Profile not found");
          return;
        }

        setData(result.data);
      } catch {
        if (!cancelled) setError("Failed to load profile");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void fetchProfile();
    return () => {
      cancelled = true;
    };
  }, [referenceId, reloadKey]);

  const isOwnProfile = currentUserRefId === referenceId;

  const handleConnectSuccess = () => {
    setShowConnectModal(false);
    // Re-fetch profile data to show the new chess.com ratings
    setReloadKey((key) => key + 1);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-cb-bg flex items-center justify-center">
        <div className="flex flex-col items-center">
          <div className="w-10 h-10 border border-cb-border-strong border-t-cb-text-secondary rounded-full animate-spin mb-6" />
          <p
            style={{ fontFamily: "'Geist', sans-serif" }}
            className="text-cb-text-muted text-xs tracking-[0.2em] uppercase"
          >
            Loading Profile
          </p>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-cb-bg flex items-center justify-center">
        <div className="text-center">
          <span className="text-cb-text-faint text-6xl block mb-6">♔</span>
          <p
            style={{ fontFamily: "'Instrument Serif', serif" }}
            className="text-cb-text text-xl mb-2"
          >
            {error || "Profile not found"}
          </p>
          <p
            style={{ fontFamily: "'Geist', sans-serif" }}
            className="text-cb-text-muted text-sm mb-8"
          >
            This player may not exist or their profile is unavailable
          </p>
          <button
            onClick={() => router.push("/")}
            className="px-6 py-2.5 border border-cb-border-strong text-cb-text-secondary hover:border-cb-border-strong hover:text-cb-text transition-colors duration-300"
            style={{ fontFamily: "'Geist', sans-serif" }}
          >
            Back to Home
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-cb-bg text-cb-text">
      {chrome === "marketing" && <Navbar />}

      {/* Subtle grid background */}
      <div
        className="fixed inset-0 opacity-[0.015] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(90deg, var(--cb-grid-line) 1px, transparent 1px), linear-gradient(var(--cb-grid-line) 1px, transparent 1px)`,
          backgroundSize: "60px 60px",
        }}
      />

      <div className={`relative max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 ${chromeClass(chrome, { marketing: "pt-20 sm:pt-24 md:pt-28", shell: "pt-6 sm:pt-8" })} pb-16`}>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="space-y-6 sm:space-y-8"
        >
          {/* Hero / Identity Card with integrated chess.com ratings */}
          <ProfileHero user={data.user} chessComProfile={data.chessComProfile} replayRatings={data.replayRatings} />

          {/* Theme toggle — own profile only */}
          {isOwnProfile && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1, duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            >
              <ThemeToggle />
            </motion.div>
          )}

          {/* Membership — own profile only */}
          {isOwnProfile && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.12, duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            >
              <MembershipSection />
            </motion.div>
          )}

          {/* Chess.com warning banner for own profile */}
          {isOwnProfile && !data.chessComProfile && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.15, duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
              className="border border-dashed border-cb-border-strong bg-cb-hover p-5 sm:p-6 flex flex-col sm:flex-row items-start sm:items-center gap-4 sm:gap-6"
            >
              <div className="flex items-center gap-4 flex-1">
                <span className="text-cb-text-faint text-3xl flex-shrink-0">♟</span>
                <div>
                  <p
                    style={{ fontFamily: "'Geist', sans-serif" }}
                    className="text-cb-text-secondary text-sm font-medium"
                  >
                    Connect your chess.com account
                  </p>
                  <p
                    style={{ fontFamily: "'Geist', sans-serif" }}
                    className="text-cb-text-muted text-xs mt-0.5"
                  >
                    Display your ratings and stats on your profile
                  </p>
                </div>
              </div>

              {importV3 ? (
                <Link
                  href="/settings/connected"
                  data-testid="profile-connect-chesscom"
                  className={cn(
                    "group relative flex items-center gap-2 px-5 py-2.5",
                    "bg-cb-accent text-cb-accent-fg",
                    "transition-all duration-300 overflow-hidden",
                    "flex-shrink-0"
                  )}
                  style={{ fontFamily: "'Geist', sans-serif" }}
                >
                  <span className="absolute inset-0 bg-cb-bg origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
                  <span className="relative z-10 text-sm font-medium group-hover:text-cb-text transition-colors duration-300">
                    Connect Chess.com
                  </span>
                  <ArrowRight
                    className="w-3.5 h-3.5 relative z-10 group-hover:text-cb-text transition-colors duration-300"
                    strokeWidth={1.5}
                  />
                </Link>
              ) : (
                <button
                  onClick={() => setShowConnectModal(true)}
                  className={cn(
                    "group relative flex items-center gap-2 px-5 py-2.5",
                    "bg-cb-accent text-cb-accent-fg",
                    "transition-all duration-300 overflow-hidden",
                    "flex-shrink-0"
                  )}
                  style={{ fontFamily: "'Geist', sans-serif" }}
                >
                  <span className="absolute inset-0 bg-cb-bg origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
                  <span className="relative z-10 text-sm font-medium group-hover:text-cb-text transition-colors duration-300">
                    Connect
                  </span>
                  <ArrowRight
                    className="w-3.5 h-3.5 relative z-10 group-hover:text-cb-text transition-colors duration-300"
                    strokeWidth={1.5}
                  />
                </button>
              )}
            </motion.div>
          )}

          {/* Stats Overview */}
          <StatsOverview stats={data.stats} />

          {/* Game History */}
          <GameHistory games={data.games} />
        </motion.div>
      </div>

      {/* Connect modal (legacy, `import-v3` off) */}
      {importV3 ? null : (
        <ChessComConnectModal
          isOpen={showConnectModal}
          onClose={() => setShowConnectModal(false)}
          onSuccess={handleConnectSuccess}
        />
      )}
    </div>
  );
};

export { ProfilePage as LegacyProfilePage };
