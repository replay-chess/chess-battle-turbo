"use client";

// The Friend tab's hint for a profile link (phase-09 plan §4.1 R31, coverage C-11; not designed: the kit Field hint
// style): "Send this link to @martin_k. Anyone with the link can accept." The name is the sanitised `opponent` param
// (`/^[a-z0-9_]{3,20}$/` after lower-casing).
//
// P10 (phase-10 plan D18, §4.2 Challenge; P9 handoff): with `account-v3` on, the hint resolves the player by
// `usernameKey` through PLY-7 (may the viewer challenge them?) and PLY-1 (avatar, headline rating) and shows
// "For @{username}" with the avatar and rating. While that is loading, and when the param names no player or one the
// viewer may not challenge (a block either way, never singled out), the hint stays P9's text line. Flag off: P9's line.
import { useQuery } from "@tanstack/react-query";
import { Avatar } from "@/components/ui/avatar";
import { playerPublicQuery, playerViewerQuery } from "@/features/profile/data";
import { useFlag } from "@/lib/flags/client";
import { opponentHintText } from "./hub-copy";

export function OpponentHint({ opponent }: { opponent: string }) {
  const resolve = useFlag("account-v3");
  const viewer = useQuery({ ...playerViewerQuery(opponent, resolve), retry: false });
  const pub = useQuery({ ...playerPublicQuery(opponent), enabled: resolve && viewer.data?.canChallenge === true, retry: false });
  const card = viewer.data?.canChallenge ? pub.data?.player : undefined;
  if (!resolve || !card) {
    return (
      <p className="hub-hint" data-testid="hub-opponent-hint">
        {opponentHintText(opponent)}
      </p>
    );
  }
  return (
    <div className="hub-hint flex items-center gap-3" data-testid="hub-opponent-hint" data-resolved="true">
      <Avatar name={card.displayName} src={card.avatarUrl} size={32} seed={card.ref} />
      <p className="min-w-0">
        <span className="block text-cb-text" data-testid="hub-opponent-for">
          For @{card.username}
          {card.headline ? <span className="ml-2 text-cb-text-soft">{`${card.headline.label} ${card.headline.rating}`}</span> : null}
        </span>
        <span className="block">{opponentHintText(card.username)}</span>
      </p>
    </div>
  );
}
