// What the server answers for somebody without games: a fresh account, before the first game, import or puzzle.
import type { BankPage, TrainToday } from "@repo/contracts/http/train";
import type { WeaknessPayload } from "@repo/contracts/http/weakness";
import type { MilestonesData, PlayerPublic, RatingHistory } from "@repo/contracts/http/players";
import type { OnboardingView } from "@repo/contracts/http/onboarding";
import type { PlayHubData } from "@repo/contracts/http/play-hub";
import { buildRatingHistory } from "../../../apps/web/lib/profile/rating-history";
import { bankPage, LESSON, today, weakness } from "./training";
import * as A from "./account";
import { hub } from "./catalog";
import type { Pool } from "./library";
import { NOW, NOW_ISO } from "./util";

const NO_DAYS = [false, false, false, false, false, false, false];

export const emptyBank = (linked: boolean): BankPage => bankPage([], { emptyCtas: { lastGame: null, hasLinkedAccount: linked } });

export function emptyToday(): TrainToday {
  const t = today([], { basis: "new" });
  return {
    ...t,
    streak: { current: 0, best: 0, week: NO_DAYS, aria: "No training this week yet" },
    allTraining: { bank: { due: 0, total: 0 }, puzzles: { themes: [] } },
    mastery: [],
    puzzleRating: { value: 1100, provisional: true },
    lessons: [{ legendSlug: "paul-morphy", legendShort: "Morphy", done: 0, total: 3, nextSlug: LESSON.slug }],
    openingLines: { due: 0, total: 0, nextDueLabel: null },
  };
}

export const emptyWeakness = (): WeaknessPayload => ({ ...weakness([]), computedAt: null, snapshotKey: null, version: 0, seenVersion: 0, rating: null });

export const emptyHistory = (pool: Pool): RatingHistory => buildRatingHistory({ pool, rows: [], now: NOW, carryOver: null });

export function emptyMilestones(): MilestonesData {
  const m = A.milestones();
  const start = (kind: string, title: string, target: number) => ({ kind, key: "", title, detail: null, fen: null, href: null, progress: 0, target, achievedAt: null });
  return { achieved: [], next: [start("FIRST_REVIEW", "First review", 1), start("REVIEWS_10", "10 reviewed games", 10), start("STREAK_7", "7-day training streak", 7)].slice(0, Math.max(3, m.next.length)) as MilestonesData["next"] };
}

export function emptyProfile(linked: boolean): PlayerPublic {
  const p = A.ownProfile();
  return {
    ...p,
    player: { ...p.player, bio: null, joinedAt: NOW_ISO, headline: null, ratings: {}, gamesTotal: 0, gamesImported: 0, linked: linked ? p.player.linked : [] },
    overview: { defaultPool: "rapid", ratingHistory: null, recentGames: [], strengths: null, strengthsProgress: { analysed: 0, needed: 20 }, milestones: [] },
    states: { newUser: true, notLinked: !linked },
  };
}

const UNKNOWN = { rating: 1200, games: 0, known: false };
export const emptyHub = (): PlayHubData => hub({ ratings: { BULLET: UNKNOWN, BLITZ: UNKNOWN, RAPID: UNKNOWN } });

export const FRESH_ONBOARDING: OnboardingView = { step: "welcome", done: false, ratingBand: null, ratingBandSource: null, initialRating: null, goals: [], dailyMinutes: null, onboardedAt: null };
