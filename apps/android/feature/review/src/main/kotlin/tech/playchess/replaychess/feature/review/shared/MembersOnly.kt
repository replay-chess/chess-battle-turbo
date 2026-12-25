package tech.playchess.replaychess.feature.review.shared

import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.MemberGate
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcMemberGate
import tech.playchess.replaychess.core.designsystem.generated.RcSize

/** What stands in the place of a member's part (ruling R12), without a price: that is on the page the button opens (R29). */
@Composable
internal fun MembersOnly(reason: PaywallReason, modifier: Modifier = Modifier) {
    val navigator = LocalNavigator.current
    val gate = MemberGate.of(
        reason,
        offer = "Every game you finish is graded move by move. The coach shows you the moments that decided it.",
        keep = "reviewing your games",
    )
    RcMemberGate(gate.title, gate.message, gate.button, { navigator.showPaywall(reason) }, modifier.widthIn(max = RcSize.readableMaxWidth))
}

/** Why this person sees no member part. Null for a member, and before the session is known. */
internal val SessionState.lockedReason: PaywallReason?
    get() = entitlement?.takeUnless { it.entitled }?.paywallReason

internal val SessionState.isMember: Boolean get() = entitlement?.entitled == true

internal fun SessionState.has(flag: String): Boolean = me?.flag(flag) == true
