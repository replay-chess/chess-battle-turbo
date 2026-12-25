package tech.playchess.replaychess.feature.membership

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.Instant
import java.time.ZoneId
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.PaymentIssue
import tech.playchess.replaychess.core.data.model.PaymentIssueState
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import javax.inject.Inject
import javax.inject.Singleton
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Which notice the person closed since the app started, and whether the screen that says it in full is open. */
@Singleton
internal class PaymentNoticeMemory @Inject constructor() {
    var hidden by mutableStateOf<String?>(null)
    var isMembershipOpen by mutableStateOf(false)
}

/**
 * The banner below the top bar when a payment failed (SY8, docs/native/analysis/02, section 8.5). It leads to Membership,
 * never to a payment outside the store, and makes room while Membership itself is open.
 */
@Composable
internal fun PaymentNotice(memory: PaymentNoticeMemory) {
    val services = LocalAppServices.current
    val session by (services.sessionOrNull ?: return).state.collectAsStateWithLifecycle()
    val purchases by services.purchases.state.collectAsStateWithLifecycle()
    val me = session.me ?: return
    val issue = me.entitlement.paymentIssue ?: return
    val key = "${me.user.ref} ${issue.accessEndsAt}"
    // The last day and the end stay on the screen.
    val canHide = issue.state == PaymentIssueState.Banner
    val reduce = RcTheme.reduceMotion
    AnimatedVisibility(
        visible = !memory.isMembershipOpen && !(canHide && memory.hidden == key),
        enter = expandVertically(RcMotion.sheet.spec(reduce)),
        exit = shrinkVertically(RcMotion.sheet.spec(reduce)),
    ) {
        PaymentBanner(
            PaymentWords.text(me.entitlement, issue, Days.zoneOf(me)),
            renews = PaymentWords.renews(me.entitlement, issue, purchases.isOpen),
            onHide = if (canHide) ({ hidden -> memory.hidden = key.takeIf { hidden } }) else null,
        )
    }
}

@Composable
private fun PaymentBanner(text: String, renews: Boolean, onHide: ((Boolean) -> Unit)?) {
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    RcBanner(
        text,
        Modifier.testTag("notice-payment"),
        tone = RcBannerTone.Warn,
        actionLabel = if (renews) "Renew Membership" else "See Membership",
        onAction = {
            if (renews) {
                navigator.showPaywall(PaywallReason.PaymentFailed)
            } else {
                navigator.push(AppRoute.SettingsDetail(SettingsSection.Membership))
            }
        },
        onClose = onHide?.let { hide ->
            {
                hide(true)
                overlays.toast(
                    RcToast("Hidden for this session. Membership shows the payment issue.", RcToastKind.Undo, "Undo") { hide(false) },
                )
            }
        },
    )
}

internal object PaymentWords {
    private val Entitlement.isInPlay get() = managedBy == "google_play"

    /** A membership of Google Play is repaired there; a second one would not help. */
    fun renews(entitlement: Entitlement, issue: PaymentIssue, isOpen: Boolean): Boolean =
        issue.state == PaymentIssueState.Expired && !entitlement.isInPlay && isOpen

    fun text(entitlement: Entitlement, issue: PaymentIssue, zone: ZoneId): String {
        // As on every other screen of a membership: "27 Dec".
        val day = Days(Instant.EPOCH, zone).short(issue.accessEndsAt)
        return when (issue.state) {
            PaymentIssueState.Banner, PaymentIssueState.LastDay -> when {
                entitlement.isInPlay -> "Google Play couldn’t take your last payment. You keep access until $day."
                issue.state == PaymentIssueState.Banner -> "Your last payment failed. You keep access until $day."
                else -> "Your last payment failed. Access ends $day."
            }
            PaymentIssueState.Expired ->
                if (entitlement.isInPlay) {
                    "Your membership is on hold. Update your payment method in Google Play."
                } else {
                    "Your membership ended on $day after the payment failed. Your saved games stay."
                }
        }
    }
}
