// fix-r16 item 1: what a viewer who may not see an invite-only arena gets (features/tournaments/access.ts): one neutral
// sentence, no name, no time, no positions, no players. The same composition as the tournament 404, server-safe.
import Link from "next/link";
import { MKT_BTN_PRIMARY, MKT_BTN_TEXT } from "@/components/marketing/styles";
import { ERROR_ACTIONS, ERROR_H1, ERROR_P, ErrorLayout } from "@/components/system/ErrorLayout";

export const TOURNAMENT_INVITE_ONLY = {
  eyebrow: "Tournament",
  h1: "This Arena Is Invite-Only",
  body: "Open the invite link you were sent to see the lobby and join. If you don't have one, ask the organiser.",
  browse: "Browse Tournaments",
  help: "Help center",
} as const;

export function TournamentInviteOnly() {
  const C = TOURNAMENT_INVITE_ONLY;
  return (
    <ErrorLayout width="wide" data-testid="tournament-invite-only">
      <p className="m-0 font-mono text-label uppercase tracking-label text-cb-text-muted">{C.eyebrow}</p>
      <h1 className={ERROR_H1}>{C.h1}</h1>
      <p className={`${ERROR_P} max-w-[460px]`}>{C.body}</p>
      <div className={ERROR_ACTIONS}>
        <Link href="/tournaments" prefetch={false} className={MKT_BTN_PRIMARY}>
          {C.browse}
        </Link>
        <Link href="/help" prefetch={false} className={MKT_BTN_TEXT}>
          {C.help}
        </Link>
      </div>
    </ErrorLayout>
  );
}
