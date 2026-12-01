"use client";

// The screens' offline snapshot writers (phase-11 plan S19, D12; client-data-layer §7.5): what the member saw online,
// saved to IndexedDB `rc-offline` for the /offline page (lib/offline/idb.ts). NEXT_PUBLIC_PWA_V3 builds only; never on
// /dev demos. Each writes again only when what it saves changes.
//   useBankDueSnapshot(page)    the Mistake Bank (P5 BankScreen): due count + up to 4 due positions (iPad thumbnails)
//   useReviewLastSnapshot(dto)  the review page (P3 ReviewScreen): "<opening> vs <opponent>" + the game's date
import type { BankPage } from "@repo/contracts/http/train";
import type { ReviewDTO } from "@repo/contracts/http/review";
import { useEffect } from "react";
import { useCachedMe } from "@/lib/api/queries/cached-me";
import { PWA_V3 } from "@/lib/p11/switches";
import { BANK_THUMBS_MAX, writeSnapshot, type BankDueSnapshot, type ReviewLastSnapshot } from "./idb";

function onDevRoute(): boolean {
  return typeof window !== "undefined" && /^\/dev(\/|$)/.test(window.location.pathname);
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** The snapshot of a bank page (exported for the unit test). */
export function bankDueOf(page: Pick<BankPage, "counts" | "rows">, now: number): BankDueSnapshot {
  const thumbs = page.rows
    .filter((r) => r.isDue)
    .slice(0, BANK_THUMBS_MAX)
    .map((r) => ({ fen: r.fen, orient: r.orient, label: clip(`${r.theme.label}, move ${r.moveNo}`, 80) }));
  return { v: 1, savedAt: now, due: page.counts.due, thumbs };
}

/** The snapshot of a review (exported for the unit test); null without an opponent card. */
export function reviewLastOf(dto: Pick<ReviewDTO, "ref" | "game" | "players" | "you">, now: number): ReviewLastSnapshot | null {
  const opponent = dto.you === "w" ? dto.players.b : dto.players.w;
  if (!opponent?.name) return null;
  const opening = dto.game.opening?.name ?? null;
  const title = opening ? `${clip(opening, 70)} vs ${clip(opponent.name, 60)}` : `vs ${clip(opponent.name, 60)}`;
  return { v: 1, savedAt: now, gameRef: dto.ref, title, playedAt: dto.game.playedAt };
}

/** The viewer's ref from the cache only (lib/api/queries/cached-me.ts): a snapshot writer never asks for the viewer. */
function useViewerRef(): string | null {
  return useCachedMe()?.user.ref ?? null;
}

export function useBankDueSnapshot(page: Pick<BankPage, "counts" | "rows"> | null | undefined): void {
  const ref = useViewerRef();
  // TanStack's structural sharing keeps `page` the same object until its data changes.
  useEffect(() => {
    if (!PWA_V3 || !ref || !page || onDevRoute()) return;
    void writeSnapshot(ref, "bank:due", bankDueOf(page, Date.now()));
  }, [ref, page]);
}

export function useReviewLastSnapshot(dto: Pick<ReviewDTO, "ref" | "game" | "players" | "you"> | null | undefined, demo: boolean): void {
  const ref = useViewerRef();
  useEffect(() => {
    if (!PWA_V3 || demo || !ref || !dto || onDevRoute()) return;
    const snap = reviewLastOf(dto, Date.now());
    if (snap) void writeSnapshot(ref, "review:last", snap);
  }, [ref, dto, demo]);
}
