"use client";

// fix-r6 (run 8 "Rated play"): past the rematch window, or once the opponent left the game, the result card's Rematch
// becomes "New Challenge with <name>": a new friend challenge with the same clock, start and rated choice and the
// colours swapped (CHL-1), then the share page with the link to send. Loaded on demand by the card and the
// already-ended zone (the challenge client stays out of the game page's first load).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { conflictGameRef, useCreateChallenge } from "@/features/play/api/challenges";
import { trackGame } from "@/lib/analytics/game-events";
import { BUTTONS, NEW_CHALLENGE_FAILED } from "../copy";
import { rechallengeOf } from "../rechallenge";
import { useGame } from "./GameContext";
import { usePositionSlug } from "./rechallengeContext";
import { IconReload } from "./icons";

export function NewChallengeButton({ name, testId = "new-challenge" }: { name: string; testId?: string }) {
  const state = useGame((g) => g.state);
  const slug = usePositionSlug();
  const router = useRouter();
  const create = useCreateChallenge({ navigate: true });
  const target = rechallengeOf(state, slug);
  if (!target) return null;
  const label = BUTTONS.newChallengeWith(name);
  if (target.kind === "hub") {
    return (
      <Link className="g-act" href={target.href} style={{ minWidth: 0, whiteSpace: "normal" }} onClick={() => trackGame("game_over_cta", { cta: "new_challenge" })} data-testid={testId}>
        <IconReload size={14} />
        {label}
      </Link>
    );
  }
  return (
    <>
      <button
        type="button"
        className="g-act"
        disabled={create.isPending}
        aria-busy={create.isPending || undefined}
        style={{ minWidth: 0, whiteSpace: "normal" }}
        onClick={() => {
          trackGame("game_over_cta", { cta: "new_challenge" });
          create.mutate(target.body, {
            onError: (err) => {
              const ref = conflictGameRef(err);
              if (ref) router.push(`/game/${ref}`);
            },
          });
        }}
        data-testid={testId}
      >
        <IconReload size={14} />
        {create.isPending ? BUTTONS.creatingChallenge : label}
      </button>
      {create.isError ? (
        <span className="g-soft" role="alert" style={{ fontSize: "0.8125rem", flexBasis: "100%" }} data-testid={`${testId}-error`}>
          {NEW_CHALLENGE_FAILED}
        </span>
      ) : null}
    </>
  );
}
