package tech.playchess.replaychess.core.data.purchase

import tech.playchess.replaychess.core.data.route.PaywallReason

/**
 * Why a part of the app is closed, in words (`02` section 8.1). For the paywall, and for the card that a member screen shows in
 * place of its content (`RcRenewCard`, ruling R12): give the card [title], [message] and [button], and open the paywall with
 * `navigator.showPaywall(reason)`. There is no price here: that one is the store's and stands on the paywall. A trial is named
 * only when `trialDays` says that the store gives one (R29).
 */
data class PaywallWords(val title: String, val message: String, val button: String) {
    companion object {
        private const val SAVED = "Your games, reviews and Mistake Bank are saved."

        /** [part]: what is closed here, as in "to keep [part]": "asking the coach", "reviewing your games". */
        fun of(reason: PaywallReason, part: String = "getting coached", trialDays: Int? = null): PaywallWords = when (reason) {
            PaywallReason.TrialAvailable, PaywallReason.Required ->
                if (trialDays != null) {
                    PaywallWords(
                        "Start your free trial",
                        "Everything in a membership for $trialDays days, free. Cancel any time.",
                        "Start Free Trial",
                    )
                } else {
                    PaywallWords("This is part of a membership", "Start a membership to keep $part.", "See Membership")
                }
            PaywallReason.TrialUsed, PaywallReason.Expired ->
                PaywallWords("Your membership has ended", "Renew to keep $part. $SAVED", "Renew Membership")
            PaywallReason.PaymentFailed ->
                PaywallWords("Your last payment didn’t go through", "Your membership is on hold. $SAVED", "See Membership")
            PaywallReason.Paused ->
                PaywallWords("Your membership is paused", "Resume it to keep $part. $SAVED", "Resume Membership")
        }
    }
}
