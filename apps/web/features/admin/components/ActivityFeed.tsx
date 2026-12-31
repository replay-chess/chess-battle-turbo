"use client";
// Recent activity (phase-12 plan §4.10, §5.7; board V4Admin): rows `56px 100px minmax(0,1fr)` (time, kind, message),
// the first page server-rendered, the next pages through ADM-2 when the sentinel at the end scrolls into view (infinite
// scroll inside the panel; the page itself never scrolls). Rows with an `href` link to the entity.
import Link from "next/link";
import { useEffect, useRef } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ActivityRow } from "@repo/contracts/http/admin";
import { Tag } from "@/components/ui/tag";
import { Spinner } from "@/components/ui/spinner";
import { qk } from "@/lib/api/keys";
import { adminFetch } from "../admin-api";

export const KIND_LABEL: Record<ActivityRow["kind"], string> = {
  tournament: "Tournament",
  billing: "Billing",
  positions: "Positions",
  users: "Users",
  legends: "Legends",
  system: "System",
  moderation: "Moderation",
};

export function activityTime(at: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(at));
}

type Page = { items: ActivityRow[]; nextCursor: string | null };

export function ActivityFeed({ initial, timeZone, demo = false }: { initial: Page; timeZone?: string; demo?: boolean }) {
  const feed = useInfiniteQuery({
    queryKey: qk.admin.activity({}),
    queryFn: async ({ pageParam, signal }): Promise<Page> => {
      const res = await adminFetch<ActivityRow[]>("/api/admin/activity", { query: { cursor: pageParam ?? undefined, limit: 50 }, signal });
      return { items: res.data, nextCursor: res.meta?.nextCursor ?? null };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    initialData: { pages: [initial], pageParams: [null] },
    staleTime: 30_000,
    enabled: !demo,
  });
  const sentinel = useRef<HTMLDivElement | null>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage || demo) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, demo]);

  const rows = feed.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section aria-labelledby="admin-activity" className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border border-cb-border bg-cb-surface">
      <h2 id="admin-activity" className="m-0 border-b border-cb-border px-4 py-3 text-overline">
        Recent activity
      </h2>
      <div className="min-h-0 overflow-y-auto" data-testid="admin-activity">
        {rows.length === 0 ? (
          <p className="m-0 px-4 py-6 text-cb-text-secondary">Nothing has happened yet. Admin edits, sign-ups and payments appear here.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {rows.map((r, i) => (
              <li
                key={`${r.at}-${i}`}
                data-testid="activity-row"
                className="grid min-h-[52px] grid-cols-[56px_100px_minmax(0,1fr)] items-center gap-3 border-b border-cb-border-subtle px-4 vh700:min-h-12"
              >
                <time dateTime={r.at} className="font-mono text-ui tabular-nums text-cb-text-secondary">
                  {activityTime(r.at, timeZone)}
                </time>
                <Tag size="md" className="justify-self-start">
                  {KIND_LABEL[r.kind]}
                </Tag>
                {r.href ? (
                  // The whole cell is the link, ≥ 44 px tall (verify-2 UI finding 7: the text-only link was 24 px).
                  <Link href={r.href} className="flex min-h-11 min-w-0 items-center text-cb-text">
                    <span className="min-w-0 truncate">{r.message}</span>
                  </Link>
                ) : (
                  <span className="min-w-0 truncate">{r.message}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        <div ref={sentinel} aria-hidden className="h-px" />
        {isFetchingNextPage ? (
          <div className="flex justify-center py-3">
            <Spinner />
          </div>
        ) : null}
      </div>
    </section>
  );
}
