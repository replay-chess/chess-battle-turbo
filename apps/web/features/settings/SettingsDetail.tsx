// One Settings section's panel (phase-10 plan §4.5-4.9): the head (‹ Back on phones, the section title, the save
// pill) and the body. With a `preview` (Board, Pieces) the body is the controls column in a ScrollRegion beside (or,
// on iPad portrait and phones, under) the preview, which sits outside the scroll region so it never scrolls away.
import Link from "next/link";
import { ChevronLeft, type LucideIcon } from "lucide-react";
import { ScrollRegion } from "@/components/layout/ScrollRegion";

export function SettingsDetail({
  title,
  icon: Icon,
  pill,
  preview,
  children,
  testId,
}: {
  title: string;
  /** The section's icon before the title (the boards' detail head). */
  icon?: LucideIcon;
  pill?: React.ReactNode;
  preview?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  const headingId = `st-h-${(testId ?? title).replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
  const body = (
    <ScrollRegion label={title} className="st-body">
      {children}
    </ScrollRegion>
  );
  return (
    <section className="st-panel" aria-labelledby={headingId} data-testid={testId}>
      <div className="st-phead">
        <Link href="/settings" className="st-back" aria-label="Back to settings" data-testid="settings-back">
          <ChevronLeft aria-hidden="true" className="size-5" />
        </Link>
        {Icon ? <Icon aria-hidden="true" className="size-5 shrink-0 text-cb-text-soft" /> : null}
        <h2
          id={headingId}
          className="m-0 min-w-0 flex-1 truncate font-serif text-[1.75rem] leading-[1.1] font-normal text-cb-text tabbar:text-[1.375rem]"
        >
          {title}
        </h2>
        {pill}
      </div>
      {preview ? (
        <div className="st-split">
          {body}
          <div className="st-preview">{preview}</div>
        </div>
      ) : (
        body
      )}
    </section>
  );
}

/**
 * A labelled control row with the plan's description line. `inline` (the boards' `.srow`, for Segmented): the label
 * and description on the left, the control on the right; it stacks in a narrow panel. `stacked` (Slider, Select,
 * chips): the control under the label at the column's width.
 */
export function SettingRow({
  label,
  description,
  id,
  layout = "inline",
  aside,
  children,
}: {
  label: string;
  description?: string;
  id: string;
  layout?: "inline" | "stacked";
  /** A value shown at the end of the label line (stacked rows; "60%" beside Master volume). */
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      className="st-row"
      data-layout={layout}
      role="group"
      aria-labelledby={`${id}-l`}
      aria-describedby={description ? `${id}-d` : undefined}
    >
      {aside !== undefined ? (
        <span className="st-row-line">
          <span id={`${id}-l`} className="st-row-label">
            {label}
          </span>
          {aside}
        </span>
      ) : (
        <span id={`${id}-l`} className="st-row-label">
          {label}
        </span>
      )}
      {description ? (
        <span id={`${id}-d`} className="st-row-desc">
          {description}
        </span>
      ) : null}
      {children}
    </div>
  );
}

/** A group with an overline title ("Display", "Moving pieces"). */
export function SettingGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="st-group">
      <p className="m-0 pt-1 pb-1 text-overline">{title}</p>
      {children}
    </div>
  );
}
