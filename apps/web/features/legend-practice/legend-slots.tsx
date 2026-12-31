"use client";

// The legend practice parts of the P2 game screen (phase-08 plan S3/S4, §13.2 WP-6; IC §0.16): what GameScreen /
// BotGameScreen hand to GameView when the snapshot carries `legend` (a `LEGEND_BOT` game; the wire mode stays "BOT").
//
//   legendOf(snapshot)          the LegendBlock, or null for every other game
//   legendResultSlots(...)      GameOverCard's `legendTeaser` (before P3's `legend` block) and `actions` slots
//   legendViewExtras(...)       the panel header, the practice strip, the study card and the in-game actions
//   legendRevealStore           the PLAY-4 reveal (`CompleteResponse.legend`), written by the local controller when
//                               `complete` answers and read by the teaser (no query key: it lives for the page only)
//
// Eager, and kept small: /game/[ref] is held to its first-load budget, so the result card's parts (teaser, actions)
// load as their own chunks, fetched at idle once the screen is up (ResultPreload, so a game that ends offline still
// shows them); the strip, header, study card and in-game actions (Restart + its confirmation, assists) are small.

import dynamic from "next/dynamic";
import { useEffect, useSyncExternalStore } from "react";
import type { LegendBlock, LegendCompleteExtra } from "@repo/contracts/http/games";
import type { GameSnapshot } from "@repo/game-core/snapshot";
import type { GameViewExtras } from "@/features/game/screen/GameView";
import type { ResultSlots } from "@/features/game/screen/GameOverCard";
import { loadBankSlot } from "@/components/train/slots/bank-slot-loader";
import { useFlag } from "@/lib/flags/client";
import { LegendGameHeader, LegendTopBarTitle } from "./LegendGameHeader";
import { LegendPracticeStrip } from "./LegendPracticeStrip";
import { LegendInGameActions } from "./RestartConfirm";
import { StudyCard } from "./StudyCard";
import { legendPlaysAs } from "./plays-as";
import { HiddenPauseNotice } from "./HiddenPauseNotice";

export type LegendSnapshot = GameSnapshot & { legend?: LegendBlock };

/** The legend block of a snapshot, or null (a plain bot game, a live game). */
export function legendOf(snapshot: GameSnapshot): LegendBlock | null {
  return (snapshot as LegendSnapshot).legend ?? null;
}

// ── the reveal (one page, one game at a time) ──

type RevealListener = () => void;
const reveals = new Map<string, LegendCompleteExtra>();
const listeners = new Set<RevealListener>();

export const legendRevealStore = {
  get(ref: string): LegendCompleteExtra | null {
    return reveals.get(ref) ?? null;
  },
  set(ref: string, extra: LegendCompleteExtra): void {
    reveals.set(ref, extra);
    for (const l of listeners) l();
  },
  subscribe(listener: RevealListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** The PLAY-4 reveal of game `ref` once `complete` answered (null before, and on the server). */
export function useLegendReveal(ref: string): LegendCompleteExtra | null {
  return useSyncExternalStore(
    legendRevealStore.subscribe,
    () => legendRevealStore.get(ref),
    () => null,
  );
}

// ── slots ──

const loadTeaser = () => import("./LegendTeaser");
const loadActions = () => import("./LegendResultActions");
const LegendTeaser = dynamic(() => loadTeaser().then((m) => m.LegendTeaser), { ssr: false });
const LegendResultActions = dynamic(() => loadActions().then((m) => m.LegendResultActions), { ssr: false });

/**
 * Fetches the result card's chunks once the game screen is up (idle), so a game that ends offline still shows its
 * card, the "Saved offline" teaser and the actions (S3 `saved_offline`): a chunk requested only at the end would fail
 * without a network. The other slots BotGameScreen gives the card are fetched the same way, under the same flags (the
 * same chunks as their `next/dynamic` stubs): P3's review parts (`review-v3`) and P5's Mistake Bank line (`train`,
 * through the stub's own `bank-slot-loader`: a second `import()` of a module can land in another chunk file). Either
 * chunk failing offline took the whole card down (the game's error page).
 */
function ResultPreload() {
  const reviewV3 = useFlag("review-v3");
  const train = useFlag("train");
  useEffect(() => {
    const run = () => {
      void loadTeaser().catch(() => undefined);
      void loadActions().catch(() => undefined);
      if (reviewV3) void import("@/features/review/game-over/GameOverReview").catch(() => undefined);
      // The stub's own loader, not a second import(): the same chunk group, so the chunk the card asks for is the one
      // already here (a separate import() was another chunk file, fetched only at the end and failing offline).
      if (reviewV3 && train) void loadBankSlot().catch(() => undefined);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 3_000 });
      return () => window.cancelIdleCallback(id);
    }
    const t = window.setTimeout(run, 1_000);
    return () => window.clearTimeout(t);
  }, [reviewV3, train]);
  return null;
}

/** GameOverCard slots for a legend game: P3's/P5's slots kept, the teaser and the legend actions added. */
export function legendResultSlots(legend: LegendBlock, base: ResultSlots | undefined): ResultSlots {
  return {
    ...base,
    legendTeaser: <LegendTeaser legend={legend} />,
    actions: <LegendResultActions legend={legend} />,
  };
}

/** GameView extras for a legend game (panel header, strip, study card, in-game actions). */
export function legendViewExtras(legend: LegendBlock, myColor?: "w" | "b"): GameViewExtras {
  return {
    header: <LegendGameHeader legend={legend} />,
    topbarTitle: <LegendTopBarTitle legend={legend} />,
    panelTop: (
      <>
        <ResultPreload />
        <HiddenPauseNotice />
        <LegendPracticeStrip />
      </>
    ),
    study: <StudyCard legend={legend} />,
    botActions: (variant) => <LegendInGameActions legend={legend} variant={variant} />,
    playsAs: legendPlaysAs(legend, myColor),
  };
}
