// One dashboard tile (phase-12 plan §4.10; board V4Admin `.kp`): label, the number (mono, grouped), the sub line.
const nf = new Intl.NumberFormat("en-GB");

export function MetricTile({ label, value, sub, testId }: { label: string; value: number; sub: string; testId?: string }) {
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col gap-0.5 border border-cb-border bg-cb-surface px-4 py-3.5 vh700:py-2.5">
      <span className="text-overline">{label}</span>
      <b className="font-mono text-[1.75rem] leading-[1.1] font-medium tabular-nums vh700:text-[1.5rem]" data-value={value}>
        {nf.format(value)}
      </b>
      <span className="truncate text-ui text-cb-text-secondary">{sub}</span>
    </div>
  );
}

export function formatCount(n: number): string {
  return nf.format(n);
}
