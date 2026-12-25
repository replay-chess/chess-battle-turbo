package tech.playchess.replaychess.feature.review.shared

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MembershipState
import tech.playchess.replaychess.core.data.model.PaymentIssueState
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcRenewCard
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * What stands in the place of a member's part (ruling R12): words for each reason, without a price and without a trial. Both
 * come from the store and are on the page the button opens (R29).
 */
internal data class MembersOnlyText(val title: String, val body: String, val button: String) {
    companion object {
        private const val SAVED = "Your games and reviews are saved."

        fun of(reason: PaywallReason): MembersOnlyText = when (reason) {
            PaywallReason.Required, PaywallReason.TrialAvailable -> MembersOnlyText(
                "Game Review is for members",
                "Every game you finish is graded move by move. The coach shows you the moments that decided it.",
                "See Membership",
            )
            PaywallReason.TrialUsed, PaywallReason.Expired -> MembersOnlyText(
                "Your membership has ended",
                "Renew to review your games with the coach. $SAVED",
                "Renew Membership",
            )
            PaywallReason.PaymentFailed -> MembersOnlyText(
                "Your last payment didn’t go through",
                "Update your payment method to go on reviewing. $SAVED",
                "Update Payment Method",
            )
            PaywallReason.Paused -> MembersOnlyText(
                "Your membership is paused",
                "Resume it to review your games with the coach. $SAVED",
                "Resume Membership",
            )
        }
    }
}

@Composable
internal fun MembersOnly(reason: PaywallReason, modifier: Modifier = Modifier) {
    val navigator = LocalNavigator.current
    val text = MembersOnlyText.of(reason)
    Box(
        modifier
            .widthIn(max = RcSize.readableMaxWidth)
            .border(RcStroke.hairline, RcTheme.colors.borderStrong)
            // The card stands in the page, not at the bottom of the window.
            .consumeWindowInsets(WindowInsets.navigationBars)
            .testTag("members-only"),
    ) {
        RcRenewCard(text.title, text.body, text.button, onAction = { navigator.showPaywall(reason) }, rows = emptyList())
    }
}

/** Why this person sees no member part. Null for a member, and before the session is known. */
internal val SessionState.lockedReason: PaywallReason?
    get() = entitlement?.takeUnless(Entitlement::entitled)?.paywallReason

internal val SessionState.isMember: Boolean get() = entitlement?.entitled == true

internal fun SessionState.has(flag: String): Boolean = me?.flag(flag) == true

internal val Entitlement.paywallReason: PaywallReason
    get() = when {
        state == MembershipState.Paused -> PaywallReason.Paused
        state == MembershipState.None -> if (trial.eligible) PaywallReason.TrialAvailable else PaywallReason.TrialUsed
        paymentIssue?.state == PaymentIssueState.Expired -> PaywallReason.PaymentFailed
        state == MembershipState.Lapsed && trial.used && planKey == null -> PaywallReason.TrialUsed
        else -> PaywallReason.Expired
    }

/** Null when the error is about something else. */
internal val ApiError.paywallReason: PaywallReason?
    get() = when {
        code == ApiErrorCode.PAYMENT_UPDATE_REQUIRED -> PaywallReason.PaymentFailed
        code == ApiErrorCode.SUBSCRIPTION_REQUIRED || status == 402 -> PaywallReason.of(reason)
        else -> null
    }
