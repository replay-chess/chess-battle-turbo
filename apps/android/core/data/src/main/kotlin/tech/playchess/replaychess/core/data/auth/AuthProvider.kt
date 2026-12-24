package tech.playchess.replaychess.core.data.auth

import kotlinx.coroutines.flow.StateFlow

/** Who is signed in, as the sign-in service knows it. Clerk stands behind it; tests and fixtures have their own. */
interface AuthProvider {
    val user: StateFlow<AuthUser>

    /** The session token for one request, or null when nobody is signed in. Throws `ApiException` when it cannot be read now. */
    suspend fun token(forceRefresh: Boolean = false): String?

    /** Ends the session on this phone. */
    suspend fun signOut()

    /** Starts the service again when it could not start, for example without a network. */
    fun retry()

    /**
     * True while a screen still has something to say after the session began: "Password changed". Until it says false again a new
     * session is not reported in [user], so the app does not leave that screen.
     */
    fun holdNewSession(hold: Boolean) = Unit
}

sealed interface AuthUser {
    /** The saved session is being read. [lastId]: the account that was here last, so its saved data can be shown. */
    data class Loading(val lastId: String? = null) : AuthUser

    data object None : AuthUser

    /** [id]: the Clerk user id. It names what the phone keeps for this account. Never send it to analytics. */
    data class Known(val id: String) : AuthUser
}

/** The account whose data the app shows now. */
val AuthUser.accountId: String?
    get() = when (this) {
        is AuthUser.Known -> id
        is AuthUser.Loading -> lastId
        AuthUser.None -> null
    }
