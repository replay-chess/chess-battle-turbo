"use client";

// fix-r6 (run 8 "Rated play"): past the rematch window, or once the opponent left the game, the result card's Rematch
// becomes "New Challenge with <name>": a new friend challenge with the same clock, start and rated choice and the
// colours swapped (CHL-1), then the share page with the link to send. Loaded on demand by the card and the
// already-ended zone (the challenge client stays out of the game page's first load).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { conflictGameRef, useCreateChallenge } from "@/features/play/api/challenges";
import { trackGame } from "@/lib/analytics/game-events";
import { useFlag } from "@/lib/flags/client";
import { BUTTONS, NEW_CHALLENGE_FAILED } from "../copy";
import { rechallengeOf } from "../rechallenge";
import { useGame } from "./GameContext";
import { useChallengesEnabled, usePositionSlug } from "./rechallengeContext";
import { IconReload } from "./icons";

export function NewChallengeButton({
  name,
  testId = "new-challenge",
  cancelled = false,
  label: labelOverride,
}: {
  name: string;
  testId?: string;
  /** fix-r15: the Cancelled card's New Link (same game again, same colour; rechallengeOf `cancelled`). */
  cancelled?: boolean;
  label?: string;
}) {
  const state = useGame((g) => g.state);
  const slug = usePositionSlug();
  const router = useRouter();
  const create = useCreateChallenge({ navigate: true });
  // fix-r8 (A5): CHL-1 and the hub's Friend tab exist only with play-hub-v3 on (POST /api/challenges is a 404 while it
  // is off, so a create could only fail). With it off, the legacy /play page, where a friend game starts.
  // The game page's server read of the flag; the client flag (the viewer payload in the cache) only where no page said.
  const flagOn = useFlag("play-hub-v3");
  const hubOn = useChallengesEnabled() ?? flagOn;
  const rechallenge = rechallengeOf(state, slug, { cancelled });
  if (!rechallenge) return null;
  const target = hubOn ? rechallenge : ({ kind: "hub", href: "/play" } as const);
  const label = labelOverride ?? BUTTONS.newChallengeWith(name);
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
