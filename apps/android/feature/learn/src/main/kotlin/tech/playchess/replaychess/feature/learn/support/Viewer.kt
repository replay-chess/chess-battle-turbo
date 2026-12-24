package tech.playchess.replaychess.feature.learn.support

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MembershipState
import tech.playchess.replaychess.core.data.model.PaymentIssueState
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore

/** Who looks at a Learn screen (docs/native/analysis/09 section 2.1). */
internal enum class Visitor(val key: String) {
    Out("out"),
    None("none"),
    Lapsed("lapsed"),
    Member("member"),
    ;

    /**
     * The label of a button that only a member can use. No price and no promise of a trial here: only the store knows what it
     * can offer this person, and the paywall says it (ruling R29).
     */
    fun label(own: String, purpose: String): String = when (this) {
        Out -> "Sign In to $purpose"
        None -> "Become a Member to $purpose"
        Lapsed -> "Renew to $purpose"
        Member -> own
    }
}

/** Everything a Learn screen has to know about the person. */
internal data class Viewer(
    val visitor: Visitor,
    /**
     * Lessons and legend practice stand behind a switch of the server. For a member without it they are not there at all;
     * everybody else meets sign-in or the paywall first.
     */
    val showsPractice: Boolean = true,
    /** Goes with every request for the catalogue: with it an answer never changes. */
    val catalogVersion: String? = null,
    val paywall: PaywallReason = PaywallReason.Required,
    /** False while the session is being read. */
    val isKnown: Boolean = true,
) {
    val isMember: Boolean get() = visitor == Visitor.Member

    companion object {
        fun of(session: SessionState): Viewer = when (session) {
            SessionState.Loading -> Viewer(Visitor.Member, isKnown = false)
            SessionState.SignedOut -> Viewer(Visitor.Out)
            // The account has not answered yet. The next screen asks the server again and speaks for itself.
            is SessionState.Connecting -> Viewer(Visitor.Member)
            is SessionState.SignedIn -> {
                val mine = session.me.entitlement
                val visitor = when {
                    mine.entitled -> Visitor.Member
                    mine.state == MembershipState.Lapsed -> Visitor.Lapsed
                    else -> Visitor.None
                }
                Viewer(
                    visitor,
                    showsPractice = visitor != Visitor.Member || session.me.flag(LESSONS),
                    catalogVersion = session.me.catalogVersion,
                    paywall = reason(mine),
                )
            }
        }

        /** The same order as the server's (`apps/web/lib/auth/membership.ts`). */
        private fun reason(mine: Entitlement): PaywallReason = when {
            mine.state == MembershipState.Paused -> PaywallReason.Paused
            mine.state == MembershipState.None -> if (mine.trial.eligible) PaywallReason.TrialAvailable else PaywallReason.TrialUsed
            mine.paymentIssue?.state == PaymentIssueState.Expired -> PaywallReason.PaymentFailed
            mine.trial.used && mine.planKey == null -> PaywallReason.TrialUsed
            else -> PaywallReason.Expired
        }

        private const val LESSONS = "learn-v3"
    }
}

internal fun SessionStore.viewer(scope: CoroutineScope): StateFlow<Viewer> =
    state.map(Viewer::of).stateIn(scope, SharingStarted.Eagerly, Viewer.of(state.value))

/**
 * Opens a screen for members. A guest gets the sign-in, and the shell comes back to [route] after it; a person without a
 * membership gets the paywall.
 */
internal fun Navigator.openForMember(route: AppRoute, viewer: Viewer, analytics: Analytics, surface: String) {
    if (viewer.isMember) return push(route)
    analytics.track("learn_paywall_hit", mapOf("surface" to surface, "visitor" to viewer.visitor.key))
    if (viewer.visitor == Visitor.Out) push(route) else showPaywall(viewer.paywall)
}
