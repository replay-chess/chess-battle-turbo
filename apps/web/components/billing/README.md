# components/billing

Billing UI shared across screens. The pricing and checkout pages live under `app/pricing` and `app/checkout`; the
components here are the pieces other screens embed.

| Component | Owner | Used by |
|---|---|---|
| `ActivationCard` | P4 | checkout and onboarding activation (`/checkout/activating`, the onboarding activating step) |
| `PlanSummaryAside` | P4 | checkout activation |
| `TrialTermsLine` | P4 | onboarding plan step |
| `RenewSheet` | P7 | the coach (P7); planned for the play hub mid-session (P9) and P11 |

## RenewSheet: public API

`RenewSheet` is the in-place answer to a `402 subscription_required` on a screen that should stay usable: a non-modal
`section` that replaces the host's footer, so the content above (the coach's board, for example) stays visible.
Plan: `docs/plan/phase-07-ai-coach.md` §4.6; board: `V3CoachPaywall` (`sheet`).

**The props below are a public API used by other phases. Change them only additively** (new optional props; never
rename, remove, or change the meaning of one). P9 and P11 depend on them.

```tsx
import { NOT_NOW_SUBLABEL, RenewSheet, RenewSheetIcons } from "@/components/billing/RenewSheet";

<RenewSheet
  reason={err.reason}                      // "trial_used" | "expired" | "payment_failed" | "trial_available"
  redirectUrl={`/review/${ref}/coach?ply=${ply}`}
  secondary={[
    { label: "Show the engine’s best line", sublabel: "Engine only, no explanation", icon: RenewSheetIcons.engineLine,
      onSelect: showEngineLine, testId: "renew-engine-line" },
    { label: "Not now", sublabel: NOT_NOW_SUBLABEL, icon: RenewSheetIcons.later, onSelect: close, testId: "renew-not-now" },
  ]}
  onPrimary={() => trackCoach("coach_paywall_renew_clicked", { reason })}
/>
```

| Prop | Type | Default | Notes |
|---|---|---|---|
| `reason` | `SubscriptionReason` (`@repo/contracts/http/codes`) | required | From the 402 body's `details.reason` (`ApiError.reason`). Picks the copy and the target. |
| `redirectUrl` | `string` | required | Where the paywall page returns to after checkout. Same-site paths only: `paywallUrlFor()` drops anything else. |
| `secondary` | `{ label, sublabel?, onSelect, icon?, testId?, dismiss? }[]` | `[]` | Rows under the primary action, in order. `icon` is decorative (18 px, `aria-hidden`). `dismiss` (`"not_now"`, `"close"`, `"esc"`, `"scrim"`) marks a row that closes the sheet: with `from` set it sends `renew_sheet_dismissed`. |
| `priceLabel` | `string` | `DEFAULT_RENEW_PRICE_LABEL` (`"$5 / month"`, from `BILLING_PLANS.monthly` in `lib/billing/plans.ts`; yearly is `"$50 / year"`, lifetime `$200` once) | Pass the member's own plan when known (P10 membership data). |
| `onPrimary` | `() => void` | — | Runs before the primary link navigates (telemetry). |
| `from` | `"play" \| "coach" \| "api_402" \| "dev"` | — | The screen that opened the sheet. With it the sheet sends `renew_sheet_opened {from, payment_first}` once, and on the primary action `renew_cta_clicked {plan: "monthly"}` (or `renew_option_clicked {option: "update_payment"}` for a failed payment). Absent: no event. |
| `autoFocus` | `boolean` | `true` | Moves focus to the heading when the sheet appears. |
| `grab` | `boolean` | `true` | The decorative grab handle the boards draw. |
| `className` | `string` | — | Layout of the host (padding, width). |

**Copy and targets** (`renewSheetCopy(reason, priceLabel)`, `renewHref(reason, redirectUrl)`):

| `reason` | Heading | Primary | Target |
|---|---|---|---|
| `trial_used` | Your membership has ended | Renew membership · {price} | `paywallUrlFor("trial_used", redirectUrl)` → `/pricing?reason=ended&redirect_url=…` |
| `expired` | Your membership has ended | Renew membership · {price} | `/pricing?reason=ended&redirect_url=…` |
| `payment_failed` | Your last payment didn’t go through | Update payment method | `GET /api/customer-portal` (P10 replaces it with `POST /api/billing/portal`) |
| `trial_available` | Start your free trial | Start 7-day free trial | `/pricing?reason=required&redirect_url=…` |

**"Not now" sublabel:** `NOT_NOW_SUBLABEL` ("Your games and reviews are saved") under the B26 default (hard
redirect). If the owner approves read-only access for lapsed members (open decision D1), hosts pass
`NOT_NOW_SUBLABEL_READ_ONLY` ("Past reviews stay readable"), which is what the boards show.

**Accessibility:** `section aria-labelledby` (never a dialog: nothing behind it is inert); the heading takes focus
(`tabIndex=-1`); the grab handle and icons are `aria-hidden`; rows are `button type="button"` at least 52 px tall, the
primary action 48 px.

**Test ids:** `renew-sheet` (with `data-reason`), `renew-primary`; secondary rows carry the `testId` you pass (the coach
uses `renew-engine-line` and `renew-not-now`).
