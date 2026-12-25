package tech.playchess.replaychess.core.data.auth

import android.content.Context
import com.clerk.api.Clerk
import com.clerk.api.ClerkConfigurationOptions
import com.clerk.api.network.serialization.ClerkResult
import com.clerk.api.session.GetTokenOptions
import com.clerk.api.session.Session
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.store.InstallationFile
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

/** Clerk (`02` section 2). The only file of this module that knows its SDK; the sign-in screens call `Clerk.auth` themselves. */
@Singleton
internal class ClerkAuthProvider @Inject constructor(
    @ApplicationContext private val context: Context,
    private val config: AppConfig,
    private val installation: InstallationFile,
    @AppScope private val scope: CoroutineScope,
) : AuthProvider {
    private val mutable = MutableStateFlow<AuthUser>(AuthUser.Loading())
    override val user: StateFlow<AuthUser> = mutable.asStateFlow()

    /** A session that the person ended while Clerk could not be reached, or [allOf] an account when it was not even read yet. */
    private val ended = MutableStateFlow<String?>(null)

    /** A session that begins now stays unknown until the sign-in screen is done. */
    private val held = MutableStateFlow(false)

    init {
        Clerk.initialize(context, config.clerkPublishableKey, ClerkConfigurationOptions(telemetryEnabled = false), null)
        scope.launch {
            val last = installation.texts.read(InstallationFile.ACCOUNT)
            ended.value = installation.texts.read(InstallationFile.ENDED_SESSION)
            mutable.value = if (last == null) AuthUser.None else AuthUser.Loading(last)
            combine(Clerk.isInitialized, Clerk.sessionFlow, ended, held, ::Seen).collect { follow(it, last) }
        }
    }

    private class Seen(val ready: Boolean, val session: Session?, val ended: String?, val held: Boolean)

    private suspend fun follow(seen: Seen, last: String?) {
        if (seen.held && mutable.value == AuthUser.None) return
        val ready = seen.ready
        val session = seen.session
        val ended = seen.ended
        val isEnded = session != null && ended != null && (session.id == ended || session.isOneOf(ended))
        val id = session?.takeIf { it.status == Session.SessionStatus.ACTIVE && !isEnded }?.user?.id
        val user = when {
            id != null -> AuthUser.Known(id)
            // Clerk starts without its session and adds it a moment later.
            !ready && mutable.value is AuthUser.Loading && !(last != null && ended?.startsWith(allOf(last)) == true) -> AuthUser.Loading(last)
            !ready && mutable.value is AuthUser.Known -> return
            else -> AuthUser.None
        }
        if (user is AuthUser.Known) installation.texts.write(InstallationFile.ACCOUNT, user.id)
        if (user == AuthUser.None) installation.texts.write(InstallationFile.ACCOUNT, null)
        mutable.value = user
        if (ready && isEnded && Clerk.auth.signOut(session.id) is ClerkResult.Success) markEnded(null)
    }

    override suspend fun token(forceRefresh: Boolean): String? {
        if (mutable.value is AuthUser.Loading) {
            withTimeoutOrNull(START_TIMEOUT_MILLIS) { mutable.first { it !is AuthUser.Loading } } ?: throw unreachable(null)
        }
        if (mutable.value !is AuthUser.Known) return null
        return when (val result = Clerk.auth.getToken(GetTokenOptions(skipCache = forceRefresh))) {
            is ClerkResult.Success -> result.value
            is ClerkResult.Failure ->
                // An answer of 4xx says that the session is over. Everything else says nothing about it.
                if (result.errorType == ClerkResult.Failure.ErrorType.API && result.code in 400..499 && result.code != 429) {
                    null
                } else {
                    throw unreachable(result.throwable)
                }
        }
    }

    override suspend fun signOut() {
        val session = Clerk.session?.id
        val waiting = (mutable.value as? AuthUser.Loading)?.lastId
        // Offline since the start: Clerk ends the session as soon as it can read it.
        if (session == null && waiting != null) return markEnded(allOf(waiting) + System.currentTimeMillis())
        if (session != null) markEnded(session)
        if (Clerk.auth.signOut(session) is ClerkResult.Success) installation.texts.write(InstallationFile.ENDED_SESSION, null)
    }

    override fun holdNewSession(hold: Boolean) {
        held.value = hold
    }

    private suspend fun markEnded(what: String?) {
        installation.texts.write(InstallationFile.ENDED_SESSION, what)
        ended.value = what
    }

    /** Whether [ended] means every session of this person until a moment, and this session is one of them. */
    private fun Session.isOneOf(ended: String): Boolean {
        val account = allOf(user?.id ?: return false)
        return ended.startsWith(account) && createdAt <= (ended.removePrefix(account).toLongOrNull() ?: 0)
    }

    override fun retry() {
        if (!Clerk.isInitialized.value && Clerk.initializationError.value != null) Clerk.reinitialize()
    }

    private fun unreachable(cause: Throwable?) = ApiException(
        ApiError(if (cause == null || cause is IOException) ApiErrorCode.NETWORK else ApiErrorCode.UPSTREAM_UNAVAILABLE, "No session token"),
        cause,
    )

    private companion object {
        const val START_TIMEOUT_MILLIS = 10_000L

        fun allOf(account: String) = "$account until "
    }
}
