package tech.playchess.replaychess.core.data.auth

import android.util.Log
import com.clerk.api.Clerk
import com.clerk.api.network.serialization.ClerkResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.service.SessionStore
import javax.inject.Inject

/**
 * Signs a test in with a ticket that a script on the computer got from Clerk (`02` section 12.2). Debug builds only: the
 * app itself never has a ticket. A ticket works once.
 */
class TicketSignIn @Inject constructor(
    private val auth: AuthProvider,
    private val session: SessionStore,
    @AppScope private val scope: CoroutineScope,
) {
    fun start(ticket: String) {
        scope.launch {
            val problem = signIn(ticket)
            Log.i("ReplayChess", if (problem == null) "Signed in with a ticket" else "The ticket was refused: $problem")
        }
    }

    /** Null, or why it did not work. */
    suspend fun signIn(ticket: String): String? {
        auth.user.first { it !is AuthUser.Loading }
        Clerk.isInitialized.first { it }
        // Whoever is here leaves with everything that belongs to them, as with the button.
        if (auth.user.value is AuthUser.Known) session.signOut()
        return when (val result = Clerk.auth.signInWithTicket(ticket)) {
            is ClerkResult.Success -> null
            is ClerkResult.Failure -> result.error?.errors?.firstOrNull()?.code ?: result.errorType.name
        }
    }
}
