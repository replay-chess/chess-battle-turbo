"use client";

// The ⋯ menu (§4.4 "menu ⋯"): Show Solution · Skip for Today · End Session · Report a Problem, and for a bank item
// See It in Your Game (FIX-2: the one entry to the game on a short phone, where the label bar under the board gives
// way to the board). Radix `role="menu"`, Esc closes and returns focus to the trigger.
//
// P7 (phase-07 plan §4.7, D13): "Analyse with the Coach" for a bank item, with the `coach` flag for a member. It opens
// the game thread at the mistake's most recent occurrence (`/review/<lastGameRef>/coach?ply=<lastPly>&explain=1
// &from=bank`). Before a solve it asks first ("This shows the answer. Continue?") and Continue counts as the solution
// shown (the runner's own Show Solution, so the outbox records it); the session's progress stays in the outbox, and
// Back returns to the session.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { MoreHorizontal } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent } from "@/components/ui/dialog";
import { Menu, MenuContent, MenuItem, MenuLinkItem, MenuTrigger } from "@/components/ui/menu";
import { trackTrain } from "@/lib/analytics/train-events";
import { useCoachEntry } from "@/lib/api/queries/coach";
import { coachGamePath } from "@/lib/coach/links";
import { useRunnerContext } from "./context";
import { useCurrent } from "./useCurrent";

export const COACH_MENU_COPY = {
  item: "Analyse with the Coach",
  title: "Analyse with the Coach?",
  body: "This shows the answer. Continue?",
  cancel: "Cancel",
  confirm: "Continue",
} as const;

/** The coach link of the item on the board (bank items with their game), or null. */
function useCoachItem(): { href: string; solved: boolean } | null {
  const entry = useCoachEntry();
  const { demo } = useRunnerContext();
  const cur = useCurrent();
  const ctx = cur?.item.context;
  if (!entry || demo || !cur || !ctx) return null;
  const solved = cur.view.graded || cur.view.status === "Here is the solution";
  return { href: coachGamePath(ctx.gameRef, { ply: ctx.gamePly, explain: true, from: "bank" }), solved };
}

export function TrainerMenu({
  open,
  onOpenChange,
  canShowSolution,
  onSolution,
  onSkip,
  onEnd,
  onReport,
  seeInGameHref = null,
  label,
  testId = "trainer-menu",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canShowSolution: boolean;
  onSolution: () => void;
  onSkip: () => void;
  onEnd: () => void;
  onReport: () => void;
  /** The item's game in the review (bank items), else null. */
  seeInGameHref?: string | null;
  label: string;
  testId?: string;
}) {
  const coach = useCoachItem();
  const { actions } = useRunnerContext();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Menu open={open} onOpenChange={onOpenChange} modal={false}>
        <MenuTrigger asChild>
          <button type="button" className="tr-ib" aria-label={label} data-testid={testId}>
            <MoreHorizontal aria-hidden="true" size={18} />
          </button>
        </MenuTrigger>
        <MenuContent side="top" minWidth={220} aria-label="Puzzle options">
          <MenuItem disabled={!canShowSolution} onSelect={onSolution} shortcut="S">
            Show Solution
          </MenuItem>
          <MenuItem onSelect={onSkip}>Skip for Today</MenuItem>
          <MenuItem onSelect={onEnd}>End Session</MenuItem>
          <MenuItem onSelect={onReport}>Report a Problem</MenuItem>
          {seeInGameHref ? (
            <MenuLinkItem href={seeInGameHref} onSelect={() => trackTrain("bank_see_in_game_clicked", {})} data-testid={`${testId}-see-in-game`}>
              See It in Your Game
            </MenuLinkItem>
          ) : null}
          {coach ? (
            <MenuItem
              onSelect={() => (coach.solved ? router.push(coach.href) : setConfirming(true))}
              data-testid={`${testId}-coach`}
            >
              {COACH_MENU_COPY.item}
            </MenuItem>
          ) : null}
        </MenuContent>
      </Menu>
      {coach ? (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent title={COACH_MENU_COPY.title} description={COACH_MENU_COPY.body} data-testid={`${testId}-coach-confirm`}>
            <AlertDialogCancel>{COACH_MENU_COPY.cancel}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                actions.showSolution();
                router.push(coach.href);
              }}
              data-testid={`${testId}-coach-continue`}
            >
              {COACH_MENU_COPY.confirm}
            </AlertDialogAction>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  );
}
