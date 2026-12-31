"use client";

// UpdatePromptRoot (phase-11 plan §4 S23, §8.8, D13; owner WP-E): the "New version available" card, mounted in the
// `(app)` layout of NEXT_PUBLIC_PWA_V3 builds (app/_p11/app-pwa.pwa-on.tsx). lib/pwa/useUpdate.ts detects and applies;
// this asks the overlay store (kind `pwa_update`, §8.6) whether it may show: it waits for the renew sheet and for an
// unanswered cookie choice. While this tab plays a game the card is not drawn at all: the game screen's UpdateChip
// says "installs after this game", and the card comes when the game is over (also on the game route). On the other
// board routes (review, bank drill, puzzles) the card waits on phones and iPad portrait (it would sit over the board),
// and shows on wider screens, where it sits in the navigation column. Marketing pages never mount it.
import { useEffect } from "react";
import { overlays, useOverlayPresentation, useOverlayStore } from "@/lib/overlays/store";
import { useUpdate } from "@/lib/pwa/useUpdate";
import { UpdateCard } from "./UpdateCard";

export function UpdatePromptRoot() {
  const { state, refresh, later, reopen } = useUpdate();
  const presentation = useOverlayPresentation("pwa_update");
  const compact = useOverlayStore((s) => s.context.compact);
  const pathname = useOverlayStore((s) => s.context.pathname);
  const wanted = state.phase !== "idle";

  useEffect(() => {
    if (!wanted) return;
    overlays.request("pwa_update", { phase: state.phase });
    return () => overlays.release("pwa_update");
  }, [wanted, state.phase]);

  if (state.phase === "idle" || state.phase === "in_game") return null;
  if (presentation === "deferred" || presentation === "idle") return null;
  // A board route (presentation "chip"): the game route shows the card once its game is over; elsewhere only where
  // the card sits beside the board, not over it.
  if (presentation === "chip" && compact && !/^\/game(\/|$)/.test(pathname)) return null;
  return <UpdateCard state={state.phase} onRefresh={refresh} onLater={later} onReopen={reopen} />;
}
