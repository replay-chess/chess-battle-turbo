package tech.playchess.replaychess.feature.tournaments.support

import javax.inject.Inject
import javax.inject.Singleton
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TournamentsApi
import tech.playchess.replaychess.core.data.model.JoinedTournament
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.webPath
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SignOutStep
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason

/** What stands between a person and the arena. */
internal sealed interface JoinGate {
    data object SignedOut : JoinGate

    data class NotMember(val reason: PaywallReason) : JoinGate

    /** On the button in place of "Join Tournament". */
    val title: String
        get() = when (this) {
            SignedOut -> "Sign In to Join"
            is NotMember -> MemberText.button(reason)
        }

    /** Under the button. */
    val note: String?
        get() = when (this) {
            SignedOut -> null
            is NotMember -> MemberText.toJoin(reason)
        }

    companion object {
        /** Null: the way is free, or the account is not known yet. */
        fun of(session: SessionState): JoinGate? = when (session) {
            SessionState.SignedOut -> SignedOut
            is SessionState.SignedIn -> session.me.entitlement.takeUnless { it.entitled }?.let { NotMember(it.paywallReason) }
            SessionState.Loading, is SessionState.Connecting -> null
        }
    }
}

internal sealed interface JoinAnswer {
    data class Joined(val joined: JoinedTournament) : JoinAnswer

    /** The sign-in or the membership first: [way]. */
    data class Gated(val way: Go) : JoinAnswer

    /** [isChanged]: the state of the arena is another one, load it again. */
    data class Refused(val text: String, val isChanged: Boolean) : JoinAnswer
}

/** "Join": from the invitation, the lobby and the running arena. */
internal class ArenaJoining @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val intent: JoinIntent,
    private val haptics: Haptics,
) {
    suspend fun join(slug: String, code: String?, cap: Int?): JoinAnswer {
        when (val gate = JoinGate.of(session.state.value)) {
            null -> Unit
            JoinGate.SignedOut -> {
                intent.remember(slug)
                return JoinAnswer.Gated(Go.Push(AppRoute.SignIn(returnTo = AppRoute.TournamentJoin(slug, code).webPath)))
            }
            is JoinGate.NotMember -> return paywall(slug, gate.reason)
        }
        return try {
            val joined = api.send(TournamentsApi.join(slug, code)).data
            intent.forget()
            haptics.perform(HapticCue.OfferReceived)
            JoinAnswer.Joined(joined)
        } catch (failed: ApiException) {
            refused(failed.error, slug, cap)
        }
    }

    private fun refused(error: ApiError, slug: String, cap: Int?): JoinAnswer =
        error.paywallReason?.let { paywall(slug, it) } ?: JoinAnswer.Refused(ArenaCopy.joinFailed(error, cap), error.status == 409)

    private fun paywall(slug: String, reason: PaywallReason): JoinAnswer {
        intent.remember(slug)
        return JoinAnswer.Gated(Go.Paywall(reason))
    }

    /** Back from the sign-in or the purchase that a tap on Join began: true once. */
    fun takesUpIntent(slug: String): Boolean {
        val state = session.state.value
        return state.me != null && JoinGate.of(state) == null && intent.take(slug)
    }
}

/**
 * The arena somebody wanted to join when the app asked them to sign in or to become a member first. It lives in memory for half
 * an hour (`apps/web/features/tournaments/autojoin.ts`), so a link from outside never joins anything by itself.
 */
@Singleton
internal class JoinIntent @Inject constructor() : SignOutStep {
    private var slug: String? = null
    private var until = 0L

    fun remember(slug: String, now: Long = System.currentTimeMillis()) {
        this.slug = slug
        until = now + LASTS
    }

    fun forget() {
        slug = null
    }

    fun take(slug: String, now: Long = System.currentTimeMillis()): Boolean {
        if (this.slug != slug || now > until) return false
        forget()
        return true
    }

    override suspend fun onSignOut() = forget()

    private companion object {
        const val LASTS = 1_800_000L
    }
}
