// The /offline page's two lists (phase-11 plan S19; boards V3Offline, V3iPhoneOffline, V3iPadPOffline): "Available
// offline" (links into pages this device can open without a connection, from the member's IndexedDB snapshots; a
// row whose data is missing is not rendered, D12) and "Needs a connection" (disabled rows: not links, not focusable,
// the reason through aria-describedby). Presentational: OfflineView reads the snapshots; the dev route passes states.
import { BookOpen, Bot, ChevronRight, Crosshair, MessageCircle, RotateCcw, Swords, Users } from "lucide-react";
import { StaticBoard } from "@/components/board/StaticBoard";
import type { BankThumb } from "@/lib/offline/idb";
import { NEEDS_CONNECTION } from "@/lib/offline/useOnline";
import { cn } from "@/lib/utils";

export type OfflineItemKind = "bank" | "bot" | "lessons" | "review";

export type OfflineRowsData = {
  /** Mistake Bank: "6 due · saved this morning". */
  bank: { due: number; saved: string; thumbs: BankThumb[] } | null;
  /** Play vs bot: the engine loaded on this device and a bot game can be played offline (Q15). */
  bot: boolean;
  /** Legend Lessons: lessons downloaded on this device (none in P11: D12, no download control). */
  lessons: number;
  /** Last review: "Two Knights vs tal_fan_77 · Today". */
  review: { title: string; day: string; href: string } | null;
};

export const OFFLINE_COPY = {
  title: "You’re Offline",
  lead: "This page isn’t saved on this device. These still work without a connection:",
  /** No row is available offline (nothing saved yet, or signed out): the promise of a list goes (verify-2 UI m2). */
  leadNoRows: "This page isn’t saved on this device.",
  available: "Available offline",
  needs: "Needs a connection",
  bank: "Mistake Bank",
  bot: "Play vs bot",
  botSub: "The engine runs on this device",
  lessons: "Legend Lessons",
  review: "Last review",
  saved: "Saved on this device · ready to review",
  bankCard: "Mistake Bank · due today",
  offline: ["Find an opponent", "Challenge a friend", "Ask the coach"] as const,
} as const;

const ROW =
  "flex min-h-12 items-center gap-3 border-b border-cb-border bg-cb-surface px-3.5 py-1.5 text-[0.9375rem] text-cb-text last:border-b-0";

export function OfflineLinkRow({
  href,
  icon,
  title,
  sub,
  testId,
  onOpen,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  sub: string;
  testId: string;
  onOpen?: () => void;
}) {
  return (
    <a href={href} onClick={onOpen} data-testid={testId} className={cn(ROW, "hover:bg-cb-surface-elevated focus-visible:-outline-offset-2")}>
      <span aria-hidden="true" className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-cb-surface-elevated [&_svg]:size-4">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col leading-[1.3]">
        <span>{title}</span>
        <span className="truncate text-[0.8125rem] text-cb-text-secondary">{sub}</span>
      </span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-cb-text-secondary" />
    </a>
  );
}

function DisabledRow({ icon, title, reasonId }: { icon: React.ReactNode; title: string; reasonId: string }) {
  return (
    <div role="listitem" aria-disabled="true" aria-describedby={reasonId} className={cn(ROW, "bg-cb-surface-elevated text-cb-text-secondary")}>
      <span aria-hidden="true" className="inline-flex size-8 shrink-0 items-center justify-center [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1">{title}</span>
      <span aria-hidden="true" className="font-mono text-[0.6875rem] tracking-[0.12em] text-cb-text-secondary uppercase">
        {NEEDS_CONNECTION}
      </span>
    </div>
  );
}

/** True when at least one "Available offline" row has data. */
export function hasOfflineRows(d: OfflineRowsData): boolean {
  return Boolean(d.bank) || d.bot || d.lessons > 0 || Boolean(d.review);
}

export function OfflineAvailableList({ data, onOpen }: { data: OfflineRowsData; onOpen?: (kind: OfflineItemKind) => void }) {
  if (!hasOfflineRows(data)) return null;
  return (
    <div role="list" aria-label={OFFLINE_COPY.available} data-testid="offline-available" className="flex flex-col border border-cb-border bg-cb-surface">
      {data.bank ? (
        <div role="listitem">
          <OfflineLinkRow
            href="/train/bank"
            icon={<Crosshair />}
            title={OFFLINE_COPY.bank}
            sub={`${data.bank.due} due · ${data.bank.saved}`}
            testId="offline-row-bank"
            onOpen={() => onOpen?.("bank")}
          />
        </div>
      ) : null}
      {data.bot ? (
        <div role="listitem">
          <OfflineLinkRow
            href="/play?tab=bot"
            icon={<Bot />}
            title={OFFLINE_COPY.bot}
            sub={OFFLINE_COPY.botSub}
            testId="offline-row-bot"
            onOpen={() => onOpen?.("bot")}
          />
        </div>
      ) : null}
      {data.lessons > 0 ? (
        <div role="listitem">
          <OfflineLinkRow
            href="/legends"
            icon={<BookOpen />}
            title={OFFLINE_COPY.lessons}
            sub={`${data.lessons} ${data.lessons === 1 ? "lesson" : "lessons"} downloaded`}
            testId="offline-row-lessons"
            onOpen={() => onOpen?.("lessons")}
          />
        </div>
      ) : null}
      {data.review ? (
        <div role="listitem">
          <OfflineLinkRow
            href={data.review.href}
            icon={<RotateCcw />}
            title={OFFLINE_COPY.review}
            sub={data.review.day ? `${data.review.title} · ${data.review.day}` : data.review.title}
            testId="offline-row-review"
            onOpen={() => onOpen?.("review")}
          />
        </div>
      ) : null}
    </div>
  );
}

/** iPad portrait (and taller screens): the bank's due positions saved on this device. */
export function OfflineBankThumbs({ bank, onOpen, className }: { bank: OfflineRowsData["bank"]; onOpen?: () => void; className?: string }) {
  if (!bank || bank.thumbs.length === 0) return null;
  const savedCap = bank.saved.replace(/^saved/, "Saved");
  return (
    <section aria-labelledby="offline-bank-thumbs" data-testid="offline-bank-thumbs" className={cn("flex w-full flex-col gap-2.5 text-left", className)}>
      <h2 id="offline-bank-thumbs" className="m-0 font-mono text-[0.6875rem] font-medium tracking-[0.12em] text-cb-text-secondary uppercase">
        {OFFLINE_COPY.saved}
      </h2>
      <a href="/train/bank" onClick={onOpen} className="flex flex-col gap-2.5 border border-cb-border bg-cb-surface p-3.5 text-cb-text hover:bg-cb-surface-elevated focus-visible:-outline-offset-2">
        <span className="flex items-baseline justify-between gap-2">
          <span className="font-medium">{OFFLINE_COPY.bankCard}</span>
          <span className="text-[0.8125rem] text-cb-text-secondary">{savedCap}</span>
        </span>
        <span className="grid grid-cols-4 gap-2.5">
          {bank.thumbs.map((t, i) => (
            <StaticBoard key={`${t.fen}-${i}`} fen={t.fen} orientation={t.orient} label={t.label} variant="article" className="w-full" />
          ))}
        </span>
      </a>
    </section>
  );
}

export function OfflineNeedsList({ className }: { className?: string }) {
  const icons = [<Swords key="o" />, <Users key="c" />, <MessageCircle key="a" />];
  return (
    <div role="list" aria-label={OFFLINE_COPY.needs} data-testid="offline-needs" className={cn("flex flex-col border border-cb-border bg-cb-surface", className)}>
      <span id="offline-needs-reason" className="sr-only">
        {NEEDS_CONNECTION}
      </span>
      {OFFLINE_COPY.offline.map((title, i) => (
        <DisabledRow key={title} icon={icons[i]} title={title} reasonId="offline-needs-reason" />
      ))}
    </div>
  );
}
