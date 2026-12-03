// The plan comparison (phase-11 plan S2; board V3Pricing `.cmp`): `<table aria-label="Plan comparison">`, two columns
// (what's included | Coaching), the price column on the right with the CTA in its header, seven rows with `th scope`.
// Rows 48 px (34 px at max-height 760, 30 px at 640), so the page fits 1440×900 at 80–150 % zoom without scrolling.
// The coach row is "About any move, fair use applies" with "fair use" → /help#fair-use (D22), whose answer prints
// COACH_LIMITS; the link's title carries the same numbers.
import Link from "next/link";
import { PLAN_FEATURE_ROWS, fairUseSummary, type PlanFeatureRow } from "@/lib/billing/copy";

/** A row's detail with its link part ("fair use") as a link. */
export function FeatureDetail({ row, short = false }: { row: PlanFeatureRow; short?: boolean }) {
  const text = short ? row.shortDetail : row.detail;
  if (!row.link) return <>{text}</>;
  const at = text.indexOf(row.link.text);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <Link href={row.link.href} title={fairUseSummary()} className="tap-target underline underline-offset-3 decoration-current/40 hover:decoration-current" data-testid="pricing-fair-use">
        {row.link.text}
      </Link>
      {text.slice(at + row.link.text.length)}
    </>
  );
}

const CELL =
  "h-12 border-b border-cb-border-subtle px-[18px] text-left text-[0.9375rem] font-normal [@media(min-height:861px)_and_(max-height:940px)]:h-11 [@media(min-height:761px)_and_(max-height:860px)]:h-[38px] [@media(min-height:641px)_and_(max-height:760px)]:h-[34px] [@media(max-height:640px)]:h-[30px] [@media(max-height:640px)]:text-[0.8125rem]";
const PLAN = "border-x border-x-cb-accent bg-cb-accent/4";

export function FeatureTable({ planHeader }: { planHeader: React.ReactNode }) {
  return (
    <table aria-label="Plan comparison" className="w-full table-fixed border-collapse border border-cb-border bg-cb-surface" data-testid="pricing-table">
      <colgroup>
        <col className="w-[52%]" />
        <col className="w-[48%]" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col" className="border-b border-cb-border px-[18px] py-4 text-left align-top font-normal [@media(max-height:860px)]:py-3">
            <span className="text-overline">What&apos;s included</span>
            {/* Shown at every height: the row is as tall as the price header beside it (price, CTA, terms), so hiding
                the note below 760 px saved nothing and left the cell empty (staging pass 8-9-11 m3). */}
            <p className="m-0 mt-2 text-[0.8125rem] text-cb-text-soft">Prices in USD. Taxes may apply at checkout.</p>
          </th>
          <th scope="col" className={`border-t-2 border-b border-t-cb-accent border-b-cb-border px-[18px] py-4 text-left align-top font-normal [@media(max-height:860px)]:py-3 ${PLAN}`}>
            {planHeader}
          </th>
        </tr>
      </thead>
      <tbody>
        {PLAN_FEATURE_ROWS.map((row, i) => (
          <tr key={row.id} data-feature={row.id}>
            <th scope="row" className={CELL}>
              {row.title}
            </th>
            <td className={`${CELL} ${PLAN} font-medium ${i === PLAN_FEATURE_ROWS.length - 1 ? "border-b-cb-accent" : ""}`}>
              <FeatureDetail row={row} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
