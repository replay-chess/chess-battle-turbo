// The tournament 404 (phase-12 plan §4.5 "snapshot 404 → not-found.tsx", copy "This tournament doesn't exist"). V3Error404
// has no tournament variant, so this is its `missing_game` composition with the tournament's copy and actions: the
// fallen king, the mono path line, the serif title, one sentence, [Browse Tournaments] and the help link. Lock mode
// (ErrorLayout), server-safe.
import Link from "next/link";
import { MKT_BTN_PRIMARY, MKT_BTN_SECONDARY, MKT_BTN_TEXT } from "@/components/marketing/styles";
import { ERROR_ACTIONS, ERROR_H1, ERROR_P, ErrorLayout } from "@/components/system/ErrorLayout";
import { FALLEN_KING_404_LABEL, FallenKing } from "@/components/system/FallenKing";

export const TOURNAMENT_NOT_FOUND = {
  eyebrow: "Tournament · 404",
  h1: "Tournament Not Found",
  // fix-r17 F3: also what an invite-only arena looks like without its invite link (indistinguishable from a missing one).
  body: "This tournament doesn't exist, was cancelled, or is invite-only. If you were invited, open the invite link you were sent.",
  browse: "Browse Tournaments",
  play: "Play a Game",
  help: "Help center",
} as const;

export function TournamentNotFound() {
  const C = TOURNAMENT_NOT_FOUND;
  return (
    <ErrorLayout width="wide" data-testid="tournament-not-found">
      <FallenKing label={FALLEN_KING_404_LABEL} />
      <p className="m-0 font-mono text-label uppercase tracking-label text-cb-text-muted">{C.eyebrow}</p>
      <h1 className={ERROR_H1}>{C.h1}</h1>
      <p className={`${ERROR_P} max-w-[460px]`}>{C.body}</p>
      <div className={ERROR_ACTIONS}>
        <Link href="/tournaments" prefetch={false} className={MKT_BTN_PRIMARY} data-testid="tournament-not-found-browse">
          {C.browse}
        </Link>
        <Link href="/play" prefetch={false} className={MKT_BTN_SECONDARY}>
          {C.play}
        </Link>
        <Link href="/help" prefetch={false} className={MKT_BTN_TEXT}>
          {C.help}
        </Link>
      </div>
    </ErrorLayout>
  );
}
