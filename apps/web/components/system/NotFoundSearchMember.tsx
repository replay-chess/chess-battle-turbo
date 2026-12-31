"use client";

// The 404 search inside a layout with TanStack Query (phase-11 plan §5.2 S16 "in-shell 404"): `qk.search(scope, q)`
// through lib/api/queries/search.ts, 5 min, keepPreviousData. In the member's shell the scope is `member`
// (GET /api/me/search: their own games too); on the public catalogue pages of the (app) group, signed out, `public`.
// Same view and rows as the static page's NotFoundSearchStatic; ⌘K stays the shell's palette.
import { useState } from "react";
import { useSearchResults } from "@/lib/api/queries/search";
import type { SearchScope } from "@/lib/search/fetch-search";
import { NotFoundSearchView, useNotFoundSearchState } from "./NotFoundSearch";

export function NotFoundSearchMember({ scope, signedIn }: { scope: SearchScope; signedIn: boolean }) {
  const [q, setQ] = useState("");
  const search = useSearchResults(scope, q);
  const s = useNotFoundSearchState({ signedIn, server: { q: search.loading ? "" : search.q, results: search.results }, settled: !search.loading, demo: false }, q);
  return <NotFoundSearchView state={{ ...s, setQ }} hotkeys={scope === "member" ? "slash" : "page"} />;
}
