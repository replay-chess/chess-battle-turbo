package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.Badges
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeData

/** Who is signed in and what the account may do: the Clerk session plus `GET /api/me`. */
interface SessionStore {
    val state: StateFlow<SessionState>

    /** Loads `/api/me` again: on foreground, after onboarding, a purchase, linking an account or a 402. */
    suspend fun refresh()

    /** A screen knows newer counts for the shell than [state]: after `GET /api/me/badges`, or when the profile was opened. */
    fun editBadges(change: (Badges) -> Badges) = Unit

    /**
     * Runs every step of `02` section 10.1. A step that fails does not stop the next one. Returns when nobody is signed in and
     * nothing of the account is left on the phone.
     */
    suspend fun signOut()

    /**
     * Puts what another answer of the server says about the account into the copy on the phone: the rights after a purchase, the
     * step after saving the set-up. The next `/api/me` replaces it. Does nothing while nobody is signed in.
     */
    fun update(change: (MeData) -> MeData) = Unit

    /**
     * Not null: a session ended and nobody here had asked for it. It expired, or it was ended on another device. The shell says so
     * over the sign-in screen until [forgetEnd] or the next sign-in.
     */
    val ended: StateFlow<SessionEnd?> get() = NEVER_ENDED

    fun forgetEnd() = Unit
}

/** [userRef]: whose session it was; null when the account was never loaded. */
data class SessionEnd(val userRef: String?)

private val NEVER_ENDED: StateFlow<SessionEnd?> = MutableStateFlow(null)

sealed interface SessionState {
    /** Cold start: the session is being read. The splash screen stays up. */
    data object Loading : SessionState

    data object SignedOut : SessionState

    /**
     * There is a session but `/api/me` has not answered yet, for example offline on a new phone. [error]: why the last try
     * failed; the store goes on trying. With `error.detail("kind") == "unverified_email"` the person has to confirm the address.
     */
    data class Connecting(val userId: String, val error: ApiError? = null) : SessionState

    /** [stale]: [me] comes from the phone and has not been confirmed since the start. */
    data class SignedIn(val me: MeData, val stale: Boolean = false) : SessionState
}

val SessionState.me: MeData?
    get() = (this as? SessionState.SignedIn)?.me

val SessionState.entitlement: Entitlement?
    get() = me?.entitlement

/**
 * What another module has to do when someone signs out, such as closing the socket or emptying the image cache. Bind it with
 * `@Binds @IntoSet`. It gets 3 s, and a failure does not stop the sign-out. It runs before the session ends and once more after
 * that, for what the last screens still did, and also when the server ended the session.
 */
fun interface SignOutStep {
    suspend fun onSignOut()
}

/** The Clerk session token for one request. Never store or log it (`02` section 2.2). */
interface AuthTokens {
    /** Null when nobody is signed in. [forceRefresh] only after a step-up and once after a 401. */
    suspend fun token(forceRefresh: Boolean = false): String?
}
