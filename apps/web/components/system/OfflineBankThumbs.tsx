// The /offline page's saved Mistake Bank positions (iPad portrait and taller; phase-11 plan S19), apart from
// OfflineRows.tsx so the pages that only use a link row (/maintenance, PlayVsBotOfflineRow) do not load StaticBoard:
// webpack keeps every module a file imports, so the board came with OfflineRows into /maintenance's first load
// (~4.5 kB gzip; ci-resume, bundle budgets).
import { StaticBoard } from "@/components/board/StaticBoard";
import { cn } from "@/lib/utils";
import { OFFLINE_COPY, type OfflineRowsData } from "./OfflineRows";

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
