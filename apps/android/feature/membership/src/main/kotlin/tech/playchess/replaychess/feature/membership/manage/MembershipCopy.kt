package tech.playchess.replaychess.feature.membership.manage

import tech.playchess.replaychess.core.data.model.Membership
import tech.playchess.replaychess.core.data.model.MembershipManager
import tech.playchess.replaychess.core.data.model.MembershipTrial
import tech.playchess.replaychess.core.data.model.MembershipViewState
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.purchase.StoreProduct
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.feature.membership.Days
import java.time.temporal.ChronoUnit

internal enum class MembershipAction(val title: String) {
    SeePlans("See Plans"),
    Renew("Renew Membership"),
    Cancel("Cancel Membership"),
    CancelTrial("Cancel Trial"),
    KeepTrial("Keep My Trial"),
    Resume("Resume Membership"),
    KeepYearly("Keep Yearly"),
    CancelPause("Cancel Pause"),
    ResumeNow("Resume Now"),
    ManageInStore("Manage Subscription"),
    Support("Get Support"),
}

/**
 * The plan card in words, and the buttons this app may show (docs/native/analysis/02, sections 8.2 and 9.6). A price only
 * appears for a plan of Google Play, and only as the store writes it (rulings R11 and R29).
 *
 * @property problem a failed payment
 * @property biller "Billed by Google Play."
 * @property isMember the list below has what the membership includes; without one it is what there would be
 */
internal data class MembershipCopy(
    val tag: String = "Active",
    val tone: RcTone = RcTone.Good,
    val title: String = "Coaching",
    val line: String? = null,
    val note: String? = null,
    val strip: Strip? = null,
    val problem: String? = null,
    val biller: String? = null,
    val main: MembershipAction? = null,
    val other: MembershipAction? = null,
    val isMember: Boolean = true,
) {
    /** "Day 3 of 7 · first charge 3 Jan" */
    data class Strip(val day: Int, val of: Int, val text: String)

    companion object {
        /** [offers]: this app may sell. [products]: what Google Play sells, for the price of a membership from there. */
        fun of(view: Membership, days: Days, offers: Boolean = false, products: List<StoreProduct> = emptyList()): MembershipCopy {
            val copy = Writer(view, days, products).write(offers)
            return when {
                "admin_no_membership" in view.notes ->
                    copy.copy(note = "Admin access doesn’t need a membership.", isMember = true, main = null)
                "paywall_off" in view.notes && !copy.isMember ->
                    copy.copy(note = "Everything is open right now, also without a membership.", isMember = true)
                else -> copy
            }
        }
    }

    private class Writer(private val view: Membership, private val days: Days, products: List<StoreProduct>) {
        private val inStore = view.managedBy == MembershipManager.GooglePlay
        private val onWeb = view.managedBy == null || view.managedBy == MembershipManager.Web

        /** "$5.00 a month" */
        private val price: String? = products.firstOrNull { inStore && it.plan.key == view.plan.key?.key }
            ?.let { "${it.price} ${if (it.plan == StorePlan.Yearly) "a year" else "a month"}" }

        private val member = MembershipCopy(
            biller = when (view.managedBy) {
                MembershipManager.GooglePlay -> "Billed by Google Play."
                MembershipManager.AppStore -> "Billed by the App Store. You can change it on the iPhone or iPad where you started it."
                else -> null
            },
            main = MembershipAction.ManageInStore.takeIf { inStore },
        )

        private fun MembershipAction.onWebIf(allowed: Boolean): MembershipAction? = takeIf { onWeb && allowed }

        fun write(offers: Boolean): MembershipCopy {
            val can = view.actions
            val trialEnd = days.short(view.trial.endsAt)
            return when (view.state) {
                MembershipViewState.Active, MembershipViewState.ActiveYearly -> member.copy(
                    title = if (view.state == MembershipViewState.ActiveYearly) "Coaching · yearly" else member.title,
                    line = price ?: if (view.plan.interval == "year") "Billed yearly" else "Billed monthly",
                    note = view.periodEnd?.let { end ->
                        if (days.isOver(end)) {
                            "We haven’t been able to confirm your renewal yet. Your access continues."
                        } else {
                            "Renews on ${days.long(end)}"
                        }
                    },
                    other = MembershipAction.Cancel.onWebIf(can.cancel),
                )
                MembershipViewState.Lifetime -> member.copy(
                    tag = "Lifetime",
                    title = "Coaching · lifetime",
                    line = "Yours for life",
                    note = "No renewals, nothing more to pay.",
                    main = null,
                )
                MembershipViewState.Trial -> member.copy(
                    tag = "Trial",
                    tone = RcTone.Warn,
                    line = "Trial · ${view.trial.daysLeft} ${if (view.trial.daysLeft == 1) "day" else "days"} left",
                    note = "The first charge is on $trialEnd${price?.let { ", then $it" }.orEmpty()}. Cancel before and you won’t be " +
                        "charged. One free trial per person.",
                    strip = strip(view.trial, "first charge $trialEnd"),
                    other = MembershipAction.CancelTrial.onWebIf(can.cancel),
                )
                MembershipViewState.TrialCancelled -> member.copy(
                    tag = "Trial ends $trialEnd",
                    tone = RcTone.Warn,
                    line = "Your trial ends on $trialEnd",
                    note = "You won’t be charged. Everything works until then.",
                    strip = strip(view.trial, "ends $trialEnd"),
                    main = MembershipAction.KeepTrial.onWebIf(can.resume) ?: member.main,
                )
                MembershipViewState.Cancelling -> cancelling()
                MembershipViewState.Switching -> member.copy(
                    tag = "Switching",
                    tone = RcTone.Warn,
                    title = "Coaching · yearly",
                    line = "Yearly until ${days.long(view.scheduledChange?.effectiveAt ?: view.periodEnd)}",
                    note = "Then monthly. The switch happens at renewal.",
                    main = MembershipAction.KeepYearly.onWebIf(can.keepYearly) ?: member.main,
                )
                MembershipViewState.PastDue -> pastDue()
                MembershipViewState.Paused -> paused()
                MembershipViewState.Expired -> MembershipCopy(
                    tag = "Ended",
                    tone = RcTone.Neutral,
                    line = view.periodEnd?.let { "Ended on ${days.long(it)}" } ?: "Your membership has ended",
                    note = (if (offers && view.trial.used) "Your free trial has been used. " else "") +
                        "Your games, reviews and Mistake Bank are all still here.",
                    main = MembershipAction.Renew.takeIf { offers },
                    isMember = false,
                )
                MembershipViewState.Free, MembershipViewState.Unknown -> MembershipCopy(
                    tag = "Inactive",
                    tone = RcTone.Neutral,
                    title = "No Membership",
                    note = "A membership has your games analysed and turned into practice.",
                    main = MembershipAction.SeePlans.takeIf { offers },
                    isMember = false,
                )
            }
        }

        private fun cancelling(): MembershipCopy {
            val isNow = days.isOver(view.periodEnd)
            val asked = view.cancelledAt?.let { "You cancelled on ${days.short(it)}. " }.orEmpty()
            return member.copy(
                tag = "Cancels ${days.short(view.periodEnd)}",
                tone = RcTone.Warn,
                line = if (isNow) "Ending now" else "Ends on ${days.long(view.periodEnd)}",
                note = if (isNow) "Nothing more is charged." else "${asked}Everything stays until then; nothing more is charged.",
                main = MembershipAction.Resume.onWebIf(view.actions.resume) ?: member.main,
            )
        }

        private fun pastDue(): MembershipCopy {
            val hasAccess = view.periodEnd != null && !days.isOver(view.periodEnd)
            val failed = view.payment.lastFailedAt?.let { "Your payment on ${days.short(it)} didn’t go through." }
                ?: "Your last payment didn’t go through."
            val copy = member.copy(
                tag = "Payment issue",
                tone = RcTone.Bad,
                line = if (view.plan.interval == "year") "Billed yearly" else "Billed monthly",
                note = view.periodEnd?.let { if (hasAccess) "Access until ${days.long(it)} while we retry" else "Your membership is on hold" },
            )
            if (inStore) return copy.copy(problem = "$failed Update your payment method in Google Play.")
            val retry = view.payment.nextRetryAt?.let { "We will retry on ${days.short(it)}." } ?: "We’re retrying it."
            val access = if (hasAccess) " You keep your membership until ${days.short(view.periodEnd)}." else ""
            return copy.copy(problem = "$failed $retry$access", main = MembershipAction.Support)
        }

        private fun paused(): MembershipCopy {
            val pause = view.pause
            val until = days.short(pause?.until)
            val copy = member.copy(tag = "Paused", tone = RcTone.Warn)
            if (pause?.phase == "scheduled") {
                val from = days.short(pause.from)
                return copy.copy(
                    line = "Pause starts $from · resumes $until",
                    note = "Everything works until $from. No charge in ${days.month(pause.from)}.",
                    main = MembershipAction.CancelPause.onWebIf(view.actions.cancelPause) ?: member.main,
                )
            }
            val free = pause?.let { "No charge in ${days.month(it.from)}. " }.orEmpty()
            return copy.copy(
                line = "Paused until $until",
                note = "${free}Everything resumes on $until. Your games and Mistake Bank stay as they are.",
                main = MembershipAction.ResumeNow.onWebIf(view.actions.resumeNow) ?: member.main,
            )
        }

        private fun strip(trial: MembershipTrial, text: String): Strip? {
            val day = trial.day ?: return null
            val start = days.at(trial.startedAt)
            val end = days.at(trial.endsAt)
            val length = if (start != null && end != null) (ChronoUnit.HOURS.between(start, end) / 24.0 + 0.5).toInt() else USUAL_TRIAL
            val of = maxOf(day, length)
            return Strip(day, of, "Day $day of $of · $text")
        }
    }
}

private const val USUAL_TRIAL = 7
