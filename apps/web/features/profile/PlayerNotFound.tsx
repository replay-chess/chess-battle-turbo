"use client";

// "No player called martin_kk" (phase-10 plan §4.2 `not_found`; DR/V4ProfileOther state not_found): eyebrow, heading,
// the hint, a search Input pre-filled with the missing handle and up to 5 suggestion rows (initials, name, rating) from
// PLY-8 `GET /api/me/players/search` for a signed-in viewer (users who blocked them left out) or PLY-6 for a guest.
// Rendered by `/u/[username]/not-found.tsx` and `/p/[username]` (HTTP 404). The handle comes from the URL (a
// not-found page gets no params): `/@x`, `/u/x` or `/p/x`.
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Avatar } from "@/components/ui/avatar";
import { Input } from "@/components/ui/field";
import { COPY } from "./copy";
import { playerSearchQuery } from "./data";
import { missingHandleOf, suggestionQuery } from "./model";
import { trackProfile } from "./telemetry";

export function PlayerNotFound({ scope, handle }: { scope: "public" | "member"; handle?: string }) {
  const fromPath = missingHandleOf(usePathname());
  const missing = handle ?? fromPath;
  const [q, setQ] = useState(suggestionQuery(missing));
  const search = useQuery(playerSearchQuery(q.trim(), scope));
  const items = search.data ?? [];
  // §10.1 `player_search_used {results}`: once per answer to a query the viewer typed (not the pre-filled handle).
  const typed = q.trim() !== suggestionQuery(missing).trim();
  const answered = search.data;
  useEffect(() => {
    if (typed && answered) trackProfile("player_search_used", { results: Math.min(answered.length, 8) });
  }, [typed, answered]);
  // Fills the shell's main area (verify-1 UI 9: a short body left the consent slot mid-screen); scrolls inside it.
  return (
    // A one-viewport page too (data-rc-lock: verify-2 UI N1, the document scrolled by the cookie bar's height): the
    // results scroll inside; `flex-1` fills a flex shell (P11's marketing layout), `h-full` a grid row.
    <div className="h-full min-h-0 flex-1 overflow-y-auto" data-rc-lock="">
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-4 px-4 py-8" data-testid="profile-not-found">
        <p className="text-label text-cb-text-soft uppercase">{COPY.eyebrowOther}</p>
        <h1 className="font-serif text-heading text-cb-text">{COPY.notFoundTitle(missing || "that name")}</h1>
        <p className="text-body text-cb-text-soft">{COPY.notFoundBody}</p>
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label={COPY.searchPlayers} data-testid="profile-not-found-search" />
        <ul className="flex flex-col" data-testid="profile-suggestions">
          {items.slice(0, 5).map((p) => (
            <li key={p.username}>
              <Link
                href={`/@${p.username}`}
                className="flex min-h-11 items-center gap-3 border-b border-cb-border py-2 text-body text-cb-text hover:bg-cb-fill"
                data-testid="profile-suggestion"
              >
                <Avatar name={p.displayName} src={p.avatarUrl} size={32} seed={p.username} />
                <span className="min-w-0 flex-1 truncate">
                  {p.displayName}
                  {p.displayName !== p.username ? <span className="ml-2 text-ui text-cb-text-soft">@{p.username}</span> : null}
                </span>
                <span className="text-ui text-cb-text-soft">{p.headline ? p.headline.rating : ""}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
